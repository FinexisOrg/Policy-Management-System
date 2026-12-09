-- Run after migrations + seed. Each block raises if a rule is broken.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), false) $$;
create or replace function pg_temp.expect_error(sql text, needle text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if position(needle in sqlerrm) > 0 or needle = '*' then raise notice 'ok (blocked): %', sqlerrm; return; end if;
    raise exception 'wrong error for %: %', sql, sqlerrm;
  end;
  raise exception 'expected failure but succeeded: %', sql;
end $$;
grant execute on all functions in schema pg_temp to authenticated;

set role authenticated;

-- 1. Introducers see only their own requests; client details only for the owner
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if (select count(*) from pi_requests) <> 3 then raise exception 'introducer 1 should see 3, saw %', (select count(*) from pi_requests); end if;
  if exists (select 1 from pi_requests where introducer_id <> auth.uid()) then raise exception 'introducer sees others'; end if;
  if (select count(*) from request_clients) <> 3 then raise exception 'introducer should see own 3 clients'; end if;
  raise notice 'ok: introducer sees only own requests and clients';
end $$;
select pg_temp.expect_error($$update pi_requests set status = 'completed'$$, 'permission denied');
select pg_temp.expect_error($$select change_status('20000000-0000-0000-0000-000000000001', 'completed')$$, 'assigned ops user or bsd');
select pg_temp.expect_error($$select assign_request('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003')$$, 'Only bsd');
select pg_temp.expect_error($$select add_comment('20000000-0000-0000-0000-000000000001', 'hi', true)$$, 'internal notes');
select pg_temp.expect_error($$select claim_request('20000000-0000-0000-0000-000000000001')$$, 'Ops only');
do $$ begin
  if exists (select 1 from request_comments where internal) then raise exception 'introducer sees internal comments'; end if;
  if exists (select 1 from request_documents d join pi_requests r on r.id = d.request_id where d.kind = 'pi_output' and r.status <> 'completed') then raise exception 'introducer sees PIs before completion'; end if;
  raise notice 'ok: introducer cannot see internal comments';
end $$;

-- 2. Create and edit
select create_request('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"6 to 10 years","sum_assured_band":"Up to S$100,000","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}',
                      '{"client_name":"[Sample] Client Golf"}');
select pg_temp.expect_error($$select create_request('{"gender":"Male"}', '{"client_name":"x"}')$$, 'date of birth');
select pg_temp.expect_error($$select create_request('{"age_band":"30 to 34","gender":"Male","smoker":false,"coverage_term":"6 to 10 years","sum_assured_band":"Up to S$100,000","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}', '{"client_name":"x"}')$$, 'date of birth');
select pg_temp.expect_error($$select create_request('{"date_of_birth":"2999-01-01","gender":"Male","smoker":false,"coverage_term":"6 to 10 years","sum_assured_band":"Up to S$100,000","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}', '{"client_name":"x"}')$$, 'future');
select pg_temp.expect_error($$select create_request('{"date_of_birth":"17/05/1990","gender":"Male","smoker":false,"coverage_term":"6 to 10 years","sum_assured_band":"Up to S$100,000","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}', '{"client_name":"x"}')$$, 'as a date');
select pg_temp.expect_error($$select create_request('{"date_of_birth":"1900-01-01","gender":"Male","smoker":false,"coverage_term":"6 to 10 years","sum_assured_band":"Up to S$100,000","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}', '{"client_name":"x"}')$$, 'over 100 years');
select pg_temp.expect_error($$select create_request('{"date_of_birth":"1990-05-17","gender":"Male"}', '{"client_name":"x"}')$$, 'Fill in');
do $$ begin
  if (select date_of_birth from request_list where ref = 'PI-00007') <> '1990-05-17'
     or not (select extract(year from age(current_date, date '1990-05-17'))::int
               between split_part(age_band, ' ', 1)::int and split_part(age_band, ' ', 3)::int from request_list where ref = 'PI-00007') then
    raise exception 'date of birth not stored, or age band not worked out from it';
  end if;
  raise notice 'ok: date of birth is compulsory and sets the age band';
end $$;
select pg_temp.expect_error($$select create_request('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"x","sum_assured_band":"y","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}', '{"client_name":""}')$$, 'client name');
do $$ begin
  if (select count(*) from pi_requests) <> 4 then raise exception 'new request not visible'; end if;
  raise notice 'ok: introducer created a request';
end $$;
select pg_temp.expect_error($$select update_request('20000000-0000-0000-0000-000000000004', '{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"x","sum_assured_band":"y","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}', null)$$, 'Not your request');
select pg_temp.expect_error($$select resubmit_request('20000000-0000-0000-0000-000000000001')$$, 'sent back');

-- 3. Introducer 2 cannot see introducer 1's data
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
do $$ begin
  if exists (select 1 from pi_requests where introducer_id <> auth.uid()) then raise exception 'introducer 2 sees introducer 1'; end if;
  if exists (select 1 from request_clients where owner_id <> auth.uid()) then raise exception 'introducer 2 sees others clients'; end if;
  if exists (select 1 from profiles where id <> auth.uid()) then raise exception 'introducer sees other profiles (ops names must stay hidden)'; end if;
  raise notice 'ok: introducers are isolated from each other';
end $$;
select pg_temp.expect_error($$select add_comment('20000000-0000-0000-0000-000000000004', 'hello')$$, 'closed while a request is sent back');
-- Dana resubmits her sent-back request
select resubmit_request('20000000-0000-0000-0000-000000000004', 'Confirmed: 100k');
do $$ begin
  if (select status from pi_requests where ref = 'PI-00004') <> 'in_progress' then raise exception 'resubmit should go back to in_progress'; end if;
  raise notice 'ok: resubmit returns to in_progress';
end $$;

-- 4. Ops: pool plus own assignments; no client details; claim
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if (select count(*) from pi_requests) <> 4 then raise exception 'ops 1 should see pool(2) + own(2), saw %', (select count(*) from pi_requests); end if;
  if exists (select 1 from request_clients) then raise exception 'ops sees client details'; end if;
  if not exists (select 1 from request_comments where internal) then raise exception 'ops should see internal notes'; end if;
  raise notice 'ok: ops sees pool and own work, never client details';
end $$;
select claim_request((select id from pi_requests where ref = 'PI-00001'));
select pg_temp.expect_error($$select claim_request((select id from pi_requests where ref = 'PI-00001'))$$, 'unassigned pool');
select change_status((select id from pi_requests where ref = 'PI-00001'), 'in_progress');
select pg_temp.expect_error($$select change_status((select id from pi_requests where ref = 'PI-00001'), 'completed')$$, 'Upload at least one PI');
select pg_temp.expect_error($$select change_status((select id from pi_requests where ref = 'PI-00001'), 'sent_back', ' ')$$, 'reason is required');
select add_document((select id from pi_requests where ref = 'PI-00001'), 'pi_output', (select id::text from pi_requests where ref = 'PI-00001') || '/pi.pdf', 'pi.pdf');
select pg_temp.expect_error($$select add_document((select id from pi_requests where ref = 'PI-00001'), 'attachment', (select id::text from pi_requests where ref = 'PI-00001') || '/x.pdf', 'x.pdf')$$, 'cannot upload');
-- PI pack: completion needs a pack made from every PI PDF on the request (Excel files are not part of it)
select add_document((select id from pi_requests where ref = 'PI-00001'), 'pi_output', (select id from pi_requests where ref = 'PI-00001')::text || '/PI-00001-pi-comparison.xlsx', 'PI-00001-pi-comparison.xlsx');
select pg_temp.expect_error($$select change_status((select id from pi_requests where ref = 'PI-00001'), 'completed')$$, 'Save the PI pack');
select pg_temp.expect_error($$select add_pi_pack((select id from pi_requests where ref = 'PI-00001'), (select id from pi_requests where ref = 'PI-00001')::text || '/p.pdf', 'p.pdf', 'nope', array[(select id from request_documents where file_name = 'pi.pdf')])$$, 'fingerprint');
select pg_temp.expect_error($$select add_pi_pack((select id from pi_requests where ref = 'PI-00001'), (select id from pi_requests where ref = 'PI-00001')::text || '/p.pdf', 'p.pdf', repeat('a', 64), array[(select id from request_documents where file_name = 'PI-00001-pi-comparison.xlsx')])$$, 'changed while');
select pg_temp.expect_error($$select add_pi_pack((select id from pi_requests where ref = 'PI-00001'), (select id from pi_requests where ref = 'PI-00001')::text || '/p.xlsx', 'p.xlsx', repeat('a', 64), array[(select id from request_documents where file_name = 'pi.pdf')])$$, 'must be a PDF');
select add_pi_pack((select id from pi_requests where ref = 'PI-00001'), (select id from pi_requests where ref = 'PI-00001')::text || '/PI-00001-pi-pack-1.pdf', 'PI-00001-pi-pack.pdf', repeat('a', 64), array[(select id from request_documents where file_name = 'pi.pdf')]);
-- a PI added after the pack makes it out of date
select add_document((select id from pi_requests where ref = 'PI-00001'), 'pi_output', (select id from pi_requests where ref = 'PI-00001')::text || '/pi2.pdf', 'pi2.pdf');
select pg_temp.expect_error($$select change_status((select id from pi_requests where ref = 'PI-00001'), 'completed')$$, 'Save the PI pack');
select add_pi_pack((select id from pi_requests where ref = 'PI-00001'), (select id from pi_requests where ref = 'PI-00001')::text || '/PI-00001-pi-pack-2.pdf', 'PI-00001-pi-pack.pdf', repeat('b', 64),
  array(select id from request_documents where request_id = (select id from pi_requests where ref = 'PI-00001') and file_name in ('pi.pdf', 'pi2.pdf')));
do $$ begin
  if not pack_is_current((select id from pi_requests where ref = 'PI-00001')) then raise exception 'pack should be current'; end if;
  raise notice 'ok: completion needs an up-to-date PI pack';
end $$;
select change_status((select id from pi_requests where ref = 'PI-00001'), 'completed');
select pg_temp.expect_error($$select change_status((select id from pi_requests where ref = 'PI-00001'), 'in_progress')$$, 'cannot move');
select pg_temp.expect_error($$select remove_request((select id from pi_requests where ref = 'PI-00002'), 'x')$$, 'Only bsd');
select pg_temp.expect_error($$select change_status('20000000-0000-0000-0000-000000000004', 'completed')$$, 'assigned ops user or bsd');

-- 4b. Ops move their own work freely between Unassigned, Assigned and In progress
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select claim_request((select id from pi_requests where ref = 'PI-00007'), true);
do $$ begin
  if (select status from pi_requests where ref = 'PI-00007') <> 'in_progress' then raise exception 'claim with start should go to in_progress'; end if;
end $$;
select change_status((select id from pi_requests where ref = 'PI-00007'), 'assigned');
select change_status((select id from pi_requests where ref = 'PI-00007'), 'in_progress');
select change_status((select id from pi_requests where ref = 'PI-00007'), 'submitted');
do $$ begin
  if (select assignee_id from pi_requests where ref = 'PI-00007') is not null then raise exception 'release should clear the assignee'; end if;
  raise notice 'ok: ops moved a request between unassigned, assigned and in progress';
end $$;
select claim_request((select id from pi_requests where ref = 'PI-00007'));
select pg_temp.expect_error($$select change_status((select id from pi_requests where ref = 'PI-00007'), 'completed')$$, 'cannot move');
select change_status((select id from pi_requests where ref = 'PI-00007'), 'submitted');

-- 5. Introducer 1 now sees the finished PI (an Excel file on an older completed request stays hidden)
reset role;
insert into request_documents (request_id, kind, storage_path, file_name, uploaded_by) values
 ('20000000-0000-0000-0000-000000000005', 'pi_output', '20000000-0000-0000-0000-000000000005/old-comparison.xlsx', 'old-comparison.xlsx', '00000000-0000-0000-0000-000000000004');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  -- 2 PI PDFs on the older completed request (no pack), and only the newest pack of PI-00001
  if (select count(*) from request_documents where kind = 'pi_output') <> 3 then raise exception 'introducer should see 3 PI files on completed requests, saw %', (select count(*) from request_documents where kind = 'pi_output'); end if;
  if exists (select 1 from request_documents where file_name ilike '%.xlsx') then raise exception 'introducer must never see Excel files'; end if;
  if (select count(*) from request_documents where request_id = (select id from pi_requests where ref = 'PI-00001')) <> 1
     or not (select is_pack and sha256 = repeat('b', 64) from request_documents where request_id = (select id from pi_requests where ref = 'PI-00001')) then
    raise exception 'introducer should see only the newest PI pack of PI-00001';
  end if;
  raise notice 'ok: introducers get only the PI pack (or PI PDFs on older requests), never Excel';
end $$;

-- 5b. Notifications
do $$ begin
  if (select count(*) from notifications where kind = 'completed') <> 1 then raise exception 'Sam should be told PI-00001 completed'; end if;
  if exists (select 1 from notifications where user_id <> auth.uid()) then raise exception 'introducer sees others notifications'; end if;
  if exists (select 1 from request_events where kind in ('assigned','reassigned','started','status_changed','released')) then raise exception 'introducer sees assignment events'; end if;
  raise notice 'ok: introducer got a completed notice and sees no assignment events';
end $$;
select mark_notifications_read();
do $$ begin
  if exists (select 1 from notifications where read_at is null) then raise exception 'mark read failed'; end if;
  raise notice 'ok: notifications can be marked read';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
do $$ begin
  if (select count(*) from notifications) <> 0 then raise exception 'Dana should have no notices'; end if;
end $$;
select refresh_deadline_notifications();
do $$ begin
  if (select count(*) from notifications) <> 0 then raise exception 'introducers must not generate or receive deadline notices'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select refresh_deadline_notifications();
select refresh_deadline_notifications();
do $$ begin
  if (select count(*) from notifications where kind = 'overdue') <> 2 then raise exception 'Olivia should have 2 overdue notices (PI-00002, PI-00003), saw %', (select count(*) from notifications where kind = 'overdue'); end if;
  if (select count(*) from notifications where kind in ('due_soon','overdue')) <> 2 then raise exception 'deadline notices should not repeat'; end if;
  raise notice 'ok: ops get one deadline notice per assigned request';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
do $$ begin
  if (select count(*) from notifications where kind = 'resubmitted') <> 1 then raise exception 'Omar should be told PI-00004 was corrected'; end if;
  if (select count(*) from notifications where kind = 'overdue') <> 1 then raise exception 'Omar should have 1 overdue notice'; end if;
  raise notice 'ok: ops told when a sent-back request is corrected';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if (select count(*) from notifications where kind = 'overdue') <> 3 then raise exception 'bsd should have 3 overdue notices, saw %', (select count(*) from notifications where kind = 'overdue'); end if;
  raise notice 'ok: bsd gets deadline notices for every open request';
end $$;

-- 6. Bsd sees all, assigns, removes; cannot read client details
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if (select count(*) from pi_requests) <> 7 then raise exception 'bsd should see all 7, saw %', (select count(*) from pi_requests); end if;
  if exists (select 1 from request_clients) then raise exception 'bsd sees client details'; end if;
  raise notice 'ok: bsd sees every request but not client details';
end $$;
select assign_request((select id from pi_requests where ref = 'PI-00002'), '00000000-0000-0000-0000-000000000004');
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
do $$ begin
  if (select count(*) from notifications where kind = 'assigned') <> 1 then raise exception 'Omar should be told about the assignment'; end if;
  raise notice 'ok: ops notified when bsd assigns a request';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select pg_temp.expect_error($$select assign_request((select id from pi_requests where ref = 'PI-00002'), '00000000-0000-0000-0000-000000000001')$$, 'ops user');
select pg_temp.expect_error($$select assign_request((select id from pi_requests where ref = 'PI-00001'), '00000000-0000-0000-0000-000000000004')$$, 'cannot be reassigned');
select pg_temp.expect_error($$select remove_request((select id from pi_requests where ref = 'PI-00002'), '')$$, 'reason is required');
select remove_request((select id from pi_requests where ref = 'PI-00002'), 'Client withdrew');
select pg_temp.expect_error($$select change_status((select id from pi_requests where ref = 'PI-00002'), 'in_progress')$$, 'removed');
-- bsd no longer manages users, settings or the audit log; admin does (and does not see requests).
select pg_temp.expect_error($$select admin_update_user('00000000-0000-0000-0000-000000000004', 'ops', false)$$, 'Only an admin');
select pg_temp.expect_error($$select update_settings(72, 24, true)$$, 'Only an admin');
do $$ begin
  if exists (select 1 from audit_log) then raise exception 'bsd should not read the audit log'; end if;
  if (select count(*) from profiles) < 6 then raise exception 'bsd should still see everyone (to assign requests)'; end if;
  raise notice 'ok: bsd cannot manage users, change settings or read the audit log';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select pg_temp.expect_error($$select admin_update_user('00000000-0000-0000-0000-000000000006', 'bsd', true)$$, 'own admin');
select pg_temp.expect_error($$select admin_update_user('00000000-0000-0000-0000-000000000006', 'admin', false)$$, 'own admin');
select pg_temp.expect_error($$select admin_update_user('00000000-0000-0000-0000-0000000000ff', 'ops', true)$$, 'User not found');
select pg_temp.expect_error($$select assign_request((select id from pi_requests where ref = 'PI-00001'), '00000000-0000-0000-0000-000000000004')$$, 'Only bsd');
select admin_update_user('00000000-0000-0000-0000-000000000004', 'ops', false);
do $$ begin
  if (select count(*) from audit_log where action = 'request.removed') < 1 then raise exception 'removal not audited'; end if;
  if (select count(*) from profiles) < 6 then raise exception 'admin should see everyone'; end if;
  if exists (select 1 from pi_requests) or exists (select 1 from request_clients) or exists (select 1 from request_list) then
    raise exception 'admin should not see requests or client details'; end if;
  raise notice 'ok: admin manages users and reads the audit log, but sees no requests';
end $$;
select pg_temp.expect_error($$delete from audit_log$$, 'permission denied');
select pg_temp.expect_error($$select log_event('fake', 'x', 'y')$$, 'permission denied');

-- 7. Ops 2 deactivated: sees nothing
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
do $$ begin
  if (select count(*) from pi_requests) <> 0 then raise exception 'deactivated user still sees requests'; end if;
  raise notice 'ok: deactivated user sees nothing';
end $$;
-- 8. Priority (urgent flag): ops and bsd only. Introducers can neither see nor set it, nor see due times.
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select set_priority((select id from pi_requests where ref = 'PI-00007'), 'urgent')$$, 'Only the assigned ops user or bsd');
select create_request('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"6 to 10 years","sum_assured_band":"Up to S$100,000","priority":"urgent","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"100000"}',
                      '{"client_name":"[Sample] Client Hotel"}');
