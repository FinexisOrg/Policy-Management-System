-- UPGRADE for a project that already ran 1za-upgrade.sql (needs 1y for the request list).
-- Paste the whole file into SQL Editor and Run once. Deletes nothing. Safe to run again.
--
-- What it adds (Kumar's PWS feedback, 3 Dec 2026): introducers can submit a CASE PREPARATION request (client profile,
-- optional case remarks and a preferred preparation / appointment date at least 5 working days away, not counting
-- weekends and Singapore public holidays). It goes through the same board and workflow as PI requests; ops or BSD
-- confirm the appointment and mark the emailed case documents received; it completes without PIs. The PI form no
-- longer asks for "Client type". Until you run it, the new PI form cannot be submitted (the database still asks for
-- client type) and case preparation requests cannot be made, so run it right after the website update.

begin;
-- Case preparation requests, and the PI form without "Client type" (Kumar's PWS feedback, 3 Dec 2026).
--
-- * Introducers can submit a CASE PREPARATION request as well as a PI request. It goes through the same workflow
--   (board, assign, in progress, send back, complete) in the same table, marked request_type = 'case_prep'.
--   It holds the client profile (gender, residency, nationality, date of birth, insurer, product, currency, sum
--   assured / premium), optional case remarks and a preferred preparation / appointment date at least 5 working days
--   away (weekends and Singapore public holidays do not count). Case documents are still emailed through the existing
--   process: the portal only tracks whether they have arrived ("Awaiting email submission" / "Received") and whether
--   the appointment is "Tentative" or "Confirmed" (ops or BSD confirm it). It is due at 9 AM on the preferred date.
--   Completing it needs no PI or PI pack.
-- * "Client type" is no longer asked on the PI form (older requests keep theirs).

alter table public.pi_requests
  add column if not exists request_type text not null default 'pi',
  add column if not exists preferred_date date,
  add column if not exists appointment_status text,
  add column if not exists documents_status text;
alter table public.pi_requests drop constraint if exists pi_requests_request_type_check;
alter table public.pi_requests add constraint pi_requests_request_type_check check (request_type in ('pi', 'case_prep'));
alter table public.pi_requests drop constraint if exists pi_requests_appointment_status_check;
alter table public.pi_requests add constraint pi_requests_appointment_status_check
  check (appointment_status is null or appointment_status in ('tentative', 'confirmed'));
alter table public.pi_requests drop constraint if exists pi_requests_documents_status_check;
alter table public.pi_requests add constraint pi_requests_documents_status_check
  check (documents_status is null or documents_status in ('awaiting', 'received'));
-- A case preparation request does not ask for smoker status or coverage term.
alter table public.pi_requests alter column smoker drop not null;
alter table public.pi_requests alter column coverage_term drop not null;
grant select (request_type, preferred_date, appointment_status, documents_status) on public.pi_requests to authenticated;

-- Singapore public holidays (MOM). Add next year's when MOM publishes them (usually in June):
--   insert into public.public_holidays (day, name) values ('2028-01-01', 'New Year''s Day') on conflict do nothing;
create table if not exists public.public_holidays (
  day date primary key,
  name text not null
);
alter table public.public_holidays enable row level security;
drop policy if exists public_holidays_read on public.public_holidays;
create policy public_holidays_read on public.public_holidays for select to authenticated using (true);
revoke all on public.public_holidays from public, anon, authenticated;
grant select on public.public_holidays to authenticated;
insert into public.public_holidays (day, name) values
  ('2026-01-01', 'New Year''s Day'), ('2026-02-17', 'Chinese New Year'), ('2026-02-18', 'Chinese New Year'),
  ('2026-03-21', 'Hari Raya Puasa'), ('2026-04-03', 'Good Friday'), ('2026-05-01', 'Labour Day'),
  ('2026-05-27', 'Hari Raya Haji'), ('2026-05-31', 'Vesak Day'), ('2026-06-01', 'Vesak Day (in lieu)'),
  ('2026-08-09', 'National Day'), ('2026-08-10', 'National Day (in lieu)'), ('2026-11-08', 'Deepavali'),
  ('2026-11-09', 'Deepavali (in lieu)'), ('2026-12-25', 'Christmas Day'),
  ('2027-01-01', 'New Year''s Day'), ('2027-02-06', 'Chinese New Year'), ('2027-02-07', 'Chinese New Year'),
  ('2027-02-08', 'Chinese New Year (in lieu)'), ('2027-03-10', 'Hari Raya Puasa'), ('2027-03-26', 'Good Friday'),
  ('2027-05-01', 'Labour Day'), ('2027-05-17', 'Hari Raya Haji'), ('2027-05-20', 'Vesak Day'),
  ('2027-08-09', 'National Day'), ('2027-10-28', 'Deepavali'), ('2027-12-25', 'Christmas Day')
on conflict (day) do nothing;

create or replace function public.is_working_day(d date)
returns boolean language sql stable set search_path = public as $$
  select extract(isodow from d) < 6 and not exists (select 1 from public.public_holidays h where h.day = d);
$$;
revoke execute on function public.is_working_day(date) from public, anon;
grant execute on function public.is_working_day(date) to authenticated;

-- The earliest preferred date: 5 working days after today (Singapore time), e.g. Wed 2 Dec 2026 -> Wed 9 Dec 2026.
create or replace function public.earliest_case_date(p_from date default null)
returns date language plpgsql stable set search_path = public as $$
declare d date := coalesce(p_from, (now() at time zone 'Asia/Singapore')::date); n int := 0;
begin
  while n < 5 loop
    d := d + 1;
    if public.is_working_day(d) then n := n + 1; end if;
  end loop;
  return d;
end $$;
revoke execute on function public.earliest_case_date(date) from public, anon;
grant execute on function public.earliest_case_date(date) to authenticated;

-- Checks the preferred date. p_keep: the date already saved (an edit may keep it even once it is closer than 5 days).
create or replace function public.check_case_date(p jsonb, p_keep date default null)
returns date language plpgsql stable set search_path = public as $$
declare d date;
begin
  if coalesce(btrim(p ->> 'preferred_date'), '') = '' then raise exception 'Fill in the preferred preparation / appointment date'; end if;
  begin d := (p ->> 'preferred_date')::date;
  exception when others then raise exception 'The preferred date must be a date'; end;
  if p_keep is not null and d = p_keep then return d; end if;
  if d < public.earliest_case_date() then
    raise exception 'The preferred date must be on or after % (5 working days, excluding weekends and public holidays)',
      to_char(public.earliest_case_date(), 'FMDD Mon YYYY');
  end if;
  if not public.is_working_day(d) then raise exception 'The preferred date must be a working day (not a weekend or public holiday)'; end if;
  if d > (now() at time zone 'Asia/Singapore')::date + 366 then raise exception 'The preferred date must be within a year'; end if;
  return d;
end $$;
revoke execute on function public.check_case_date(jsonb, date) from public, anon, authenticated;

-- The form's checks (after check_dob). Client type is no longer asked. A case preparation request has no smoker
-- status or coverage term.
create or replace function public.check_fields(p jsonb)
returns void language plpgsql immutable as $$
declare missing text[] := '{}'; amt numeric; is_case boolean := coalesce(p ->> 'request_type', 'pi') = 'case_prep';
begin
  if coalesce(p ->> 'gender', '') not in ('Male', 'Female') then missing := missing || 'gender'::text; end if;
  if coalesce(btrim(p ->> 'residency'), '') = '' then missing := missing || 'residency'::text; end if;
  if coalesce(btrim(p ->> 'nationality'), '') = '' then missing := missing || 'nationality'::text; end if;
  if coalesce(btrim(p ->> 'insurer'), '') = '' and coalesce(btrim(p ->> 'plan_kb_id'), '') = '' then missing := missing || 'insurer'::text; end if;
  if coalesce(btrim(p ->> 'plan_kb_id'), '') = '' and coalesce(btrim(p ->> 'plan_name'), '') = '' then missing := missing || 'product'::text; end if;
  if coalesce(btrim(p ->> 'currency'), '') = '' then missing := missing || 'currency'::text; end if;
  if coalesce(btrim(p ->> 'amount'), '') = '' then missing := missing || 'sum assured / premium'::text; end if;
  if not is_case then
    if (p -> 'smoker') is null or jsonb_typeof(p -> 'smoker') <> 'boolean' then missing := missing || 'smoker status'::text; end if;
    if coalesce(btrim(p ->> 'coverage_term'), '') = '' then missing := missing || 'coverage term'::text; end if;
  end if;
  if array_length(missing, 1) > 0 then raise exception 'Fill in %', array_to_string(missing, ', '); end if;
  begin amt := (p ->> 'amount')::numeric;
  exception when others then raise exception 'Sum assured / premium must be a number'; end;
  if amt <= 0 then raise exception 'Sum assured / premium must be more than 0'; end if;
  if coalesce(p ->> 'amount_basis', 'sum_assured') not in ('sum_assured', 'premium') then raise exception 'Choose sum assured or premium'; end if;
end $$;
revoke execute on function public.check_fields(jsonb) from public, anon, authenticated;

-- 9 AM Singapore time on the preferred date.
create or replace function public.case_due_at(d date)
returns timestamptz language sql immutable as $$ select (d + time '09:00') at time zone 'Asia/Singapore' $$;
revoke execute on function public.case_due_at(date) from public, anon, authenticated;

create or replace function public.create_request(p jsonb, p_client jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare rid uuid; rref text; dob date; fp jsonb; pd date;
        typ text := coalesce(nullif(btrim(p ->> 'request_type'), ''), 'pi'); is_case boolean;
begin
  if not public.has_role('introducer') then raise exception 'Only introducers can submit requests'; end if;
  if typ not in ('pi', 'case_prep') then raise exception 'Unknown request type'; end if;
  is_case := typ = 'case_prep';
  p := p || jsonb_build_object('request_type', typ);
  if is_case then p := p || '{"compare_term": false}'::jsonb; end if;
  dob := public.check_dob(p);
  perform public.check_fields(p);
  if coalesce(btrim(p_client ->> 'client_name'), '') = '' then raise exception 'Enter the client name'; end if;
  if is_case then pd := public.check_case_date(p); end if;
  fp := public.form_products(p);
  insert into public.pi_requests (introducer_id, plan_category, product, age_band, date_of_birth, gender, smoker,
      coverage_term, sum_assured_band, premium_type, ci_benefit, remarks,
      client_type, residency, nationality, insurer, plan_name, plan_kb_id, currency, amount_basis, amount,
      compare_term, compare_product_1, compare_kb_1, compare_product_2, compare_kb_2,
      request_type, preferred_date, appointment_status, documents_status, due_at)
  values (auth.uid(), 'All', 'Term life', public.age_band_of(dob), dob, p ->> 'gender',
      case when is_case then null else (p ->> 'smoker')::boolean end,
      case when is_case then null else btrim(p ->> 'coverage_term') end,
      public.amount_text(p), 'Annual', case when is_case then false else coalesce((p ->> 'ci_benefit')::boolean, false) end,
      nullif(btrim(p ->> 'remarks'), ''),
      nullif(btrim(p ->> 'client_type'), ''), btrim(p ->> 'residency'), btrim(p ->> 'nationality'), fp ->> 'insurer', fp ->> 'plan_name',
      (fp ->> 'plan_kb_id')::uuid, btrim(p ->> 'currency'), coalesce(p ->> 'amount_basis', 'sum_assured'), (p ->> 'amount')::numeric,
      (fp ->> 'compare_term')::boolean, fp ->> 'compare_product_1', (fp ->> 'compare_kb_1')::uuid,
      fp ->> 'compare_product_2', (fp ->> 'compare_kb_2')::uuid,
      typ, pd, case when is_case then 'tentative' end, case when is_case then 'awaiting' end,
      case when is_case then public.case_due_at(pd) end)
  returning id, ref into rid, rref;
  insert into public.request_clients (request_id, owner_id, client_name, contact)
  values (rid, auth.uid(), btrim(p_client ->> 'client_name'), nullif(btrim(p_client ->> 'contact'), ''));
  perform public.add_event(rid, 'submitted', null, 'submitted', case when is_case then 'Case preparation' end);
  perform public.log_event('request.submitted', 'pi_request', rref, case when is_case then '{"type": "case preparation"}'::jsonb else '{}'::jsonb end);
  return rid;
end $$;

create or replace function public.update_request(p_request uuid, p jsonb, p_client jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pi_requests; dob date; fp jsonb; pd date; is_case boolean;
begin
  select * into r from public.pi_requests where id = p_request for update;
  if r.id is null or r.introducer_id <> auth.uid() or not public.has_role('introducer') then raise exception 'Not your request'; end if;
  if r.status not in ('submitted', 'sent_back') then raise exception 'This request can no longer be edited'; end if;
  is_case := r.request_type = 'case_prep';
  p := p || jsonb_build_object('request_type', r.request_type);
  if is_case then p := p || '{"compare_term": false}'::jsonb; end if;
  dob := public.check_dob(p);
  perform public.check_fields(p);
  if is_case then pd := public.check_case_date(p, r.preferred_date); end if;
  fp := public.form_products(p);
  update public.pi_requests set
    age_band = public.age_band_of(dob), date_of_birth = dob, gender = p ->> 'gender',
    smoker = case when is_case then null else (p ->> 'smoker')::boolean end,
    coverage_term = case when is_case then null else btrim(p ->> 'coverage_term') end,
    sum_assured_band = public.amount_text(p),
    ci_benefit = case when is_case then false else coalesce((p ->> 'ci_benefit')::boolean, false) end,
    remarks = nullif(btrim(p ->> 'remarks'), ''),
    -- client type is no longer asked: an edit keeps what an older request had
    client_type = coalesce(nullif(btrim(p ->> 'client_type'), ''), r.client_type),
    residency = btrim(p ->> 'residency'), nationality = btrim(p ->> 'nationality'),
    insurer = fp ->> 'insurer', plan_name = fp ->> 'plan_name', plan_kb_id = (fp ->> 'plan_kb_id')::uuid,
    currency = btrim(p ->> 'currency'), amount_basis = coalesce(p ->> 'amount_basis', 'sum_assured'), amount = (p ->> 'amount')::numeric,
    compare_term = (fp ->> 'compare_term')::boolean, compare_product_1 = fp ->> 'compare_product_1', compare_kb_1 = (fp ->> 'compare_kb_1')::uuid,
    compare_product_2 = fp ->> 'compare_product_2', compare_kb_2 = (fp ->> 'compare_kb_2')::uuid,
    preferred_date = case when is_case then pd else preferred_date end,
    -- a new preferred date moves the due time (keeping any pause while it was sent back)
    due_at = case when is_case and pd is distinct from r.preferred_date then public.case_due_at(pd) else due_at end,
    appointment_status = case when is_case and pd is distinct from r.preferred_date then 'tentative' else appointment_status end,
    updated_at = now()
  where id = r.id;
  if p_client is not null then
    if coalesce(btrim(p_client ->> 'client_name'), '') = '' then raise exception 'Enter the client name'; end if;
    update public.request_clients set client_name = btrim(p_client ->> 'client_name'),
      contact = coalesce(nullif(btrim(p_client ->> 'contact'), ''), contact)
    where request_id = r.id;
  end if;
  perform public.add_event(r.id, 'edited', r.status, r.status,
    case when is_case and pd is distinct from r.preferred_date then 'Preferred date ' || to_char(pd, 'FMDD Mon YYYY') end);
  perform public.log_event('request.edited', 'pi_request', r.ref);
end $$;

-- Products from the Product Comparison Matrix go on PI requests only.
create or replace function public.can_add_products(r public.pi_requests)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(r.request_type = 'pi' and public.has_module('product_matrix') and (
       (public.has_role('introducer') and r.introducer_id = auth.uid() and r.status in ('submitted', 'sent_back'))
    or (public.has_role('ops') and r.assignee_id = auth.uid() and r.status not in ('completed', 'removed'))
    or (public.has_role('bsd') and r.status not in ('completed', 'removed'))), false);
$$;
revoke execute on function public.can_add_products(public.pi_requests) from public, anon, authenticated;

-- Status changes: a case preparation request is completed without PIs or a PI pack.
create or replace function public.change_status(p_request uuid, p_to request_status, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pi_requests; ok boolean := false; is_bsd boolean := public.has_role('bsd');
        pause boolean := (select pause_when_sent_back from public.app_settings); is_case boolean;
begin
  select * into r from public.pi_requests where id = p_request for update;
  if r.id is null then raise exception 'Request not found'; end if;
  is_case := r.request_type = 'case_prep';
  if not (is_bsd or (public.has_role('ops') and r.assignee_id = auth.uid())) then
    raise exception 'Only the assigned ops user or bsd can change the status';
  end if;
  if r.status = 'removed' then raise exception 'A removed request cannot be changed'; end if;
  if p_to = 'removed' then raise exception 'Use remove for that'; end if;

  if is_bsd then
    ok := p_to <> r.status and (p_to = 'submitted' or r.assignee_id is not null);
  else
    -- ops move their own work freely between Unassigned (released to the pool), Assigned and In progress
    ok := (r.status in ('assigned', 'in_progress') and p_to in ('assigned', 'in_progress', 'submitted', 'sent_back') and p_to <> r.status)
       or (r.status = 'in_progress' and p_to = 'completed');
  end if;
  if not ok then raise exception 'You cannot move this request from % to %', r.status, p_to; end if;
  if p_to = 'sent_back' and coalesce(btrim(p_reason), '') = '' then raise exception 'A reason is required to send a request back'; end if;
  if p_to = 'completed' and not is_case and not exists (select 1 from public.request_documents d where d.request_id = r.id and d.kind = 'pi_output') then
    raise exception 'Upload at least one PI document before completing';
  end if;
  if p_to = 'completed' and not is_case and not public.pack_is_current(r.id) then
    raise exception 'Save the PI pack (the comparison and the PIs as one PDF) before completing. If the PIs changed since, save it again';
  end if;

  update public.pi_requests set
    status = p_to, updated_at = now(),
    assignee_id = case when p_to = 'submitted' then null else assignee_id end,
    status_reason = case when p_to = 'sent_back' then btrim(p_reason) else null end,
    completed_at = case when p_to = 'completed' then now() else null end,
    -- the clock stops while the introducer fixes a sent-back request (if bsd turned that on) and restarts after
    due_at = case when paused_at is not null and p_to <> 'sent_back' then due_at + (now() - paused_at) else due_at end,
    paused_at = case when p_to = 'sent_back' then (case when pause then coalesce(paused_at, now()) end) else null end
  where id = r.id;
  perform public.add_event(r.id,
    case p_to when 'in_progress' then 'started' when 'sent_back' then 'sent_back' when 'completed' then 'completed'
              when 'submitted' then 'released' else 'status_changed' end,
    r.status, p_to, p_reason, p_to in ('sent_back', 'completed'));
  if p_to = 'sent_back' then
    perform public.notify(r.introducer_id, r.id, 'sent_back', r.ref || ' was sent back: ' || btrim(p_reason));
  elsif p_to = 'completed' and is_case then
    perform public.notify(r.introducer_id, r.id, 'case_completed', r.ref || ' is completed. The case preparation is done.');
  elsif p_to = 'completed' then
    perform public.notify(r.introducer_id, r.id, 'completed', r.ref || ' is completed. Your policy illustrations are ready.');
  end if;
  if r.paused_at is not null and p_to <> 'sent_back' then perform public.clear_stale_deadline_notices(r.id); end if;
  perform public.log_event('request.' || p_to, 'pi_request', r.ref, jsonb_build_object('reason', p_reason));
end $$;

-- Ops (assigned) or BSD: confirm the appointment or put it back to tentative, and mark the emailed case documents
-- received or awaiting. Pass null to leave one as it is. The introducer is told when the appointment is confirmed.
create or replace function public.set_case_progress(p_request uuid, p_appointment text default null, p_documents text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pi_requests;
begin
  select * into r from public.pi_requests where id = p_request for update;
  if r.id is null then raise exception 'Request not found'; end if;
  if not (public.has_role('bsd') or (public.has_role('ops') and r.assignee_id is not distinct from auth.uid() and r.assignee_id is not null)) then
    raise exception 'Only the assigned ops user or bsd can update the case';
  end if;
  if r.request_type <> 'case_prep' then raise exception 'Only case preparation requests have an appointment and case documents'; end if;
  if r.status = 'removed' then raise exception 'A removed request cannot be changed'; end if;
  if p_appointment is not null and p_appointment not in ('tentative', 'confirmed') then raise exception 'Unknown appointment status'; end if;
  if p_documents is not null and p_documents not in ('awaiting', 'received') then raise exception 'Unknown documents status'; end if;
  update public.pi_requests set
    appointment_status = coalesce(p_appointment, appointment_status),
    documents_status = coalesce(p_documents, documents_status),
    updated_at = now()
  where id = r.id;
  if p_appointment is not null and p_appointment is distinct from r.appointment_status then
    perform public.add_event(r.id, case p_appointment when 'confirmed' then 'appointment_confirmed' else 'appointment_tentative' end,
      r.status, r.status, to_char(r.preferred_date, 'FMDD Mon YYYY'), p_appointment = 'confirmed');
    if p_appointment = 'confirmed' then
      perform public.notify(r.introducer_id, r.id, 'appointment_confirmed',
        r.ref || ': the appointment on ' || to_char(r.preferred_date, 'FMDD Mon YYYY') || ' is confirmed.');
    end if;
    perform public.log_event('request.appointment_' || p_appointment, 'pi_request', r.ref);
  end if;
  if p_documents is not null and p_documents is distinct from r.documents_status then
    perform public.add_event(r.id, case p_documents when 'received' then 'documents_received' else 'documents_awaiting' end,
      r.status, r.status, null, p_documents = 'received');
    perform public.log_event('request.documents_' || p_documents, 'pi_request', r.ref);
  end if;
end $$;
revoke execute on function public.set_case_progress(uuid, text, text) from public, anon;
grant execute on function public.set_case_progress(uuid, text, text) to authenticated;

-- The request list gains the request type and the case preparation columns (at the end, so nothing else changes).
-- KEEP IN STEP with public.can_view_request.
create or replace view public.request_list with (security_barrier = true) as
with me as materialized (
  select auth.uid() as uid, public.is_active_user() as active,
         public.has_role('introducer') as intro, public.has_role('ops') as ops, public.has_role('bsd') as bsd
)
select r.id, r.ref, r.introducer_id, r.status, r.assignee_id, r.plan_category, r.product, r.age_band, r.gender, r.smoker,
       r.coverage_term, r.sum_assured_band, r.premium_type, r.ci_benefit, r.remarks, r.status_reason,
       r.submitted_at, r.completed_at, r.created_at, r.updated_at,
       case when me.ops or me.bsd then
         case when r.priority = 'urgent' or public.is_overdue(r.status, r.due_at, r.paused_at) then 'urgent' else 'normal' end
       end as priority,
       case when me.ops or me.bsd then
         (r.priority = 'urgent' and r.urgent_auto) or (r.priority = 'normal' and public.is_overdue(r.status, r.due_at, r.paused_at))
       end as urgent_auto,
       case when me.ops or me.bsd then r.due_at end as due_at,
       case when me.ops or me.bsd then r.paused_at end as paused_at,
       r.date_of_birth,
       r.client_type, r.residency, r.nationality, r.insurer, r.plan_name, r.plan_kb_id, r.currency, r.amount_basis, r.amount,
       r.compare_term, r.compare_product_1, r.compare_kb_1, r.compare_product_2, r.compare_kb_2,
       r.request_type, r.preferred_date, r.appointment_status, r.documents_status
  from public.pi_requests r
  cross join me
 where me.active and (
         (r.introducer_id = me.uid and me.intro)
         or me.bsd
         or (me.ops and (r.assignee_id = me.uid or (r.assignee_id is null and r.status = 'submitted')))
       );

commit;
