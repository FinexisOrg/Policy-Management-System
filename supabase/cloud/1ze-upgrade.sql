-- UPGRADE for a project that already ran 1zd-upgrade.sql (needs 1zb and 1zc).
-- Paste the whole file into SQL Editor and Run once. Deletes nothing you have. Safe to run again.
--
-- What it adds (Kumar, 9 Dec 2026): Quote requests. "Get Quote" on My Requests files a request with the PI form as
-- request_type 'quote'. Until this runs, submitting a quote fails with "Unknown request type".

begin;
-- Quote requests (Kumar's PWS feedback, 9 Dec 2026: "New Quote request type").
-- A quote request uses the same form, checks and workflow as a policy illustration (PI) request; it is filed as
-- request_type = 'quote' so My Requests can count it, filter it and show it with its own badge.
-- Products from the Product Comparison Matrix can be added to quotes as to PI requests. Drafts can be quotes too.

alter table public.pi_requests drop constraint if exists pi_requests_request_type_check;
alter table public.pi_requests add constraint pi_requests_request_type_check check (request_type in ('pi', 'quote', 'case_prep'));
alter table public.request_drafts drop constraint if exists request_drafts_request_type_check;
alter table public.request_drafts add constraint request_drafts_request_type_check check (request_type in ('pi', 'quote', 'case_prep'));

create or replace function public.create_request(p jsonb, p_client jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare rid uuid; rref text; dob date; fp jsonb; pd date;
        typ text := coalesce(nullif(btrim(p ->> 'request_type'), ''), 'pi'); is_case boolean;
begin
  if not public.has_role('introducer') then raise exception 'Only introducers can submit requests'; end if;
  if typ not in ('pi', 'quote', 'case_prep') then raise exception 'Unknown request type'; end if;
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
  perform public.add_event(rid, 'submitted', null, 'submitted', case when is_case then 'Case preparation' when typ = 'quote' then 'Quote' end);
  perform public.log_event('request.submitted', 'pi_request', rref, case when is_case then '{"type": "case preparation"}'::jsonb when typ = 'quote' then '{"type": "quote"}'::jsonb else '{}'::jsonb end);
  return rid;
end $$;

-- Products from the Product Comparison Matrix go on PI and quote requests.
create or replace function public.can_add_products(r public.pi_requests)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(r.request_type in ('pi', 'quote') and public.has_module('product_matrix') and (
       (public.has_role('introducer') and r.introducer_id = auth.uid() and r.status in ('submitted', 'sent_back'))
    or (public.has_role('ops') and r.assignee_id = auth.uid() and r.status not in ('completed', 'removed'))
    or (public.has_role('bsd') and r.status not in ('completed', 'removed'))), false);
$$;
revoke execute on function public.can_add_products(public.pi_requests) from public, anon, authenticated;

create or replace function public.save_draft(p_id uuid, p_type text, p_form jsonb, p_client_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare did uuid;
begin
  if not public.has_role('introducer') then raise exception 'Only introducers can save drafts'; end if;
  if coalesce(p_type, '') not in ('pi', 'quote', 'case_prep') then raise exception 'Unknown request type'; end if;
  if p_form is null or jsonb_typeof(p_form) <> 'object' then raise exception 'Nothing to save'; end if;
  if octet_length(p_form::text) > 20000 then raise exception 'The draft is too long to save'; end if;
  perform public.purge_old_drafts();
  if p_id is null then
    if (select count(*) from public.request_drafts where owner_id = auth.uid()) >= 50 then
      raise exception 'You have 50 drafts. Delete some before saving another';
    end if;
    insert into public.request_drafts (owner_id, request_type, client_name, form)
    values (auth.uid(), p_type, nullif(left(btrim(p_client_name), 160), ''), p_form)
    returning id into did;
  else
    update public.request_drafts set request_type = p_type, client_name = nullif(left(btrim(p_client_name), 160), ''),
      form = p_form, updated_at = now()
    where id = p_id and owner_id = auth.uid()
    returning id into did;
    if did is null then raise exception 'Draft not found (it may have been deleted)'; end if;
  end if;
  return did;
end $$;
revoke execute on function public.save_draft(uuid, text, jsonb, text) from public, anon;
grant execute on function public.save_draft(uuid, text, jsonb, text) to authenticated;

commit;
