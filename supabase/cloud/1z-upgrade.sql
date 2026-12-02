-- UPGRADE for a project that already ran 1y-upgrade.sql (it also works after 1x). Paste the whole file into SQL Editor
-- and Run once. Deletes nothing. Safe to run again.
--
-- What it changes in your data: ONLY product records whose Product Summary did not state the entry ages (they show
-- "Entry ages not stated in the document"). Their placeholder 18 to 65 becomes 18 to 55, marked as assumed. Ages that a
-- document stated or that someone typed in are not touched. Sample products are not touched.
-- The list at the end shows every product record and its entry ages after the change.

begin;
-- Entry ages 18 to 55 assumed when a Product Summary does not state them (2 Dec 2026, Kumar: "for all product
-- summaries uploaded, for any that don't indicate the eligible age range automatically assume and save as 18-55";
-- "this change should apply to all future uploads as well as previous uploads").
--
-- * kb_products.missing keeps 'entry_age' while the entry ages come from no document and no person. Such a record now
--   always holds 18 to 55 (before: the 18 to 65 column defaults, which the app ignored). The app shows it as
--   "18 to 55 (assumed, not stated in the document)" and the matrix age filter now uses it.
-- * Ages a document states are never replaced: a later upload with no ages keeps them (kb_auto_product already does
--   coalesce(read, current)), and a reading that finds ages (rules or the AI helper) clears the assumption.
-- * Saving the record keeps the assumption while the ages are still 18 to 55; typing other ages clears it.
-- * Premium financing records have no entry ages and are left alone. Sample products are untouched (they state ages).
-- * Existing records still marked 'entry_age' are moved from 18 to 65 to 18 to 55 (only those: ages read from a
--   document or typed by a person are not touched).

create or replace function public.kb_assumed_ages()
returns trigger language plpgsql set search_path = public as $$
begin
  if 'entry_age' = any (new.missing) and new.product_type is distinct from 'Premium financing' then
    new.entry_age_min := 18;
    new.entry_age_max := 55;
  end if;
  return new;
end $$;

drop trigger if exists kb_products_assumed_ages on public.kb_products;
create trigger kb_products_assumed_ages before insert or update on public.kb_products
  for each row execute function public.kb_assumed_ages();

create or replace function public.kb_apply(p_id uuid, rec jsonb, p_by uuid, p_source text)
returns int language plpgsql security definer set search_path = public as $$
declare pr public.kb_products; nv int; assumed boolean;
begin
  select * into pr from public.kb_products where id = p_id for update;
  nv := case when pr.verified_at is not null then pr.version + 1 else pr.version end;
  -- Still the assumed 18 to 55 (nobody typed other ages): it stays marked as assumed.
  assumed := 'entry_age' = any (pr.missing) and (rec ->> 'entry_age_min')::int = 18 and (rec ->> 'entry_age_max')::int = 55;
  update public.kb_products set insurer = rec ->> 'insurer', name = rec ->> 'name',
         product_type = coalesce(public.kb_plan_key(rec ->> 'product_type'), product_type),
         dpi = (rec ->> 'dpi')::boolean, jurisdiction = rec ->> 'jurisdiction',
         currencies = array(select jsonb_array_elements_text(rec -> 'currencies')),
         entry_age_min = (rec ->> 'entry_age_min')::int, entry_age_max = (rec ->> 'entry_age_max')::int,
         residency = array(select jsonb_array_elements_text(rec -> 'residency')),
         sa_min = nullif(rec ->> 'sa_min', '')::numeric, sa_max = nullif(rec ->> 'sa_max', '')::numeric,
         has_tpd = (rec ->> 'has_tpd')::boolean, has_ci = (rec ->> 'has_ci')::boolean, facts = rec -> 'facts',
         fin_rates = case when rec ? 'fin_rates' then rec -> 'fin_rates' else fin_rates end,
         status = case when pr.status = 'withdrawn' then 'withdrawn' else 'verified' end, version = nv,
         verified_by = p_by, verified_at = now(), auto_read = false, auto_fields = '{}',
         missing = case when assumed then '{entry_age}'::text[] else '{}'::text[] end, read_note = null,
         pending = null, pending_state = null, pending_note = null, pending_at = null, pending_by = null, submitted_by = null, updated_at = now()
   where id = p_id;
  if rec ? 'rates' then
    delete from public.kb_rates where product_id = p_id;
    insert into public.kb_rates (product_id, age, gender, smoker, rate, ci_rate)
    select p_id, (r ->> 'age')::int, r ->> 'gender', (r ->> 'smoker')::boolean, (r ->> 'rate')::numeric, nullif(r ->> 'ci_rate', '')::numeric
      from jsonb_array_elements(rec -> 'rates') r;
  end if;
  insert into public.kb_product_history (product_id, version, record, changed_by, checked_by, source)
  values (p_id, nv, public.kb_snapshot(p_id, rec ? 'rates'), p_by, null, p_source);
  return nv;
end $$;
revoke execute on function public.kb_apply(uuid, jsonb, uuid, text) from public, anon, authenticated;
revoke execute on function public.kb_assumed_ages() from public, anon, authenticated;

-- Earlier uploads with no stated ages: 18 to 65 placeholder -> 18 to 55 (the trigger sets the values).
update public.kb_products set updated_at = now()
 where 'entry_age' = any (missing) and product_type is distinct from 'Premium financing'
   and (entry_age_min, entry_age_max) is distinct from (18, 55);
commit;

-- Read only: every product record with its entry ages now.
select insurer, name, product_type,
       entry_age_min || ' to ' || entry_age_max as entry_ages,
       case when product_type = 'Premium financing' then 'Financing (no entry ages)'
            when 'entry_age' = any (missing) then 'Assumed 18 to 55 (not stated in the document)'
            when is_sample then 'Sample product'
            else 'Stated in the document or typed in' end as where_from
  from public.kb_products
 order by 5, insurer, name;