select pg_temp.expect_error($$select priority from pi_requests$$, 'permission denied');
select pg_temp.expect_error($$select urgent_auto from pi_requests$$, 'permission denied');
select pg_temp.expect_error($$select due_at from pi_requests$$, 'permission denied');
select pg_temp.expect_error($$select paused_at from pi_requests$$, 'permission denied');
select pg_temp.expect_error($$select * from pi_requests$$, 'permission denied');
select pg_temp.expect_error($$update request_list set status = 'completed'$$, 'cannot update view');
do $$ begin
  if (select count(*) from request_list) <> 5 then raise exception 'introducer 1 should list 5 requests, saw %', (select count(*) from request_list); end if;
  if exists (select 1 from request_list where introducer_id <> auth.uid()) then raise exception 'request_list shows other introducers'' requests'; end if;
  if exists (select 1 from request_list where priority is not null or urgent_auto is not null or due_at is not null or paused_at is not null) then
    raise exception 'introducer sees priority or deadline fields'; end if;
  if exists (select 1 from request_events where kind = 'priority_changed' or detail ilike '%urgent%') then raise exception 'introducer sees urgent changes on the timeline'; end if;
  if exists (select 1 from notifications where kind = 'urgent' or message ilike '%urgent%') then raise exception 'introducer got an urgent notice'; end if;
  raise notice 'ok: introducers cannot see or set the urgent flag or due times';
end $$;
reset role;
do $$ begin
  if (select priority from pi_requests where ref = 'PI-00008') <> 'normal' then raise exception 'a priority sent by an introducer should be ignored'; end if;
  if (select due_at from pi_requests where ref = 'PI-00008') < now() + interval '47 hours' then raise exception 'new request should be due in 48h'; end if;
end $$;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select set_priority('20000000-0000-0000-0000-000000000001', 'urgent')$$, 'not found');
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($$select set_priority((select id from pi_requests where ref = 'PI-00007'), 'urgent')$$, 'Only the assigned ops user or bsd');
select pg_temp.expect_error($$select generate_deadline_notifications()$$, 'permission denied');
select pg_temp.expect_error($$select mark_overdue_urgent()$$, 'permission denied');
select pg_temp.expect_error($$update request_list set status = 'completed'$$, 'cannot update view');
do $$ begin
  if (select priority from request_list where ref = 'PI-00003') <> 'urgent' or not (select urgent_auto from request_list where ref = 'PI-00003') then
    raise exception 'overdue PI-00003 should be urgent automatically for ops'; end if;
  if (select due_at from request_list where ref = 'PI-00003') is null then raise exception 'ops should see the due time'; end if;
  if (select priority from request_list where ref = 'PI-00007') <> 'normal' then raise exception 'PI-00007 is not overdue and should be normal'; end if;
  raise notice 'ok: ops see overdue requests as urgent automatically';
end $$;
select pg_temp.expect_error($$select set_priority('20000000-0000-0000-0000-000000000003', 'normal')$$, 'Overdue requests stay urgent');
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if (select priority from request_list where ref = 'PI-00004') <> 'urgent' then raise exception 'PI-00004 was overdue before it was sent back and should stay urgent'; end if;
end $$;
select pg_temp.expect_error($$select set_priority('20000000-0000-0000-0000-000000000003', 'normal')$$, 'Overdue requests stay urgent');
select assign_request((select id from pi_requests where ref = 'PI-00008'), '00000000-0000-0000-0000-000000000003');
select set_priority((select id from pi_requests where ref = 'PI-00008'), 'urgent');
select pg_temp.expect_error($$select set_priority((select id from pi_requests where ref = 'PI-00008'), 'high')$$, 'normal or urgent');
do $$ begin
  if (select priority from request_list where ref = 'PI-00008') <> 'urgent' or (select urgent_auto from request_list where ref = 'PI-00008') then
    raise exception 'bsd could not flag PI-00008 urgent by hand'; end if;
  if not exists (select 1 from request_events e join pi_requests r on r.id = e.request_id
                 where r.ref = 'PI-00008' and e.kind = 'priority_changed' and not e.introducer_visible) then
    raise exception 'priority change should be on the staff timeline only'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if (select count(*) from notifications where kind = 'urgent') <> 1 then raise exception 'Olivia should be told PI-00008 is urgent'; end if;
  raise notice 'ok: bsd and the assigned ops user flag requests urgent; the assignee is told';
end $$;

-- 8b. Requests that become overdue as time passes are marked urgent by the deadline check
reset role;
alter table pi_requests disable trigger pi_requests_overdue_urgent;
update pi_requests set due_at = now() - interval '1 hour' where ref = 'PI-00007';
alter table pi_requests enable trigger pi_requests_overdue_urgent;
select generate_deadline_notifications();
do $$ begin
  if (select priority from pi_requests where ref = 'PI-00007') <> 'urgent' or not (select urgent_auto from pi_requests where ref = 'PI-00007') then
    raise exception 'the deadline check should mark overdue PI-00007 urgent'; end if;
  if not exists (select 1 from request_events e join pi_requests r on r.id = e.request_id where r.ref = 'PI-00007'
                 and e.detail = 'Marked urgent automatically: overdue' and not e.introducer_visible) then
    raise exception 'automatic urgent flag should be on the staff timeline'; end if;
  if exists (select 1 from notifications n join profiles p on p.id = n.user_id
             where n.kind = 'overdue' and n.message not like 'URGENT %') then raise exception 'overdue notices should say URGENT'; end if;
  raise notice 'ok: the deadline check marks newly overdue requests urgent';
end $$;
set role authenticated;

-- 9. Reopen a completed request
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($$select reopen_request('20000000-0000-0000-0000-000000000001', 'x')$$, 'Only the introducer who submitted it or bsd');
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select reopen_request('20000000-0000-0000-0000-000000000001', 'x')$$, 'not found');
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select reopen_request('20000000-0000-0000-0000-000000000001', ' ')$$, 'wants changed');
select pg_temp.expect_error($$select reopen_request((select id from pi_requests where ref = 'PI-00007'), 'x')$$, 'Only a completed');
select reopen_request('20000000-0000-0000-0000-000000000001', 'Client wants 30 years cover');
do $$ begin
  if (select status from pi_requests where ref = 'PI-00001') <> 'in_progress' then raise exception 'reopen should go back to the same ops user, in progress'; end if;
  if (select assignee_id from pi_requests where ref = 'PI-00001') <> '00000000-0000-0000-0000-000000000003' then raise exception 'reopen lost the assignee'; end if;
  if exists (select 1 from request_documents d where d.request_id = '20000000-0000-0000-0000-000000000001' and d.kind = 'pi_output') then raise exception 'introducer should not see PIs of a reopened request'; end if;
  if not exists (select 1 from request_events where request_id = '20000000-0000-0000-0000-000000000001' and kind = 'reopened') then raise exception 'reopen event hidden from introducer'; end if;
end $$;
reset role;
do $$ begin
  if (select due_at from pi_requests where ref = 'PI-00001') < now() + interval '47 hours' then raise exception 'reopen should restart the deadline'; end if;
end $$;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if (select count(*) from notifications where kind = 'reopened') <> 1 then raise exception 'Olivia should be told PI-00001 was reopened'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select reopen_request('20000000-0000-0000-0000-000000000005', 'Client asked for a lower sum assured');
do $$ begin
  if (select status from pi_requests where ref = 'PI-00005') <> 'submitted' or (select assignee_id from pi_requests where ref = 'PI-00005') is not null then
    raise exception 'reopen with a deactivated assignee should go to the unassigned pool'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if (select count(*) from notifications where kind = 'reopened') <> 1 then raise exception 'Sam should be told bsd reopened PI-00005'; end if;
  raise notice 'ok: completed requests can be reopened by their introducer or bsd';
end $$;

-- 10. Configurable deadline (admin only)
do $$ begin
  if (select deadline_hours from app_settings) <> 48 then raise exception 'introducers should be able to read the settings'; end if;
end $$;
select pg_temp.expect_error($$select update_settings(72, 24, true)$$, 'Only an admin');
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
create temp table due_before as select ref, due_at from request_list;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select pg_temp.expect_error($$select update_settings(24, 24, true)$$, 'shorter than the deadline');
select pg_temp.expect_error($$select update_settings(0, 0, true)$$, 'between 1 and 720');
select update_settings(72, 24, true);
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if exists (select 1 from request_list r join due_before b using (ref)
             where r.status not in ('completed', 'removed') and r.due_at <> b.due_at + interval '24 hours') then
    raise exception 'open requests should move by the change in deadline'; end if;
  if exists (select 1 from request_list r join due_before b using (ref) where r.status in ('completed', 'removed') and r.due_at <> b.due_at) then
    raise exception 'closed requests should not move'; end if;
  raise notice 'ok: admin changes the deadline and open requests follow';
  if (select priority from request_list where ref = 'PI-00007') <> 'normal' then raise exception 'automatic urgent should clear when the deadline moves later'; end if;
  if not exists (select 1 from request_events e join pi_requests r on r.id = e.request_id where r.ref = 'PI-00007'
                 and e.detail = 'Urgent flag removed automatically: no longer overdue') then raise exception 'automatic clear not on the timeline'; end if;
  if (select priority from request_list where ref = 'PI-00008') <> 'urgent' then raise exception 'a flag set by hand should stay'; end if;
  if (select priority from request_list where ref = 'PI-00003') <> 'urgent' then raise exception 'PI-00003 is still overdue and should stay urgent'; end if;
  raise notice 'ok: automatic urgent clears when no longer overdue; flags set by hand stay';
end $$;

-- 11. The clock pauses while a request is sent back
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select change_status('20000000-0000-0000-0000-000000000001', 'sent_back', 'Which cover term?');
do $$ begin
  if (select paused_at from request_list where ref = 'PI-00001') is null then raise exception 'sending back should pause the clock'; end if;
end $$;
reset role; update pi_requests set paused_at = now() - interval '10 hours' where ref = 'PI-00001';
create temp table due_paused as select due_at from pi_requests where ref = 'PI-00001';
grant select on due_paused to authenticated;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select resubmit_request('20000000-0000-0000-0000-000000000001');
reset role;
do $$ begin
  if (select paused_at from pi_requests where ref = 'PI-00001') is not null then raise exception 'resubmit should restart the clock'; end if;
  if (select due_at from pi_requests where ref = 'PI-00001') < (select due_at from due_paused) + interval '10 hours' then raise exception 'paused time should be added to the deadline'; end if;
  raise notice 'ok: sent-back time does not count against the deadline';
end $$;
-- Completing (or removing) an overdue request clears the automatic flag
update pi_requests set status = 'completed', completed_at = now() where ref = 'PI-00003';
do $$ begin
  if (select priority from pi_requests where ref = 'PI-00003') <> 'normal' then raise exception 'completing should clear the automatic urgent flag'; end if;
  raise notice 'ok: completed requests lose the automatic urgent flag';
end $$;
update pi_requests set status = 'in_progress', completed_at = null where ref = 'PI-00003';
do $$ begin
  if (select priority from pi_requests where ref = 'PI-00003') <> 'urgent' then raise exception 'back in progress and overdue: urgent again'; end if;
end $$;
set role authenticated;

-- 12. Bulk assign (bsd)
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($$select assign_requests(array['20000000-0000-0000-0000-000000000005']::uuid[], '00000000-0000-0000-0000-000000000003')$$, 'Only bsd');
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ declare n int; begin
  n := assign_requests(array(select id from pi_requests where ref in ('PI-00005', 'PI-00007', 'PI-00008', 'PI-00003')), '00000000-0000-0000-0000-000000000003');
  if n <> 2 then raise exception 'bulk assign should assign 2 (PI-00003 and PI-00008 already with Olivia), did %', n; end if;
  if (select count(*) from pi_requests where assignee_id = '00000000-0000-0000-0000-000000000003' and ref in ('PI-00005', 'PI-00007', 'PI-00008')) <> 3 then raise exception 'bulk assign failed'; end if;
  raise notice 'ok: bsd assigns several requests at once';
end $$;
select pg_temp.expect_error($$select assign_requests(array['20000000-0000-0000-0000-000000000002']::uuid[], '00000000-0000-0000-0000-000000000003')$$, 'cannot be reassigned');

-- 13. Saved filters are private to each user
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select save_filter('Urgent only', '{"priority":"urgent"}');
select save_filter('Urgent only', '{"priority":"urgent","status":"open"}');
select pg_temp.expect_error($$insert into saved_filters (name) values ('x')$$, 'permission denied');
do $$ begin
  if (select count(*) from saved_filters) <> 1 then raise exception 'saving the same name should replace it'; end if;
  if (select filters ->> 'status' from saved_filters) <> 'open' then raise exception 'saved filter not updated'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
do $$ begin
  if exists (select 1 from saved_filters) then raise exception 'Dana sees Sam''s saved filters'; end if;
end $$;
select delete_saved_filter((select id from saved_filters limit 1));
select set_email_alerts(false);
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if (select count(*) from saved_filters) <> 1 then raise exception 'saved filter missing'; end if;
  if not (select email_alerts from profiles where id = auth.uid()) then raise exception 'Dana changed Sam''s email setting'; end if;
end $$;
select delete_saved_filter((select id from saved_filters limit 1));
do $$ begin
  if exists (select 1 from saved_filters) then raise exception 'delete saved filter failed'; end if;
  raise notice 'ok: saved filters and email preferences are per user';
end $$;
-- NRIC is not collected or stored any more.
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'request_clients' and column_name = 'nric')
    then raise exception 'request_clients still has an nric column'; end if;
  raise notice 'ok: no NRIC column';
end $$;

-- Files: SQL can't delete storage rows (as on Supabase). Through the Storage API only the uploader can delete,
-- and only once the file is off the request.
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select set_config('my.req', (select id::text from pi_requests where assignee_id = auth.uid() and status = 'in_progress' limit 1), false);
insert into storage.objects (bucket_id, name) values ('request-docs', current_setting('my.req') || '/del.pdf');
select set_config('my.doc', add_document(current_setting('my.req')::uuid, 'pi_output', current_setting('my.req') || '/del.pdf', 'del.pdf')::text, false);
select pg_temp.expect_error($$delete from storage.objects where name = current_setting('my.req') || '/del.pdf'$$, 'Use the Storage API');
select set_config('storage.allow_delete_query', 'true', false);
delete from storage.objects where name = current_setting('my.req') || '/del.pdf';
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select remove_document(current_setting('my.doc')::uuid)$$, 'cannot remove');
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if not exists (select 1 from storage.objects where name = current_setting('my.req') || '/del.pdf') then raise exception 'a file still on the request was deleted'; end if;
end $$;
select remove_document(current_setting('my.doc')::uuid);
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
delete from storage.objects where name = current_setting('my.req') || '/del.pdf';
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if not exists (select 1 from storage.objects where name = current_setting('my.req') || '/del.pdf') then raise exception 'someone else deleted the uploader''s file'; end if;
end $$;
delete from storage.objects where name = current_setting('my.req') || '/del.pdf';
do $$ begin
  if exists (select 1 from storage.objects where name = current_setting('my.req') || '/del.pdf') then raise exception 'uploader could not delete their removed file'; end if;
  raise notice 'ok: files are deleted through the Storage API, by the uploader, once off the request';
end $$;
select set_config('storage.allow_delete_query', '', false);

-- Module access: admin switches modules per user and per role; switched off = blocked in the database too.
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if my_modules() <> '{pi_requests,product_matrix,knowledge_hub}' then raise exception 'ops should start with PI Requests and Knowledge Hub, got %', my_modules(); end if;
end $$;
select pg_temp.expect_error($$select admin_set_user_module('00000000-0000-0000-0000-000000000003', 'pi_requests', true)$$, 'Only an admin');
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select pg_temp.expect_error($$select admin_set_role_module('ops', 'pi_requests', false)$$, 'Only an admin');
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select admin_set_user_module('00000000-0000-0000-0000-000000000003', 'pi_requests', false);
-- Introducer Intelligence, Content Studio and LinkedIn Outreach were removed (1zg): they can't be switched on any more.
select pg_temp.expect_error($$select admin_set_user_module('00000000-0000-0000-0000-000000000003', 'introducer_intelligence', true)$$, 'Unknown module');
select pg_temp.expect_error($$select admin_set_role_module('ops', 'content_studio', true)$$, 'Unknown module');
select pg_temp.expect_error($$select admin_set_role_module('bsd', 'linkedin_outreach', true)$$, 'Unknown module');
select pg_temp.expect_error($$select admin_set_user_module('00000000-0000-0000-0000-000000000006', 'pi_requests', true)$$, 'can''t be given to the admin role');
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if my_modules() <> '{product_matrix,knowledge_hub}' then raise exception 'switched-off ops still has PI Requests'; end if;
  if exists (select 1 from pi_requests) then raise exception 'switched-off ops still sees requests'; end if;
  raise notice 'ok: switched-off user sees no requests';
end $$;
select pg_temp.expect_error($$select claim_request((select id from pi_requests limit 1))$$, '*');
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select pg_temp.expect_error($$select assign_request((select id from pi_requests where status not in ('completed','removed') limit 1), '00000000-0000-0000-0000-000000000003')$$, '*');
do $$ begin
  if '00000000-0000-0000-0000-000000000003' in (select module_members('pi_requests')) then raise exception 'switched-off ops listed as PI member'; end if;
  if '00000000-0000-0000-0000-000000000005' not in (select module_members('pi_requests')) then raise exception 'bsd missing from PI members'; end if;
  raise notice 'ok: requests cannot be given to a switched-off user';
end $$;
-- Role default off for introducers; a per-user switch overrides it.
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select admin_set_role_module('introducer', 'pi_requests', false);
select admin_set_user_module('00000000-0000-0000-0000-000000000002', 'pi_requests', true);
select admin_set_user_module('00000000-0000-0000-0000-000000000001', 'knowledge_hub', true);
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if exists (select 1 from pi_requests) or exists (select 1 from request_clients) then raise exception 'introducer sees requests with PI off by role'; end if;
  if my_modules() <> '{product_matrix,knowledge_hub}' then raise exception 'introducer 1 modules wrong: %', my_modules(); end if;
end $$;
select pg_temp.expect_error($$select create_request('{}'::jsonb, '{}'::jsonb)$$, '*');
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
do $$ begin
  if not exists (select 1 from pi_requests) then raise exception 'introducer 2 switched on but sees nothing'; end if;
  if (select count(*) from user_module_access) <> 1 then raise exception 'users should see only their own switches'; end if;
  raise notice 'ok: role defaults and per-user switches';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select admin_set_role_module('introducer', 'pi_requests', true);
select admin_set_user_module('00000000-0000-0000-0000-000000000002', 'pi_requests', null);
select admin_set_user_module('00000000-0000-0000-0000-000000000001', 'knowledge_hub', null);
select admin_set_user_module('00000000-0000-0000-0000-000000000003', 'pi_requests', null);
do $$ begin
  if exists (select 1 from user_module_access) then raise exception 'back-to-default should remove switches'; end if;
  if (select count(*) from audit_log where action like 'access.%') < 8 then raise exception 'module changes not audited'; end if;
  raise notice 'ok: module changes are audit-logged';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if my_modules() <> '{pi_requests,product_matrix,knowledge_hub}' then raise exception 'ops1 not restored'; end if;
  raise notice 'ok: module access';
end $$;

-- Automatic deletion of long-overdue requests (19 Nov 2026)
reset role;
do $$
declare intro uuid := '00000000-0000-0000-0000-000000000001'; ops uuid := '00000000-0000-0000-0000-000000000003';
begin
  insert into pi_requests (id, ref, introducer_id, status, assignee_id, age_band, gender, smoker, coverage_term, sum_assured_band, due_at, paused_at, completed_at) values
    ('90000000-0000-0000-0000-000000000001', 'PI-90001', intro, 'in_progress', ops, '30 to 34', 'Male', false, 'x', 'y', now() - interval '31 days', null, null),
    ('90000000-0000-0000-0000-000000000002', 'PI-90002', intro, 'submitted',  null, '30 to 34', 'Male', false, 'x', 'y', now() - interval '45 days', null, null),
    ('90000000-0000-0000-0000-000000000003', 'PI-90003', intro, 'in_progress', ops, '30 to 34', 'Male', false, 'x', 'y', now() - interval '29 days', null, null),
    ('90000000-0000-0000-0000-000000000004', 'PI-90004', intro, 'completed',  ops,  '30 to 34', 'Male', false, 'x', 'y', now() - interval '90 days', null, now() - interval '80 days'),
    ('90000000-0000-0000-0000-000000000005', 'PI-90005', intro, 'removed',    null, '30 to 34', 'Male', false, 'x', 'y', now() - interval '90 days', null, null),
    ('90000000-0000-0000-0000-000000000006', 'PI-90006', intro, 'sent_back',  ops,  '30 to 34', 'Male', false, 'x', 'y', now() - interval '60 days', now() - interval '59 days', null),
    ('90000000-0000-0000-0000-000000000007', 'PI-90007', intro, 'sent_back',  ops,  '30 to 34', 'Male', false, 'x', 'y', now() - interval '40 days', null, null);
  insert into request_clients (request_id, owner_id, client_name, contact)
    select id, intro, '[Sample] Client ' || ref, '9123 4567' from pi_requests where ref like 'PI-900%';
  insert into request_comments (request_id, author_id, body) values ('90000000-0000-0000-0000-000000000001', intro, 'Client [Sample] Zed prefers 25 years');
  insert into request_documents (id, request_id, kind, storage_path, file_name, uploaded_by) values
    ('91000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000001', 'attachment', '90000000-0000-0000-0000-000000000001/zed-form.pdf', 'Zed form.pdf', intro),
    ('91000000-0000-0000-0000-000000000002', '90000000-0000-0000-0000-000000000001', 'pi_output',  '90000000-0000-0000-0000-000000000001/PI1.pdf', 'PI1.pdf', ops),
    ('91000000-0000-0000-0000-000000000004', '90000000-0000-0000-0000-000000000004', 'pi_output',  '90000000-0000-0000-0000-000000000004/PI1.pdf', 'PI1.pdf', ops);
  insert into storage.objects (bucket_id, name) select 'request-docs', storage_path from request_documents where id::text like '91000000%';
  insert into notifications (user_id, request_id, kind, message) values (ops, '90000000-0000-0000-0000-000000000001', 'overdue', 'PI-90001 is overdue');
  insert into audit_log (actor_id, action, entity, entity_id, details) values
    (ops, 'request.sent_back', 'pi_request', 'PI-90001', '{"reason":"Zed''s age?"}'),
    (ops, 'request.in_progress', 'pi_request', 'PI-90001', '{"reason":null}'),
    (intro, 'document.viewed', 'request_document', '91000000-0000-0000-0000-000000000001', '{"file":"Zed form.pdf"}'),
    (ops, 'document.viewed', 'request_document', '91000000-0000-0000-0000-000000000004', '{"file":"PI1.pdf"}');
end $$;
set role authenticated;

-- Only an admin sees the preview, changes the setting or runs it; nobody can call the internal functions.
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select pg_temp.expect_error($$select * from preview_overdue_deletion()$$, 'Only an admin');
select pg_temp.expect_error($$select * from run_overdue_deletion()$$, 'Only an admin');
select pg_temp.expect_error($$select update_auto_delete(true, 1)$$, 'Only an admin');
select pg_temp.expect_error($$select * from delete_overdue_requests()$$, 'permission denied');
select pg_temp.expect_error($$select * from overdue_requests_to_delete()$$, 'permission denied');
select pg_temp.expect_error($$select * from files_to_clean(10)$$, 'permission denied');
select pg_temp.expect_error($$select files_cleaned('request-docs', '{x}')$$, 'permission denied');
select pg_temp.expect_error($$select * from storage_cleanup_queue$$, 'permission denied');
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select pg_temp.expect_error($$select update_auto_delete(true, 0)$$, 'between 1 and 365');
do $$ begin
  if (select array_agg(ref order by ref) from preview_overdue_deletion()) <> '{PI-90001,PI-90002,PI-90007}' then
    raise exception 'preview should list exactly the open requests overdue > 30 days, got %', (select array_agg(ref order by ref) from preview_overdue_deletion());
  end if;
  if (select files from preview_overdue_deletion() where ref = 'PI-90001') <> 2 then raise exception 'preview file count wrong'; end if;
  if (select days_overdue from preview_overdue_deletion() where ref = 'PI-90002') <> 45 then raise exception 'preview days overdue wrong'; end if;
  raise notice 'ok: preview lists open requests overdue > 30 days (not completed, removed, paused or 29 days)';
end $$;
-- Switched off: nothing is deleted, and run now refuses.
select update_auto_delete(false, 30);
select pg_temp.expect_error($$select * from run_overdue_deletion()$$, 'switched off');
reset role;
do $$ begin
  if exists (select 1 from delete_overdue_requests()) then raise exception 'deleted while switched off'; end if;
  if (select count(*) from pi_requests where ref like 'PI-900%') <> 7 then raise exception 'switched off still deleted'; end if;
end $$;
set role authenticated;
select update_auto_delete(true, 30);
-- The daily schedule runs it as the database (no signed-in user).
reset role;
select pg_temp.as_user(null);
do $$ declare got text[]; begin
  select array_agg(ref order by ref) into got from delete_overdue_requests();
  if got <> '{PI-90001,PI-90002,PI-90007}' then raise exception 'deleted the wrong requests: %', got; end if;
  if (select array_agg(ref order by ref) from pi_requests where ref like 'PI-900%') <> '{PI-90003,PI-90004,PI-90005,PI-90006}' then raise exception 'kept the wrong requests'; end if;
  if exists (select 1 from request_clients where request_id in ('90000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', '90000000-0000-0000-0000-000000000007')) then raise exception 'client details kept'; end if;
  if exists (select 1 from request_comments where request_id = '90000000-0000-0000-0000-000000000001') then raise exception 'comments kept'; end if;
  if exists (select 1 from request_documents where request_id = '90000000-0000-0000-0000-000000000001') then raise exception 'file records kept'; end if;
  if exists (select 1 from notifications where request_id = '90000000-0000-0000-0000-000000000001') then raise exception 'notifications kept'; end if;
  if exists (select 1 from request_events where request_id = '90000000-0000-0000-0000-000000000001') then raise exception 'timeline kept'; end if;
  if (select count(*) from storage.objects where name like '90000000-0000-0000-0000-000000000001/%') <> 2 then raise exception 'files must stay for the Storage API (no SQL delete)'; end if;
  if (select array_agg(path order by path) from storage_cleanup_queue) <> '{90000000-0000-0000-0000-000000000001/PI1.pdf,90000000-0000-0000-0000-000000000001/zed-form.pdf}' then
    raise exception 'files not queued for removal: %', (select array_agg(path) from storage_cleanup_queue);
  end if;
  if (select count(*) from audit_log where action = 'request.auto_deleted' and actor_id is null) <> 3 then raise exception 'one system audit entry per deletion expected'; end if;
  if exists (select 1 from audit_log where details::text ~ 'Zed|Client PI-900|9123') then raise exception 'client text left in the audit log: %', (select array_agg(action || ' ' || details::text) from audit_log where details::text ~ 'Zed|Client PI-900|9123'); end if;
  if (select details ->> 'request' from audit_log where entity_id = '91000000-0000-0000-0000-000000000001') <> 'PI-90001' then raise exception 'document audit entry not marked'; end if;
  if (select details from audit_log where action = 'request.sent_back' and entity_id = 'PI-90001') <> '{"reason": null, "request": "PI-90001", "details_removed": true}' then raise exception 'reason not emptied: %', (select details from audit_log where action = 'request.sent_back' and entity_id = 'PI-90001'); end if;
  if (select details from audit_log where action = 'request.in_progress' and entity_id = 'PI-90001') <> '{"reason": null}' then raise exception 'entry without a reason should be left alone'; end if;
  if (select details ->> 'file' from audit_log where entity_id = '91000000-0000-0000-0000-000000000004') <> 'PI1.pdf' then raise exception 'audit of a kept request was changed'; end if;
  if (select (details ->> 'days_overdue')::int from audit_log where action = 'request.auto_deleted' and entity_id = 'PI-90002') <> 45 then raise exception 'audit days overdue wrong'; end if;
  if exists (select 1 from delete_overdue_requests()) then raise exception 'second run should delete nothing'; end if;
  raise notice 'ok: overdue requests deleted with client details, comments, files queued; audit has no client text';
end $$;
-- The Edge Function (service role) takes the queue and reports back.
set role service_role;
do $$ begin
  if (select count(*) from files_to_clean(10)) <> 2 then raise exception 'service role should see 2 queued files'; end if;
  perform files_cleaned('request-docs', '{90000000-0000-0000-0000-000000000001/PI1.pdf}', 'Storage API 500: try later');
  if (select attempts from storage_cleanup_queue where path like '%PI1.pdf') <> 1 then raise exception 'failure not counted'; end if;
  perform files_cleaned('request-docs', array(select path from files_to_clean(10)));
  if exists (select 1 from storage_cleanup_queue) then raise exception 'queue not emptied'; end if;
  raise notice 'ok: clean-up queue for the Edge Function';
end $$;
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
do $$ begin
  if files_waiting_for_cleanup() <> 0 then raise exception 'admin count wrong'; end if;
  if (select count(*) from audit_log where action = 'settings.auto_delete') <> 2 then raise exception 'setting changes not audited'; end if;
  raise notice 'ok: automatic deletion of long-overdue requests';
end $$;

-- Teach a new insurer: ops/bsd save places (labels only), introducers can't see or add them, bsd/admin delete them.
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if teach_insurer('[{"insurer":"Maple Life","field":"death_sa","how":"beside","label":"face amount","offset":1,"factor":1,"cut":"","plan":"Maple Term 20"},
                     {"insurer":"Maple Life","field":"annual_premium","how":"under","label":"monthly premium","offset":0,"factor":12,"cut":"","plan":"Maple Term 20"}]') <> 2
    then raise exception 'ops should save 2 places'; end if;
  if teach_insurer('[{"insurer":"maple life","field":"death_sa","how":"beside","label":"face amount","offset":1,"factor":1,"cut":"","plan":"maple term 20"}]') <> 0
    then raise exception 'the same place should not be saved twice'; end if;
  if (select count(*) from insurer_label_rules) <> 2 then raise exception 'ops should read the places'; end if;
  raise notice 'ok: ops teach the reader';
  -- A place in a year-by-year table, then the same place again as a correction: kept once, marked as a correction.
  if teach_insurer('[{"insurer":"Maple Life","field":"total_premium","how":"row","label":"paid to-date","offset":0,"factor":1,"cut":"","plan":"Maple Term 20","row":"term"}]') <> 1
    then raise exception 'ops should save a table row place'; end if;
  if teach_insurer('[{"insurer":"Maple Life","field":"total_premium","how":"row","label":"paid to-date","offset":0,"factor":1,"cut":"","plan":"Maple Term 20","row":"term","corrects":true}]') <> 0
    then raise exception 'a known place taught again is not new'; end if;
  if not (select corrects from insurer_label_rules where how = 'row') then raise exception 'the place should now be marked as a correction'; end if;
  if (select count(*) from insurer_label_rules) <> 3 then raise exception 'the row place should be kept once'; end if;
  raise notice 'ok: table rows and corrections are remembered';
  if teach_insurer('[{"insurer":"Maple Life","field":"campaigns","how":"na","label":"na","offset":0,"factor":1,"cut":"","plan":"Maple Term 20"}]') <> 1
    then raise exception 'ops should save an NA for a plan'; end if;
  raise notice 'ok: NAs per plan are remembered';
end $$;
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Maple Life","field":"total_premium","how":"row","label":"paid to-date","offset":0,"factor":1,"row":"first"}]')$$, 'insurer_label_rules_row_at_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Maple Life","field":"campaigns","how":"na","label":"na","offset":0,"factor":1,"plan":""}]')$$, 'insurer_label_rules_na_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Maple Life","field":"death_sa","how":"beside","label":"monthly payment: $31.00","offset":0,"factor":1}]')$$, 'insurer_label_rules_label_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Maple Life","field":"death_sa","how":"beside","label":"sum 250000","offset":0,"factor":1}]')$$, 'insurer_label_rules_label_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Maple Life","field":"nric","how":"beside","label":"nric","offset":1,"factor":1}]')$$, 'insurer_label_rules_field_check');
select pg_temp.expect_error($$insert into insurer_label_rules (insurer, field, how, label) values ('X', 'death_sa', 'beside', 'amount')$$, 'permission denied');
select pg_temp.expect_error($$select forget_insurer_rules(array(select id from insurer_label_rules))$$, 'Only bsd or an admin');
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if exists (select 1 from insurer_label_rules) then raise exception 'introducer sees learned places'; end if;
  raise notice 'ok: introducers do not see learned places';
end $$;
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Maple Life","field":"death_sa","how":"beside","label":"amount","offset":1,"factor":1}]')$$, 'Only ops or bsd');
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
do $$ begin
  if (select count(*) from insurer_label_rules) <> 4 then raise exception 'admin should see the places'; end if;
  if forget_insurer_rules(array(select id from insurer_label_rules where field = 'death_sa')) <> 1 then raise exception 'admin should delete 1'; end if;
  raise notice 'ok: admin deletes learned places';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if forget_insurer_rules(array(select id from insurer_label_rules)) <> 3 then raise exception 'bsd should delete 3'; end if;
  raise notice 'ok: bsd deletes learned places';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
do $$ begin
  if (select count(*) from audit_log where action = 'insurer.taught' and entity_id = 'Maple Life' and details ->> 'places' = '2') <> 1 then raise exception 'teaching not audited'; end if;
  if (select count(*) from audit_log where action = 'insurer.forgotten') <> 2 then raise exception 'deleting not audited'; end if;
  raise notice 'ok: teaching and deleting are in the audit log';
end $$;
-- More kinds of place (20261213000001, Kumar 10 Dec 2026): values in sentences, words in other languages, a plan's
-- currency when its PIs show only "$", number styles, the currency and Terminal Illness fields.
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if teach_insurer('[{"insurer":"Nusa Life","field":"total_premium","how":"near","label":"you would pay","offset":0,"factor":1,"cut":"","plan":"Nusa Term"},
                     {"insurer":"Nusa Life","field":"death_sa","how":"beside","label":"uang pertanggungan","offset":1,"factor":1,"cut":".","plan":"Nusa Term"},
                     {"insurer":"Nusa Life","field":"underwriting_class","how":"word","label":"no tidak","offset":0,"factor":1,"cut":"","plan":"Nusa Term","value":"Non-Smoker"},
                     {"insurer":"Nusa Life","field":"currency","how":"fixed","label":"USD","offset":0,"factor":1,"cut":"","plan":"Nusa Term"},
                     {"insurer":"Nusa Life","field":"terminal_illness","how":"near","label":"penyakit terminal:","offset":0,"factor":1,"cut":"","plan":"Nusa Term"}]') <> 5
    then raise exception 'ops should save the 5 newer places'; end if;
  if (select value from insurer_label_rules where how = 'word') <> 'Non-Smoker' then raise exception 'a taught word keeps its meaning'; end if;
  raise notice 'ok: values in sentences, taught words, a plan''s currency and number styles are remembered';
end $$;
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Nusa Life","field":"gender","how":"word","label":"pria","offset":0,"factor":1,"plan":"Nusa Term","value":"Mr Lim"}]')$$, 'insurer_label_rules_value_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Nusa Life","field":"gender","how":"word","label":"pria","offset":0,"factor":1,"plan":"Nusa Term"}]')$$, 'insurer_label_rules_kept_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Nusa Life","field":"death_sa","how":"near","label":"cost of","offset":0,"factor":1,"plan":"Nusa Term","value":"Male"}]')$$, 'insurer_label_rules_kept_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Nusa Life","field":"currency","how":"fixed","label":"US dollars","offset":0,"factor":1,"plan":"Nusa Term"}]')$$, 'insurer_label_rules_kept_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Nusa Life","field":"currency","how":"fixed","label":"USD","offset":0,"factor":1,"plan":""}]')$$, 'insurer_label_rules_kept_check');
select pg_temp.expect_error($$select teach_insurer('[{"insurer":"Nusa Life","field":"death_sa","how":"near","label":"cost of 350,000","offset":0,"factor":1,"plan":"Nusa Term"}]')$$, 'insurer_label_rules_label_check');
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if forget_insurer_rules(array(select id from insurer_label_rules where insurer = 'Nusa Life')) <> 5 then raise exception 'bsd should delete the 5 newer places'; end if;
  raise notice 'ok: bsd deletes the newer places';
end $$;

-- 20. Knowledge Bank and the term product comparison on the request form
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if (select count(*) from kb_checked_products) <> 5 then raise exception 'introducer should see 5 checked products, saw %', (select count(*) from kb_checked_products); end if;
  if exists (select 1 from kb_checked_products where name = 'LionGate Term Plus') then raise exception 'draft product visible'; end if;
  if exists (select 1 from kb_products) or exists (select 1 from kb_documents) or exists (select 1 from kb_rates) then raise exception 'introducer reads the Knowledge Bank tables'; end if;
  if (select count(*) from kb_checked_documents) <> 10 or not exists (select 1 from kb_checked_rates) then raise exception 'introducer should see the checked documents and rates'; end if;
  raise notice 'ok: introducers see only checked Knowledge Bank products';
end $$;
select pg_temp.expect_error($$insert into kb_products (insurer, name) values ('X', 'Y')$$, 'permission denied');
select pg_temp.expect_error($$update kb_products set status = 'verified'$$, 'permission denied');
do $$
declare hl uuid := (select id from kb_checked_products where name = 'Harbour Term Secure');
        sa uuid := (select id from kb_checked_products where name = 'Straits LifeGuard Term');
        km uuid := (select id from kb_checked_products where name = 'Kallang FamilyTerm');
        base jsonb := '{"date_of_birth":"1990-05-17","gender":"Female","smoker":false,"coverage_term":"21 to 30 years","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","currency":"SGD","amount":"1000000","amount_basis":"sum_assured","ci_benefit":true}';
        rid uuid;
begin
  rid := create_request(base || jsonb_build_object('insurer', 'Wrong name', 'plan_name', 'Wrong plan', 'plan_kb_id', hl,
           'compare_term', true, 'compare_kb_1', sa, 'compare_kb_2', km, 'compare_product_1', 'Fake name'), '{"client_name":"[Sample] Client India"}');
  if not exists (select 1 from request_list where id = rid and insurer = 'Harbour Life (sample)' and plan_name = 'Harbour Term Secure'
                 and compare_term and compare_product_1 = 'Straits Assurance (sample) · Straits LifeGuard Term' and compare_kb_2 = km
                 and sum_assured_band = 'Sum assured SGD 1,000,000' and age_band is not null) then
    raise exception 'request did not store the Knowledge Bank names';
  end if;
  rid := create_request(base || '{"insurer":"Other insurer","plan_name":"A plan not in the Knowledge Bank","amount_basis":"premium","amount":"2400"}', '{"client_name":"[Sample] Client Juliet"}');
  if not exists (select 1 from request_list where id = rid and plan_kb_id is null and not compare_term and sum_assured_band = 'Premium SGD 2,400') then
    raise exception 'request with a plan outside the Knowledge Bank not stored';
  end if;
  raise notice 'ok: products on the request come from the Knowledge Bank';
end $$;
select pg_temp.expect_error($$select create_request(('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"x","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","currency":"SGD","amount":"1","insurer":"Other","plan_name":"P","compare_term":true,"compare_kb_1":"' || (select id from kb_checked_products where name = 'Harbour Term Secure') || '"}')::jsonb, '{"client_name":"x"}')$$, 'at least 2 products');
select pg_temp.expect_error($$select create_request('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"x","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","currency":"SGD","amount":"1","insurer":"Other","plan_name":"P","compare_term":true}', '{"client_name":"x"}')$$, '1st product to compare');
select pg_temp.expect_error($$select create_request(('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"x","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","currency":"SGD","amount":"1","plan_kb_id":"' || (select id from kb_checked_products where name = 'Harbour Term Secure') || '","compare_term":true,"compare_kb_1":"' || (select id from kb_checked_products where name = 'Harbour Term Secure') || '"}')::jsonb, '{"client_name":"x"}')$$, 'different products');
reset role;
create temp table lg as select id from kb_products where name = 'LionGate Term Plus';
grant select on lg to authenticated;
set role authenticated;
select pg_temp.expect_error($$select create_request(('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"x","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","currency":"SGD","amount":"1","plan_kb_id":"' || (select id from lg) || '"}')::jsonb, '{"client_name":"x"}')$$, 'no longer in the Knowledge Bank');
select pg_temp.expect_error($$select create_request('{"date_of_birth":"1990-05-17","gender":"Male","smoker":false,"coverage_term":"x","client_type":"Family","residency":"","nationality":"Singaporean","currency":"SGD","amount":"1","insurer":"Other","plan_name":"P"}', '{"client_name":"x"}')$$, 'residency');
reset role;
update kb_documents set valid_until = current_date - 1 where doc_type = 'Rate sheet' and product_id = (select id from kb_products where name = 'Kallang FamilyTerm');
set role authenticated;
do $$ begin
  if (select count(*) from kb_checked_products) <> 4 or exists (select 1 from kb_checked_rates r join kb_products p on p.id = r.product_id where p.name = 'Kallang FamilyTerm') then
    raise exception 'product with an out-of-date document still offered';
  end if;
  raise notice 'ok: a product drops out when one of its documents is out of date';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if (select count(*) from kb_products) <> 6 or (select count(*) from kb_checked_products) <> 4 then raise exception 'ops should read the whole Knowledge Bank'; end if;
  if not exists (select 1 from request_list where plan_name = 'Harbour Term Secure') then raise exception 'ops should see the new form fields'; end if;
  raise notice 'ok: ops read the Knowledge Bank and the new request fields';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
do $$ begin
  if exists (select 1 from kb_checked_products) or exists (select 1 from kb_products) then raise exception 'admin should not see products'; end if;
  raise notice 'ok: admin does not see the product comparison';
end $$;

-- 21. Knowledge Hub: documents and product records, in search without a check
reset role;
create temp table kbt (k text primary key, v uuid);
grant all on kbt to authenticated;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
insert into storage.objects (bucket_id, name) values ('kb-docs', 'f1/maple-ps.pdf');
do $$
declare d uuid; p uuid;
begin
  if not kb_member() or kb_checker() then raise exception 'ops should keep the Knowledge Bank'; end if;
  d := kb_add_document('{"insurer":"Maple Life","title":"Maple Term Product Summary","doc_type":"Product Summary","version":"v1","effective_from":"2026-01-01","valid_until":"2030-12-31","storage_path":"f1/maple-ps.pdf","file_name":"maple-ps.pdf"}');
  insert into kbt values ('doc1', d);
  if not exists (select 1 from kb_documents where id = d and status = 'checked') then raise exception 'an upload should be in use at once'; end if;
  p := kb_save_product(null, jsonb_build_object('insurer', 'Maple Life', 'name', 'Maple Term', 'category', 'Insurance', 'jurisdiction', 'Onshore',
        'currencies', '["SGD"]'::jsonb, 'entry_age_min', 18, 'entry_age_max', 60, 'residency', '["Singapore citizen","Singapore PR"]'::jsonb,
        'sa_min', 50000, 'sa_max', 2000000, 'has_ci', true,
        'facts', jsonb_build_object('_ps', jsonb_build_object('doc', d), 'death', jsonb_build_object('v', 'Yes', 'doc', d, 'page', 3), 'ad', jsonb_build_object('v', '', 'doc', d)),
        'rates', '[{"age":40,"gender":"Male","smoker":false,"rate":1.2},{"age":40,"gender":"Female","smoker":false,"rate":1.0,"ci_rate":0.9}]'::jsonb));
  insert into kbt values ('maple', p);
  if not exists (select 1 from kb_products where id = p and status = 'verified' and version = 1 and pending is null and not facts ? 'ad' and not auto_read) then raise exception 'a saved record should be live without empty facts'; end if;
  if (select count(*) from kb_rates where product_id = p) <> 2 or not exists (select 1 from kb_product_history where product_id = p and source = 'edit') then raise exception 'rates or history missing'; end if;
  if not exists (select 1 from kb_checked_products where id = p) then raise exception 'a saved record should be searchable with no check'; end if;
  perform kb_save_product(p, kb_record(p) || '{"sa_max": 3000000}');
  if (select sa_max from kb_products where id = p) <> 3000000 or (select version from kb_products where id = p) <> 2 then raise exception 'an edit should go live as version 2'; end if;
  raise notice 'ok: ops save a product record and it is searchable at once (no BSD check), edits are versions';
end $$;
select pg_temp.expect_error($$select kb_send_for_check((select v from kbt where k = 'maple'))$$, 'permission denied');
select pg_temp.expect_error($$select kb_save_product(null, '{"insurer":"Maple Life","name":"maple term","category":"Insurance","jurisdiction":"Onshore","currencies":["SGD"],"entry_age_min":18,"entry_age_max":60,"residency":["Singapore PR"]}')$$, 'already a product record');
select pg_temp.expect_error($$select kb_save_product(null, '{"insurer":"Maple Life","name":"Other","category":"Insurance","jurisdiction":"Onshore","currencies":["SGD"],"entry_age_min":60,"entry_age_max":18,"residency":["Singapore PR"]}')$$, 'entry ages');
select pg_temp.expect_error($$select kb_save_product(null, '{"insurer":"Maple Life","name":"Other","category":"Insurance","jurisdiction":"Onshore","currencies":["SGD"],"entry_age_min":18,"entry_age_max":60,"residency":["Singapore PR"],"facts":{"death":{"v":"Yes"}}}')$$, 'source document');
-- A bare upload: what the reader found becomes a searchable product, tagged auto-read
insert into storage.objects (bucket_id, name) values ('kb-docs', 'f3/oak-ps.pdf'), ('kb-docs', 'f3/oak-rates.csv'), ('kb-docs', 'f3/junk.pdf');
do $$
declare d uuid; r uuid; j uuid; p uuid; p2 uuid; pj uuid; na uuid; pn uuid; bd uuid; pb uuid;
begin
  d := kb_add_document('{"insurer":"Oak Life","title":"Oak Term PS","doc_type":"Product Summary","effective_from":"2026-01-01","storage_path":"f3/oak-ps.pdf"}');
  p := kb_auto_product(d, '{"insurer":"Oak Life","name":"Oak Term","record":{"currencies":["SGD","XYZ"],"entry_age_min":18,"entry_age_max":"60","sa_min":100000,"has_tpd":true},"facts":{"freelook":{"v":"14 days","page":2},"grace":{"v":"  "}},"found":["currencies","entry_age","sa_min","freelook"]}');
  if not exists (select 1 from kb_products where id = p and status = 'verified' and auto_read and missing = '{}' and currencies = '{SGD}' and entry_age_max = 60
                 and facts -> 'freelook' ->> 'doc' = d::text and (facts -> 'freelook' ->> 'page')::int = 2 and not facts ? 'grace' and facts -> '_ps' ->> 'doc' = d::text) then
    raise exception 'auto-read record wrong: %', (select row_to_json(x) from kb_products x where id = p);
  end if;
  if not exists (select 1 from kb_checked_products where id = p and auto_read) then raise exception 'a bare upload should be searchable at once, tagged auto-read'; end if;
  if (select product_id from kb_documents where id = d) <> p then raise exception 'the document should be linked to its product'; end if;
  -- The rate sheet for the same product name goes on the same record
  r := kb_add_document('{"insurer":"Oak Life","title":"Oak Term rates","doc_type":"Rate sheet","effective_from":"2026-01-01","storage_path":"f3/oak-rates.csv"}');
  p2 := kb_auto_product(r, '{"insurer":"oak life","name":"OAK TERM","rates":[{"age":30,"gender":"Male","smoker":false,"rate":0.8,"ci_rate":0.5}],"found":["_rates"]}');
  if p2 <> p or (select count(*) from kb_rates where product_id = p) <> 1 or not (select has_ci from kb_products where id = p)
     or (select facts -> '_rs' ->> 'doc' from kb_products where id = p) <> r::text then raise exception 'the rate sheet should update the same record'; end if;
  -- A file with nothing readable makes a record that is not searchable, and says why
  j := kb_add_document('{"insurer":"Oak Life","title":"Brochure saved as PS","doc_type":"Product Summary","effective_from":"2026-01-01","storage_path":"f3/junk.pdf"}');
  pj := kb_auto_product(j, '{"insurer":"Oak Life","name":"Mystery plan","found":[]}');
  if not exists (select 1 from kb_products where id = pj and missing @> '{currencies,entry_age}') or exists (select 1 from kb_checked_products where id = pj) then
    raise exception 'a record missing currency and entry age should not be searchable';
  end if;
  -- Currency read but no entry ages (real SG Product Summaries do not state them): searchable, ages_stated false
  -- (Kumar, 25 Nov 2026: "They should still be searchable").
  na := kb_add_document('{"insurer":"Elm Life","title":"Elm Term PS","doc_type":"Product Summary","effective_from":"2026-01-01","storage_path":"f3/elm.pdf"}');
  pn := kb_auto_product(na, '{"insurer":"Elm Life","name":"Elm Term","record":{"currencies":["SGD"]},"found":["currencies"]}');
  if not exists (select 1 from kb_checked_products where id = pn and ages_stated = false)
     or not exists (select 1 from kb_products where id = pn and missing = '{entry_age}') then
    raise exception 'a record with currency but no entry ages should be searchable, with ages_stated false';
  end if;
  if not (select ages_stated from kb_checked_products where id = p) then raise exception 'ages_stated should be true when the ages were read'; end if;
  -- No stated ages: 18 to 55 is assumed and saved (Kumar, 2 Dec 2026), and the age filter uses it
  if not exists (select 1 from kb_products where id = pn and entry_age_min = 18 and entry_age_max = 55) then
    raise exception 'unstated entry ages should be saved as the assumed 18 to 55, got %', (select entry_age_min || '-' || entry_age_max from kb_products where id = pn);
  end if;
  -- Saving without changing the ages keeps them marked as assumed; typing other ages clears it
  perform kb_save_product(pn, kb_record(pn) || '{"residency":["Singapore citizen"],"jurisdiction":"Onshore"}');
  if not exists (select 1 from kb_products where id = pn and missing = '{entry_age}' and entry_age_max = 55) then raise exception 'a save with 18 to 55 should keep the assumed mark'; end if;
  perform kb_save_product(pn, kb_record(pn) || '{"entry_age_min":17,"entry_age_max":60}');
  if not exists (select 1 from kb_products where id = pn and missing = '{}' and entry_age_min = 17 and entry_age_max = 60) then raise exception 'typed ages should clear the assumed mark'; end if;
  -- A later document with no ages never replaces ages that were stated
  perform kb_auto_product(na, '{"insurer":"Elm Life","name":"Elm Term","record":{"currencies":["SGD"]},"found":["currencies"]}');
  if not exists (select 1 from kb_products where id = pn and missing = '{}' and entry_age_min = 17 and entry_age_max = 60) then raise exception 'stated ages were replaced by the assumption'; end if;
  -- A reading that finds the ages replaces the assumption
  bd := kb_add_document('{"insurer":"Birch Life","title":"Birch Term PS","doc_type":"Product Summary","effective_from":"2026-01-01","storage_path":"f3/birch.pdf"}');
  pb := kb_auto_product(bd, '{"insurer":"Birch Life","name":"Birch Term","record":{"currencies":["SGD"]},"found":["currencies"]}');
  if not exists (select 1 from kb_products where id = pb and missing = '{entry_age}' and entry_age_min = 18 and entry_age_max = 55) then raise exception 'new record should assume 18 to 55'; end if;
  perform kb_auto_product(bd, '{"insurer":"Birch Life","name":"Birch Term","record":{"entry_age_min":1,"entry_age_max":70},"found":["entry_age"]}');
  if not exists (select 1 from kb_products where id = pb and missing = '{}' and entry_age_min = 1 and entry_age_max = 70) then raise exception 'read ages should replace the assumed ones'; end if;
  insert into kbt values ('oak', p), ('junk', pj), ('junkdoc', j);
  perform kb_mark_reviewed(p);
  if (select auto_read from kb_products where id = p) then raise exception 'reviewed tag not cleared'; end if;
  if (select count(*) from kb_product_history where product_id = p and source = 'read') <> 2 then raise exception 'each read should be a version'; end if;
  raise notice 'ok: a bare upload becomes a searchable auto-read product; incomplete reads are not searchable';
end $$;
select pg_temp.expect_error($$select kb_remove_document((select v from kbt where k = 'junkdoc'))$$, 'names this document');
do $$ begin
  perform kb_delete_product((select v from kbt where k = 'junk'));
  perform kb_remove_document((select v from kbt where k = 'junkdoc'));
  if exists (select 1 from kb_products where id = (select v from kbt where k = 'junk')) then raise exception 'product not deleted'; end if;
  raise notice 'ok: a record from a wrong file can be deleted, then the file removed';
end $$;
-- A new version of the Product Summary takes over at once
insert into storage.objects (bucket_id, name) values ('kb-docs', 'f2/maple-ps-v2.pdf');
do $$
declare d uuid := kb_add_document(jsonb_build_object('insurer', 'Maple Life', 'title', 'Maple Term Product Summary', 'doc_type', 'Product Summary', 'version', 'v2',
                   'effective_from', '2026-06-01', 'storage_path', 'f2/maple-ps-v2.pdf', 'replaces', (select v from kbt where k = 'doc1')));
        p uuid := (select v from kbt where k = 'maple'); d1 uuid := (select v from kbt where k = 'doc1');
begin
  insert into kbt values ('doc2', d);
  if (select replaced_by from kb_documents where id = d1) <> d then raise exception 'old version not replaced'; end if;
  if (select facts -> 'death' ->> 'doc' from kb_products where id = p) <> d::text or not (select auto_read from kb_products where id = p) then
    raise exception 'the record should name the new version and be flagged for review';
  end if;
  if kb_auto_product(d, '{"record":{"entry_age_min":18,"entry_age_max":65},"found":["entry_age"]}') <> p then raise exception 'a new version should update its record'; end if;
  if (select entry_age_max from kb_products where id = p) <> 65 then raise exception 'new version values not applied'; end if;
  if not exists (select 1 from kb_checked_products where id = p) then raise exception 'the product should stay searchable'; end if;
  raise notice 'ok: a new document version takes over at once and is read into its record';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$
declare p uuid := (select v from kbt where k = 'maple');
begin
  perform kb_withdraw_product(p, 'Insurer stopped selling it');
  if exists (select 1 from kb_checked_products where id = p) then raise exception 'withdrawn product still offered'; end if;
  perform kb_save_product(p, kb_record(p));
  if exists (select 1 from kb_checked_products where id = p) then raise exception 'saving should not put a withdrawn product back'; end if;
  perform kb_restore_product(p);
  if not exists (select 1 from kb_checked_products where id = p) then raise exception 'restored product not offered'; end if;
  raise notice 'ok: withdraw and put back';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($$select kb_remove_document((select v from kbt where k = 'doc2'))$$, 'names this document');
-- Introducers with the module read current documents only
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select admin_set_user_module('00000000-0000-0000-0000-000000000001', 'knowledge_hub', true);
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if exists (select 1 from kb_products) or exists (select 1 from kb_product_history) then raise exception 'introducer reads product records'; end if;
  if not exists (select 1 from kb_documents where id = (select v from kbt where k = 'doc2'))
     or exists (select 1 from kb_documents where id = (select v from kbt where k = 'doc1')) then raise exception 'introducer should see only current documents'; end if;
  if not exists (select 1 from storage.objects where name = 'f2/maple-ps-v2.pdf') or exists (select 1 from storage.objects where name = 'f1/maple-ps.pdf') then
    raise exception 'introducer file access wrong';
  end if;
  raise notice 'ok: introducers with the Knowledge Hub read current documents';
end $$;
select pg_temp.expect_error($$select kb_add_document('{}')$$, 'Only ops and BSD');
select pg_temp.expect_error($$select kb_auto_product((select v from kbt where k = 'doc2'), '{}')$$, 'Only ops and BSD');
select pg_temp.expect_error($$insert into storage.objects (bucket_id, name) values ('kb-docs', 'x/y.pdf')$$, 'row-level security');
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select admin_set_user_module('00000000-0000-0000-0000-000000000001', 'knowledge_hub', null);
do $$ begin
  if exists (select 1 from kb_documents) then raise exception 'admin reads the Knowledge Bank'; end if;
  if (select count(*) from audit_log where action like 'kb.%') < 10 then raise exception 'Knowledge Bank changes not audited'; end if;
  raise notice 'ok: Knowledge Bank changes are in the audit log';
end $$;

-- 22. Product Comparison Matrix: "Add to PI request" by PI number
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
create temp table pmt (k text primary key, v text);
grant all on pmt to public;
do $$
declare base jsonb := '{"date_of_birth":"1988-02-01","gender":"Male","smoker":false,"coverage_term":"21 to 30 years","client_type":"Family","residency":"Singapore citizen","nationality":"Singaporean","currency":"SGD","amount":"500000","amount_basis":"sum_assured","ci_benefit":false,"insurer":"AIA","plan_name":"Some plan"}';
        rid uuid;
begin
  rid := create_request(base, '{"client_name":"[Sample] Client Matrix"}');
  insert into pmt values ('ref', (select ref from pi_requests where id = rid)), ('id', rid::text),
    ('sa', (select id from kb_checked_products order by name limit 1 offset 0)::text),
    ('km', (select id from kb_checked_products order by name limit 1 offset 1)::text),
    ('hl', (select id from kb_checked_products order by name limit 1 offset 2)::text);
  if (select count(*) from pmt where v is null) > 0 then raise exception 'need 3 checked products'; end if;
  if not exists (select 1 from requests_for_products() where id = rid) then raise exception 'own submitted request not offered'; end if;
  perform add_products_to_request(lower((select v from pmt where k = 'ref')), array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[]);
  if not exists (select 1 from request_list r where id = rid and plan_kb_id = (select v from pmt where k = 'sa')::uuid
                 and plan_name = (select name from kb_checked_products where id = r.plan_kb_id)
                 and compare_term and compare_kb_1 = (select v from pmt where k = 'km')::uuid and compare_product_1 like '% · %' and compare_kb_2 is null) then
    raise exception 'products not added to the request';
  end if;
  if not exists (select 1 from request_events where request_id = rid and kind = 'products_added') then raise exception 'no history entry'; end if;
  raise notice 'ok: an introducer adds compared products to their own request by PI number';
end $$;
select pg_temp.expect_error($$select add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'sa')]::uuid[])$$, 'Choose 2 or 3');
select pg_temp.expect_error($$select add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'sa')]::uuid[])$$, 'different');
select pg_temp.expect_error($$select add_products_to_request('PI-99999', array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[])$$, 'No PI request');
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[])$$, 'No PI request');
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($$select add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[])$$, 'not yours to work on');
reset role; update pi_requests set status = 'assigned', assignee_id = '00000000-0000-0000-0000-000000000003' where id = (select v from pmt where k = 'id')::uuid; set role authenticated;
do $$ begin
  perform add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'hl'), (select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[]);
  if not exists (select 1 from pi_requests where id = (select v from pmt where k = 'id')::uuid and plan_kb_id = (select v from pmt where k = 'hl')::uuid and compare_kb_2 = (select v from pmt where k = 'km')::uuid) then
    raise exception 'assigned ops could not add 3 products';
  end if;
  raise notice 'ok: ops add products to a request assigned to them';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[])$$, 'cannot change');
reset role; update pi_requests set status = 'completed' where id = (select v from pmt where k = 'id')::uuid; set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select pg_temp.expect_error($$select add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[])$$, 'cannot change');
reset role; update pi_requests set status = 'in_progress' where id = (select v from pmt where k = 'id')::uuid; set role authenticated;
do $$ begin
  perform add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'km'), (select v from pmt where k = 'sa')]::uuid[]);
  raise notice 'ok: BSD add products to any open request, not to finished ones';
end $$;
-- Switched off: no adding; with only the matrix (PI Requests off) the products can still be compared
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select admin_set_user_module('00000000-0000-0000-0000-000000000005', 'product_matrix', false);
select admin_set_user_module('00000000-0000-0000-0000-000000000002', 'pi_requests', false);
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select pg_temp.expect_error($$select add_products_to_request((select v from pmt where k = 'ref'), array[(select v from pmt where k = 'sa'), (select v from pmt where k = 'km')]::uuid[])$$, 'do not have');
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
do $$ begin
  if (select count(*) from kb_checked_products) = 0 then raise exception 'matrix-only introducer cannot compare'; end if;
  if exists (select 1 from requests_for_products()) then raise exception 'matrix-only introducer offered requests'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select admin_set_user_module('00000000-0000-0000-0000-000000000005', 'product_matrix', null);
select admin_set_user_module('00000000-0000-0000-0000-000000000002', 'pi_requests', null);
do $$ begin
  if (select count(*) from audit_log where action = 'request.products_added') <> 3 then raise exception 'adding products not audited'; end if;
  raise notice 'ok: Product Comparison Matrix access and audit';
end $$;

-- More document types: Training material / Product Financing / Circulars need no insurer; "Others" needs a typed name
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($$select kb_add_document('{"title":"Note","doc_type":"Others","effective_from":"2026-01-01","storage_path":"f9/a.pdf"}')$$, 'Type a name for the document type');
select pg_temp.expect_error($$select kb_add_document('{"title":"Note","doc_type":"Others","doc_type_name":"   ","effective_from":"2026-01-01","storage_path":"f9/a.pdf"}')$$, 'Type a name for the document type');
select pg_temp.expect_error($$select kb_add_document('{"title":"Note","doc_type":"Brochure","effective_from":"2026-01-01","storage_path":"f9/a.pdf"}')$$, 'Fill in the insurer');
select pg_temp.expect_error($$select kb_add_document('{"title":"Note","doc_type":"Other","effective_from":"2026-01-01","storage_path":"f9/a.pdf"}')$$, 'Choose the document type');
do $$
declare t uuid; o uuid;
begin
  t := kb_add_document('{"title":"Term basics","doc_type":"Training material","effective_from":"2026-01-01","storage_path":"f9/t.pdf"}');
  perform kb_add_document('{"title":"Premium financing 101","doc_type":"Product Financing","insurer":"  ","effective_from":"2026-01-01","storage_path":"f9/f.pdf"}');
  perform kb_add_document('{"title":"LIA circular 12/2026","doc_type":"Circulars","effective_from":"2026-01-01","storage_path":"f9/c.pdf"}');
  o := kb_add_document('{"title":"Underwriting tips","doc_type":"Others","doc_type_name":"  Underwriting guide ","insurer":"Maple Life","effective_from":"2026-01-01","storage_path":"f9/o.pdf"}');
  if not exists (select 1 from kb_documents where id = t and insurer = '' and doc_type_name is null) then raise exception 'training material without insurer not stored'; end if;
  if (select doc_type_name from kb_documents where id = o) <> 'Underwriting guide' then raise exception 'Others name not kept'; end if;
  -- a name is only kept for Others
  perform kb_update_document(o, '{"title":"Underwriting tips","doc_type":"Guide","doc_type_name":"x","insurer":"Maple Life","effective_from":"2026-01-01"}');
  if (select doc_type_name from kb_documents where id = o) is not null then raise exception 'name kept for a fixed type'; end if;
  perform kb_update_document(o, '{"title":"Underwriting tips","doc_type":"Others","doc_type_name":"Checklist","effective_from":"2026-01-01"}');
  if not exists (select 1 from kb_documents where id = o and doc_type_name = 'Checklist' and insurer = '' and status = 'checked') then raise exception 'changing to Others did not apply'; end if;
  raise notice 'ok: Knowledge Bank document types incl. Others with a typed name';
end $$;
select pg_temp.expect_error($$select kb_add_document('{"title":"Note","doc_type":"Others","doc_type_name":"a very long name that goes on and on past the sixty character limit","effective_from":"2026-01-01","storage_path":"f9/a.pdf"}')$$, '60 characters');

-- Product categories (plan types), insurance / investment, and every plan type searchable (1v)
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$
declare d uuid; p uuid; b uuid; tr uuid; x uuid; old uuid; pf uuid;
begin
  if exists (select 1 from kb_products where product_type not in (select k ->> 'key' from jsonb_array_elements(kb_plan_types()) k)) then raise exception 'old plan type left'; end if;
  if exists (select 1 from kb_products where category <> kb_plan_group(product_type)) then raise exception 'category does not follow the plan type'; end if;
  if jsonb_array_length(kb_plan_types()) <> 13 then raise exception 'not 13 plan types'; end if;
  -- an upload read as universal life becomes a searchable Investment product
  d := kb_add_document('{"insurer":"Cedar Life","title":"Cedar IUL PS","doc_type":"Product Summary","effective_from":"2026-01-01","storage_path":"f10/iul.pdf"}');
  p := kb_auto_product(d, '{"insurer":"Cedar Life","name":"Cedar Indexed UL","product_type":"Universal life","record":{"currencies":["USD"]},"facts":{"minRate":{"v":"The minimum guaranteed crediting rate is 2.00% per annum.","page":3}},"found":["currencies","minRate"]}');
  if not exists (select 1 from kb_checked_products where id = p and product_type = 'Universal life' and category = 'Investment') then raise exception 'universal life upload not searchable as investment'; end if;
  if (select facts -> 'minRate' ->> 'v' from kb_products where id = p) is null then raise exception 'universal life fact not kept'; end if;
  -- no plan type sent (older screens): Term life, Insurance, as before
  x := kb_add_document('{"insurer":"Cedar Life","title":"Cedar Term PS","doc_type":"Product Summary","effective_from":"2026-01-01","storage_path":"f10/t.pdf"}');
  tr := kb_auto_product(x, '{"insurer":"Cedar Life","name":"Cedar Term","record":{"currencies":["SGD"]},"found":["currencies"]}');
  if not exists (select 1 from kb_products where id = tr and product_type = 'Term life' and category = 'Insurance') then raise exception 'default plan type not Term life'; end if;
  -- a person changes the plan type: the group follows; a made-up type is refused; "Term" is read as Term life
  perform kb_save_product(tr, kb_record(tr) || '{"product_type":"Endowment","category":"Insurance","residency":["Singapore citizen"]}');
  if not exists (select 1 from kb_products where id = tr and product_type = 'Endowment' and category = 'Investment') then raise exception 'saved plan type or group wrong'; end if;
  perform kb_save_product(tr, kb_record(tr) || '{"product_type":"Term","residency":["Singapore citizen"]}');
  if (select product_type from kb_products where id = tr) <> 'Term life' then raise exception 'Term not read as Term life'; end if;
  -- the reader's plan type replaces the record's only when one is sent
  perform kb_auto_product(d, '{"insurer":"Cedar Life","name":"Cedar Indexed UL","record":{},"found":[]}');
  if (select product_type from kb_products where id = p) <> 'Universal life' then raise exception 'plan type lost on a re-read'; end if;
  -- only Product Summary, Rate sheet, Brochure and Product Financing documents belong to a product
  b := kb_add_document(jsonb_build_object('insurer', 'Cedar Life', 'title', 'Cedar UL brochure', 'doc_type', 'Brochure', 'product_id', p, 'effective_from', '2026-01-01', 'storage_path', 'f10/b.pdf'));
  pf := kb_add_document(jsonb_build_object('title', 'UL financing', 'doc_type', 'Product Financing', 'product_id', p, 'effective_from', '2026-01-01', 'storage_path', 'f10/f.pdf'));
  old := kb_add_document(jsonb_build_object('insurer', 'Cedar Life', 'title', 'Cedar training', 'doc_type', 'Training material', 'product_id', p, 'effective_from', '2026-01-01', 'storage_path', 'f10/x.pdf'));
  if (select product_id from kb_documents where id = b) is distinct from p or (select product_id from kb_documents where id = pf) is distinct from p then raise exception 'brochure / financing lost its product'; end if;
  if (select product_id from kb_documents where id = old) is not null then raise exception 'training material kept a product'; end if;
  perform kb_update_document(b, jsonb_build_object('insurer', 'Cedar Life', 'title', 'Cedar UL brochure', 'doc_type', 'Regulatory', 'product_id', p, 'effective_from', '2026-01-01'));
  if (select product_id from kb_documents where id = b) is not null then raise exception 'regulatory document kept a product'; end if;
  raise notice 'ok: plan types, insurance / investment, every plan type searchable, product only for 4 document types';
end $$;
select pg_temp.expect_error($$select kb_save_product(null, '{"insurer":"Cedar Life","name":"Bad","product_type":"Lottery","jurisdiction":"Onshore","currencies":["SGD"],"residency":["Singapore citizen"],"entry_age_min":1,"entry_age_max":60}')$$, 'Choose the product category');
reset role;
select pg_temp.expect_error($$update kb_products set product_type = 'Term' where name = 'Cedar Term'$$, 'violates check constraint');
set role authenticated;

-- One Product field: a document can be for a whole category without a product record (1w)
do $$
declare p uuid := (select id from kb_products where name = 'Cedar Term'); f uuid; v uuid; c uuid; t uuid;
begin
  f := kb_add_document('{"title":"CIMB financing rates","insurer":"CIMB","doc_type":"Product Financing","plan_type":"Universal life","effective_from":"2026-01-01","storage_path":"f11/f.pdf"}');
  if (select plan_type from kb_documents where id = f) is distinct from 'Universal life' then raise exception 'category not saved'; end if;
  v := kb_add_document(jsonb_build_object('title', 'CIMB financing rates', 'insurer', 'CIMB', 'doc_type', 'Product Financing', 'effective_from', '2026-02-01', 'storage_path', 'f11/f2.pdf', 'replaces', f));
  if (select plan_type from kb_documents where id = v) is distinct from 'Universal life' then raise exception 'new version lost the category'; end if;
  c := kb_add_document(jsonb_build_object('title', 'Cedar brochure', 'insurer', 'Cedar Life', 'doc_type', 'Brochure', 'product_id', p, 'plan_type', 'Universal life', 'effective_from', '2026-01-01', 'storage_path', 'f11/b.pdf'));
  if (select plan_type from kb_documents where id = c) is not null then raise exception 'a document of one product kept a category'; end if;
  t := kb_add_document('{"title":"UL training","doc_type":"Training material","plan_type":"Universal life","effective_from":"2026-01-01","storage_path":"f11/t.pdf"}');
  if (select plan_type from kb_documents where id = t) is not null then raise exception 'training material kept a category'; end if;
  perform kb_update_document(v, '{"title":"CIMB financing rates","insurer":"CIMB","doc_type":"Product Financing","plan_type":"Term","effective_from":"2026-02-01"}');
  if (select plan_type from kb_documents where id = v) is distinct from 'Term life' then raise exception 'category not changed on edit'; end if;
  perform kb_update_document(v, '{"title":"CIMB financing rates","insurer":"CIMB","doc_type":"Product Financing","plan_type":"Lottery","effective_from":"2026-02-01"}');
  -- an unknown category is not kept: a Product Financing document then goes under Premium financing (1x)
  if (select plan_type from kb_documents where id = v) is distinct from 'Premium financing' then raise exception 'an unknown category was kept'; end if;
  raise notice 'ok: documents for a whole product category';
end $$;

-- Premium financing records: read from a Product Financing document, saved, versions, kept out of search (1x)
do $$
declare d uuid; d2 uuid; p uuid; ul uuid := (select id from kb_products where name = 'Cedar Indexed UL'); r jsonb; nv int;
begin
  if kb_plan_group('Premium financing') <> 'Insurance' or kb_plan_key('Premium financing') is null then raise exception 'financing category wrong'; end if;
  d := kb_add_document('{"title":"CIMB Premium Financing Factsheet","doc_type":"Product Financing","effective_from":"2026-11-01","storage_path":"f12/c.pdf"}');
  if (select plan_type from kb_documents where id = d) <> 'Premium financing' then raise exception 'financing document not filed under Premium financing'; end if;
  p := kb_auto_product(d, '{"insurer":"CIMB Bank","name":"CIMB Premium Financing","product_type":"Term life","source":"_ps",
        "record":{"currencies":["SGD","USD","CHF"],"entry_age_min":18,"entry_age_max":60},
        "facts":{"finTenor":{"v":"1 or 3 months with revolving options","page":1},"finQuantum":{"v":"Up to 90% on Day 1 Cash Value","page":1}},
        "fin_rates":[{"currency":"SGD","tenor_months":1,"rate":1.44,"as_of":"2026-05-29","kind":"cof"},{"currency":"usd","tenor_months":3,"rate":"4.00","as_of":"2026-05-29"}],
        "found":["currencies","finTenor","finQuantum"]}');
  select * into r from (select to_jsonb(x) from kb_products x where id = p) t;
  if r ->> 'product_type' <> 'Premium financing' or r ->> 'category' <> 'Insurance' then raise exception 'financing record type wrong: %', r ->> 'product_type'; end if;
  if r -> 'currencies' <> '["SGD","USD","CHF"]' then raise exception 'loan currencies wrong: %', r -> 'currencies'; end if;
  if (r ->> 'entry_age_min')::int <> 0 or (r ->> 'entry_age_max')::int <> 100 or cardinality(array(select jsonb_array_elements_text(r -> 'missing'))) <> 0 then raise exception 'financing ages or missing wrong: %', r -> 'missing'; end if;
  if jsonb_array_length(r -> 'fin_rates') <> 2 or r -> 'fin_rates' -> 1 ->> 'currency' <> 'USD' or (r -> 'fin_rates' -> 1 ->> 'rate')::numeric <> 4 or r -> 'fin_rates' -> 1 ->> 'kind' <> 'cof' then raise exception 'financing rates wrong: %', r -> 'fin_rates'; end if;
  if r -> 'facts' -> '_ps' ->> 'doc' <> d::text or r -> 'facts' -> 'finTenor' ->> 'v' <> '1 or 3 months with revolving options' then raise exception 'financing facts wrong'; end if;
  if (select product_id from kb_documents where id = d) <> p then raise exception 'financing document not linked'; end if;
  -- kept out of Compare products, though nothing is missing
  if not kb_product_usable(p) then raise exception 'financing record not live'; end if;
  if exists (select 1 from kb_checked_products where id = p) then raise exception 'financing record offered in Compare products'; end if;
  -- a monthly cost-of-funds sheet goes on the same record as its rate sheet (_cof), and replaces the rates
  d2 := kb_add_document('{"title":"CIMB COF November","doc_type":"Product Financing","insurer":"CIMB Bank","effective_from":"2026-11-01","valid_until":"2026-11-30","storage_path":"f12/m.pdf"}');
  perform kb_auto_product(d2, jsonb_build_object('product_id', p, 'insurer', 'CIMB Bank', 'name', 'CIMB Premium Financing', 'source', '_cof', 'record', '{}'::jsonb,
        'fin_rates', '[{"currency":"SGD","tenor_months":1,"rate":1.77,"as_of":"2026-11-01"},{"currency":"SGD","tenor_months":0,"rate":3.75,"as_of":"2026-11-01","kind":"drawdown"}]'::jsonb, 'found', '[]'::jsonb));
  select to_jsonb(x) into r from kb_products x where id = p;
  if r -> 'facts' -> '_cof' ->> 'doc' <> d2::text or r -> 'facts' -> '_ps' ->> 'doc' <> d::text then raise exception 'cof sheet not named: %', r -> 'facts'; end if;
  if jsonb_array_length(r -> 'fin_rates') <> 2 or r -> 'fin_rates' -> 1 ->> 'kind' <> 'drawdown' then raise exception 'cof sheet rates not taken: %', r -> 'fin_rates'; end if;
  -- saved by hand: no entry ages or "who can apply" needed; rates and facts kept; the history has the rates
  nv := (select version from kb_products where id = p);
  perform kb_save_product(p, kb_record(p) || '{"residency":[],"entry_age_min":"","entry_age_max":""}'::jsonb);
  if (select version from kb_products where id = p) <> nv + 1 then raise exception 'financing save made no new version'; end if;
  if (select jsonb_array_length(fin_rates) from kb_products where id = p) <> 2 then raise exception 'save lost the financing rates'; end if;
  if (select jsonb_array_length(record -> 'fin_rates') from kb_product_history where product_id = p order by version desc limit 1) <> 2 then raise exception 'history lacks the rates'; end if;
  perform kb_save_product(p, kb_record(p) || '{"fin_rates":[{"currency":"SGD","tenor_months":3,"rate":1.8}]}'::jsonb);
  if (select fin_rates -> 0 ->> 'tenor_months' from kb_products where id = p) <> '3' then raise exception 'rates not changed on save'; end if;
  -- a financing document never turns a policy's record into a loan
  begin
    perform kb_auto_product(d2, jsonb_build_object('product_id', ul, 'record', '{}'::jsonb, 'found', '[]'::jsonb));
    raise exception 'financing read into a UL record';
  exception when others then
    if sqlerrm not like 'A Product Financing document can only be read into a Premium financing%' then raise; end if;
  end;
  if (select product_type from kb_products where id = ul) <> 'Universal life' then raise exception 'UL record changed'; end if;
  raise notice 'ok: premium financing records';
end $$;
select pg_temp.expect_error($$select kb_save_product(null, '{"insurer":"CIMB Bank","name":"Bad loan","product_type":"Premium financing","jurisdiction":"Onshore","currencies":["SGD"],"fin_rates":[{"currency":"SGD","tenor_months":1,"rate":"x"}]}')$$, 'Check the financing rates');
select pg_temp.expect_error($$select kb_save_product(null, '{"insurer":"CIMB Bank","name":"Bad loan","product_type":"Premium financing","jurisdiction":"Onshore","currencies":[]}')$$, 'Choose at least one loan currency');

-- The request list works out the user's roles once per query (20261202000001_fast_request_list.sql); it must list
-- exactly what can_view_request allows, for every user, including a switched-off one and nobody signed in.
reset role;
do $$ declare u record; extra int; missing int; begin
  for u in select id from profiles union all select null::uuid loop
    perform pg_temp.as_user(u.id);
    select count(*) into extra from (select id from request_list except select id from pi_requests where can_view_request(id)) x;
    select count(*) into missing from (select id from pi_requests where can_view_request(id) except select id from request_list) x;
    if extra + missing > 0 then raise exception 'request_list differs from can_view_request for %: % extra, % missing', u.id, extra, missing; end if;
  end loop;
  update profiles set active = false where id = '00000000-0000-0000-0000-000000000003';
  perform pg_temp.as_user('00000000-0000-0000-0000-000000000003');
  if exists (select 1 from request_list) then raise exception 'a switched-off user still lists requests'; end if;
  update profiles set active = true where id = '00000000-0000-0000-0000-000000000003';
  raise notice 'ok: request list matches the access rule for every user';
end $$;

-- The Knowledge Bank reader learns places too (20261204000001_shared_reader_lessons.sql), in the same store as the PI
-- reader's: ops and BSD with the Knowledge Hub save Knowledge Bank places only; introducers can't; bsd deletes.
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if kb_teach('[{"insurer":"Pelican Life","field":"kb_age","how":"beside","label":"admission age","offset":0,"plan":"Pelican Term Assure"},
                {"insurer":"Pelican Life","field":"policy_name","how":"beside","label":"plan","offset":1,"plan":"Pelican Term Assure"}]') <> 2
    then raise exception 'ops should save 2 Knowledge Bank places'; end if;
  if kb_teach('[{"insurer":"pelican life","field":"kb_age","how":"beside","label":"admission age","offset":0,"plan":"pelican term assure"}]') <> 0
    then raise exception 'the same Knowledge Bank place should not be saved twice'; end if;
  if (select count(*) from insurer_label_rules where field like 'kb\_%') <> 1 then raise exception 'ops should read Knowledge Bank places'; end if;
  raise notice 'ok: ops teach the Knowledge Bank reader (shared store)';
end $$;
select pg_temp.expect_error($$select kb_teach('[{"insurer":"Pelican Life","field":"death_sa","how":"beside","label":"cover","offset":1}]')$$, 'Only Knowledge Bank places');
select pg_temp.expect_error($$select kb_teach('[{"insurer":"Pelican Life","field":"kb_coverTo","how":"row","label":"cover","offset":0}]')$$, 'Only Knowledge Bank places');
select pg_temp.expect_error($$select kb_teach('[{"insurer":"Pelican Life","field":"kb_sa","how":"beside","label":"cover 250000","offset":0}]')$$, 'insurer_label_rules_label_check');
-- A product's plan type and the facts its summary does not have are remembered per plan (20261210000001), never
-- without a plan.
do $$ begin
  if kb_teach('[{"insurer":"Pelican Life","field":"kb_planType","how":"fixed","label":"Term life","offset":0,"plan":"Pelican Term Assure"},
                {"insurer":"Pelican Life","field":"kb_freelook","how":"absent","label":"absent","offset":0,"plan":"Pelican Term Assure"}]') <> 2
    then raise exception 'ops should save a plan type and a missing fact'; end if;
  raise notice 'ok: plan type and missing facts remembered per plan';
end $$;
select pg_temp.expect_error($$select kb_teach('[{"insurer":"Pelican Life","field":"kb_planType","how":"fixed","label":"Term life","offset":0,"plan":""}]')$$, 'insurer_label_rules_kept_check');
select pg_temp.expect_error($$select kb_teach('[{"insurer":"Pelican Life","field":"kb_freelook","how":"fixed","label":"Term life","offset":0,"plan":"X"}]')$$, 'insurer_label_rules_kept_check');
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select kb_teach('[{"insurer":"Pelican Life","field":"kb_age","how":"beside","label":"age","offset":0}]')$$, 'Only ops and BSD with the Knowledge Hub');
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
do $$ begin
  if (select count(*) from audit_log where action = 'insurer.taught' and details ->> 'from' = 'Knowledge Bank') <> 2 then raise exception 'Knowledge Bank teaching not audited'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if forget_insurer_rules(array(select id from insurer_label_rules where insurer = 'Pelican Life')) <> 4 then raise exception 'bsd should delete the 4 Knowledge Bank places'; end if;
  raise notice 'ok: bsd deletes Knowledge Bank places';
end $$;

-- Case preparation requests and the PI form without client type (20261205000001_case_preparation.sql).
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ declare rid uuid; d date := earliest_case_date(); sat date; r record; begin
  -- a PI request no longer needs a client type
  rid := create_request('{"date_of_birth":"1985-02-03","gender":"Female","smoker":false,"coverage_term":"6 to 10 years","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"200000"}', '{"client_name":"[Sample] Client Case"}');
  if (select client_type from pi_requests where id = rid) is not null or (select request_type from request_list where id = rid) <> 'pi' then raise exception 'PI request without client type not stored as a PI request'; end if;
  -- the earliest preferred date is 5 working days away and a working day
  if not is_working_day(d) then raise exception 'earliest date is not a working day'; end if;
  if earliest_case_date('2026-12-02') <> '2026-12-09' then raise exception 'Wed 2 Dec 2026 + 5 working days should be 9 Dec, got %', earliest_case_date('2026-12-02'); end if;
  if earliest_case_date('2026-12-22') <> '2026-12-30' then raise exception 'Christmas should not count, got %', earliest_case_date('2026-12-22'); end if;
  rid := create_request(jsonb_build_object('request_type', 'case_prep', 'date_of_birth', '1985-02-03', 'gender', 'Female',
    'residency', 'Singapore citizen', 'nationality', 'Singaporean', 'insurer', 'Other insurer', 'plan_name', 'Some term plan',
    'currency', 'SGD', 'amount', '200000', 'remarks', 'Joint appointment', 'preferred_date', d,
    'smoker', true, 'coverage_term', '10 years', 'compare_term', true), '{"client_name":"[Sample] Client Case"}');
  select * into r from request_list where id = rid;
  if r.request_type <> 'case_prep' or r.preferred_date <> d or r.appointment_status <> 'tentative' or r.documents_status <> 'awaiting'
     or r.smoker is not null or r.coverage_term is not null or r.compare_term then raise exception 'case preparation not stored right: %', row_to_json(r); end if;
  sat := d + (6 - extract(isodow from d)::int + 7) % 7; if sat = d then sat := d + 7; end if;
  perform pg_temp.expect_error(format($q$select create_request(%L, '{"client_name":"x"}')$q$, jsonb_build_object('request_type', 'case_prep', 'date_of_birth', '1985-02-03', 'gender', 'Female', 'residency', 'Singapore citizen', 'nationality', 'Singaporean', 'insurer', 'X', 'plan_name', 'Y', 'currency', 'SGD', 'amount', '1', 'preferred_date', d - 1)), 'on or after');
  perform pg_temp.expect_error(format($q$select create_request(%L, '{"client_name":"x"}')$q$, jsonb_build_object('request_type', 'case_prep', 'date_of_birth', '1985-02-03', 'gender', 'Female', 'residency', 'Singapore citizen', 'nationality', 'Singaporean', 'insurer', 'X', 'plan_name', 'Y', 'currency', 'SGD', 'amount', '1', 'preferred_date', sat)), 'working day');
  perform pg_temp.expect_error($q$select create_request('{"request_type":"case_prep","date_of_birth":"1985-02-03","gender":"Female","residency":"Singapore citizen","nationality":"Singaporean","insurer":"X","plan_name":"Y","currency":"SGD","amount":"1"}', '{"client_name":"x"}')$q$, 'preferred');
  perform pg_temp.expect_error($q$select create_request('{"request_type":"appointment","date_of_birth":"1985-02-03"}', '{"client_name":"x"}')$q$, 'Unknown request type');
  perform pg_temp.expect_error(format('select set_case_progress(%L, %L)', rid, 'confirmed'), 'assigned ops user or bsd');
  -- an edit can keep the saved date; a new date must be 5 working days away again
  perform update_request(rid, jsonb_build_object('date_of_birth', '1985-02-03', 'gender', 'Female', 'residency', 'Singapore PR',
    'nationality', 'Singaporean', 'insurer', 'Other insurer', 'plan_name', 'Some term plan', 'currency', 'SGD', 'amount', '250000', 'preferred_date', d + 7), null);
  if (select preferred_date from pi_requests where id = rid) <> d + 7 or (select residency from pi_requests where id = rid) <> 'Singapore PR'
     then raise exception 'case preparation edit not saved'; end if;
  perform set_config('test.case_id', rid::text, false);
  raise notice 'ok: introducer submits a case preparation request (5 working days, no client type)';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ declare rid uuid := current_setting('test.case_id')::uuid; begin
  perform pg_temp.expect_error(format('select set_case_progress(%L, %L)', rid, 'confirmed'), 'assigned ops user or bsd');
  perform claim_request(rid);
  perform set_case_progress(rid, 'confirmed', null);
  perform set_case_progress(rid, null, 'received');
  if (select appointment_status || '/' || documents_status from request_list where id = rid) <> 'confirmed/received' then raise exception 'case progress not saved'; end if;
  perform pg_temp.expect_error(format('select set_case_progress(%L, %L)', rid, 'maybe'), 'Unknown appointment status');
  perform change_status(rid, 'in_progress');
  perform change_status(rid, 'completed');   -- no PI or PI pack needed
  if (select status from request_list where id = rid) <> 'completed' then raise exception 'case preparation not completed'; end if;
  perform pg_temp.expect_error(format('select set_case_progress(%L, %L)', '20000000-0000-0000-0000-000000000001', 'confirmed'), '*');
  raise notice 'ok: ops confirm the appointment, mark documents received and complete without PIs';
end $$;
reset role;
do $$ declare rid uuid := current_setting('test.case_id')::uuid; begin
  if (select due_at from pi_requests where id = rid) <> case_due_at((select preferred_date from pi_requests where id = rid))
     or extract(hour from (select due_at from pi_requests where id = rid) at time zone 'Asia/Singapore') <> 9 then raise exception 'case preparation should be due at 9 AM on the preferred date'; end if;
  if (select count(*) from notifications where request_id = rid and kind in ('appointment_confirmed', 'case_completed')) <> 2 then raise exception 'introducer not told about the appointment and completion'; end if;
  if exists (select 1 from notifications where request_id = rid and kind = 'completed') then raise exception 'case preparation should not say PIs are ready'; end if;
  raise notice 'ok: introducer told about the confirmed appointment and the completed case';
end $$;

-- Drafts (20261206000001_request_drafts.sql): only the introducer who saved one sees it; removed after 30 days.
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ declare did uuid; begin
  did := save_draft(null, 'case_prep', '{"gender":"Female","preferred_date":""}', '[Sample] Client Draft');
  if (select count(*) from my_drafts()) <> 1 or (select client_name from request_drafts where id = did) <> '[Sample] Client Draft' then raise exception 'draft not saved'; end if;
  if save_draft(did, 'case_prep', '{"gender":"Male"}', '[Sample] Client Draft') <> did then raise exception 'draft id changed'; end if;
  if (select form ->> 'gender' from request_drafts where id = did) <> 'Male' then raise exception 'draft not updated'; end if;
  perform set_config('test.draft_id', did::text, false);
  raise notice 'ok: introducer saves and updates a draft';
end $$;
select pg_temp.expect_error($$select save_draft(null, 'appointment', '{}', 'x')$$, 'Unknown request type');
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
do $$ begin
  if exists (select 1 from request_drafts) or exists (select 1 from my_drafts()) then raise exception 'another introducer sees a draft'; end if;
  perform pg_temp.expect_error(format('select save_draft(%L, %L, %L, %L)', current_setting('test.draft_id'), 'case_prep', '{}', 'x'), 'Draft not found');
  delete from request_drafts;   -- deletes nothing of Sam's
  raise notice 'ok: another introducer cannot see or change the draft';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
do $$ begin
  if exists (select 1 from request_drafts) then raise exception 'bsd sees drafts'; end if;
  perform pg_temp.expect_error($q$select save_draft(null, 'case_prep', '{}', 'x')$q$, 'Only introducers');
  raise notice 'ok: staff never see drafts';
end $$;
select pg_temp.expect_error($$insert into request_drafts (owner_id, form) values ('00000000-0000-0000-0000-000000000005', '{}')$$, 'permission denied');
reset role;
do $$ begin
  if (select count(*) from request_drafts) <> 1 then raise exception 'the draft should still be there'; end if;
  insert into request_drafts (owner_id, form, updated_at) values ('00000000-0000-0000-0000-000000000001', '{}', now() - interval '31 days');
end $$;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if (select count(*) from my_drafts()) <> 1 then raise exception 'a draft untouched for 30 days should be deleted'; end if;
  delete from request_drafts where id = current_setting('test.draft_id')::uuid;
  if exists (select 1 from my_drafts()) then raise exception 'introducer could not delete own draft'; end if;
  raise notice 'ok: old drafts are removed; the introducer deletes their own';
end $$;

-- Document reader (20261207000001_claude_reader.sql): one setting for everyone; only admins change it; keys unreadable.
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ begin
  if reader_mode() <> 'current' then raise exception 'the reader should start as the current reader'; end if;
  if reader_can_use() then raise exception 'introducers do not have documents read'; end if;
  raise notice 'ok: everyone can ask which reader is on; introducers cannot use Claude';
end $$;
select pg_temp.expect_error($$select * from reader_keys$$, 'permission denied');
select pg_temp.expect_error($$select * from reader_usage$$, 'permission denied');
select pg_temp.expect_error($$update reader_settings set mode = 'claude'$$, 'permission denied');
select pg_temp.expect_error($$select reader_status()$$, 'Only an admin');
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select pg_temp.expect_error($$select reader_save_settings('claude', 'claude-sonnet-5-5', 50)$$, 'Only an admin');
select pg_temp.expect_error($$select reader_log_key('main', 'saved', 'abcd')$$, 'Only an admin');
select pg_temp.expect_error($$select reader_month_spent()$$, 'permission denied');
do $$ begin
  if not reader_can_use() then raise exception 'bsd should be able to have documents read'; end if;
  raise notice 'ok: only admins change the reader or log keys; staff can use it';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select pg_temp.expect_error($$select reader_save_settings('claude', 'claude-sonnet-5-5', 50)$$, 'Save a Claude API key');
select pg_temp.expect_error($$select reader_save_settings('claude', 'gpt-4', 50)$$, 'Choose a Claude model');
select pg_temp.expect_error($$select * from reader_keys$$, 'permission denied');
reset role;
insert into reader_keys (slot, cipher, iv, last4, saved_by) values ('main', 'x', 'y', 'Xb7Q', '00000000-0000-0000-0000-000000000006');
insert into reader_usage (user_id, task, file_name, model, cost_usd) values ('00000000-0000-0000-0000-000000000003', 'pi', 'a.pdf', 'claude-sonnet-5-5', 0.06);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
do $$ declare st jsonb; begin
  perform reader_save_settings('claude', 'claude-haiku-5-5', 25);
  st := reader_status();
  if st->>'mode' <> 'claude' or st->>'model' <> 'claude-haiku-5-5' or (st->>'monthly_limit_usd')::numeric <> 25 then raise exception 'settings not saved: %', st; end if;
  if st->'keys'->0->>'last4' <> 'Xb7Q' or st::text like '%cipher%' then raise exception 'status must show only the last 4 characters'; end if;
  if (st->>'month_pi')::int <> 1 or (st->>'month_spent')::numeric <> 0.06 then raise exception 'usage not counted: %', st; end if;
  if not exists (select 1 from audit_log where action = 'reader.updated') then raise exception 'not audited'; end if;
  raise notice 'ok: admin switches everyone to Claude; status shows the key''s last 4 only';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
do $$ begin
  if reader_mode() <> 'claude' then raise exception 'ops should now read with Claude'; end if;
  raise notice 'ok: the setting applies to every user';
end $$;
reset role;
delete from reader_keys;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
do $$ begin
  perform reader_log_key('main', 'removed', 'Xb7Q');
  if reader_mode() <> 'current' then raise exception 'removing the last key should switch back to the current reader'; end if;
  raise notice 'ok: removing the last key switches everyone back to the current reader';
end $$;
reset role;

-- Quote requests (20261208000001_quote_requests.sql): same form and checks as a PI request, filed as 'quote'.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
do $$ declare rid uuid; r record; did uuid; begin
  rid := create_request('{"request_type":"quote","date_of_birth":"1985-02-03","gender":"Male","smoker":false,"coverage_term":"6 to 10 years","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"300000"}', '{"client_name":"[Sample] Client Quote"}');
  select * into r from request_list where id = rid;
  if r.request_type <> 'quote' or r.smoker or r.coverage_term <> '6 to 10 years' or r.preferred_date is not null then raise exception 'quote not stored right: %', row_to_json(r); end if;
  if not exists (select 1 from request_events where request_id = rid and detail = 'Quote') then raise exception 'quote submit event should say Quote'; end if;
  -- the PI checks apply to quotes too
  perform pg_temp.expect_error($q$select create_request('{"request_type":"quote","date_of_birth":"1985-02-03","gender":"Male","residency":"Singapore citizen","nationality":"Singaporean","insurer":"X","plan_name":"Y","currency":"SGD","amount":"1"}', '{"client_name":"x"}')$q$, 'smoker status');
  -- an edit keeps it a quote
  perform update_request(rid, '{"date_of_birth":"1985-02-03","gender":"Male","smoker":true,"coverage_term":"6 to 10 years","residency":"Singapore citizen","nationality":"Singaporean","insurer":"Other insurer","plan_name":"Some term plan","currency":"SGD","amount":"350000"}', null);
  if (select request_type || '/' || smoker from pi_requests where id = rid) <> 'quote/true' then raise exception 'quote edit should stay a quote'; end if;
  perform set_config('test.quote_id', rid::text, false);
  did := save_draft(null, 'quote', '{"f":{}}', 'Quote draft');
  if (select request_type from request_drafts where id = did) <> 'quote' then raise exception 'quote draft not saved'; end if;
  delete from request_drafts where id = did;
  raise notice 'ok: introducer submits and edits a quote request (PI form, PI checks)';
end $$;
reset role;
do $$ begin
  -- still signed in as the introducer (claims stay set); the function itself is not callable by users
  if not can_add_products((select p from pi_requests p where id = current_setting('test.quote_id')::uuid)) then raise exception 'matrix products should be addable to a quote'; end if;
  raise notice 'ok: Product Matrix products can be added to a quote';
end $$;

do $$ begin raise notice 'ALL ACCESS RULE TESTS PASSED'; end $$;
