-- UPGRADE for a project that already ran 1m-upgrade.sql (the PI reader's "teach a new insurer"; best after 1z).
-- Paste the whole file into SQL Editor and Run once. Deletes nothing. Safe to run again.
--
-- What it adds: the Knowledge Bank reader learns too. When ops or BSD save a product record read from a Product
-- Summary, the reader remembers where the values they filled in or corrected sit in that document (label words only,
-- never values) and reads the next Product Summary from that insurer with those places. The places are kept with the
-- PI reader's, so both readers use what either learned. BSD sees and deletes them on Knowledge Hub > "What the reader
-- learned" (and on the PI reader page). Until you run it, records save as before but nothing is learned.

begin;
-- Knowledge Bank reader learning (3 Dec 2026, Kumar): when ops or BSD fill in or correct a product record read from a
-- Product Summary, the reader remembers WHERE that value sits in the document (the label words beside it or the heading
-- above it, never a value), per insurer, and reads the next Product Summary of that insurer with those places first.
-- The places go in the same table as the PI reader's (insurer_label_rules), so the two readers share what they learn:
-- a place learned on a PI (policy name, insurer, policy term, premium term) is used on Product Summaries, and the
-- other way round. Knowledge Bank fields are named kb_<fact> (kb_coverTo, kb_age, kb_sa, kb_currency ...).

alter table public.insurer_label_rules drop constraint if exists insurer_label_rules_field_check;
alter table public.insurer_label_rules add constraint insurer_label_rules_field_check check (field in ('insured_name', 'date_of_birth',
  'gender', 'residency', 'underwriting_class', 'cover_age', 'insurer', 'policy_name', 'policy_term', 'premium_term',
  'annual_premium', 'total_premium', 'death_sa', 'accidental_death', 'base_premium', 'tpd_sa', 'tpd_premium', 'ci_sa',
  'ci_premium', 'cash_value', 'campaigns') or field ~ '^kb_[A-Za-z]{2,30}$');

-- Knowledge Bank staff (ops and BSD with the Knowledge Hub) read the places too, also without the PI Requests module.
drop policy if exists label_rules_read_kb on public.insurer_label_rules;
create policy label_rules_read_kb on public.insurer_label_rules for select to authenticated using (public.kb_member());

-- Ops or BSD with the Knowledge Hub save the places learned from one saved product record. p_rules: a JSON array of
-- {insurer, field, how, label, offset, plan, corrects}; only Knowledge Bank fields, the plan name and the insurer, and
-- only 'beside' or 'under' places. Places already known are skipped. Returns how many were new.
create or replace function public.kb_teach(p_rules jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.kb_member() then raise exception 'Only ops and BSD with the Knowledge Hub can teach the reader'; end if;
  if jsonb_typeof(p_rules) <> 'array' or jsonb_array_length(p_rules) > 100 then raise exception 'Bad list of places'; end if;
  if exists (select 1 from jsonb_array_elements(p_rules) r
             where not ((r ->> 'field') ~ '^kb_[A-Za-z]{2,30}$' or (r ->> 'field') in ('policy_name', 'insurer'))
                or (r ->> 'how') not in ('beside', 'under')) then
    raise exception 'Only Knowledge Bank places can be saved here';
  end if;
  with x as (
    insert into public.insurer_label_rules (insurer, field, how, label, label_offset, factor, cut, plan, row_at, corrects)
    select btrim(r ->> 'insurer'), r ->> 'field', r ->> 'how', r ->> 'label', coalesce((r ->> 'offset')::int, 0),
           1, '', btrim(coalesce(r ->> 'plan', '')), '', coalesce((r ->> 'corrects')::boolean, false)
      from jsonb_array_elements(p_rules) r
    on conflict (lower(insurer), field, how, label, label_offset, factor, cut, lower(plan), row_at)
      do update set corrects = insurer_label_rules.corrects or excluded.corrects
      where excluded.corrects and not insurer_label_rules.corrects
    returning (xmax = 0) as added)
  select count(*) filter (where added) into n from x;
  if n > 0 then
    perform public.log_event('insurer.taught', 'insurer', (select btrim(p_rules -> 0 ->> 'insurer')),
      jsonb_build_object('places', n, 'from', 'Knowledge Bank'));
  end if;
  return n;
end $$;
revoke execute on function public.kb_teach(jsonb) from public, anon;
grant execute on function public.kb_teach(jsonb) to authenticated;

-- BSD (with PI Requests or the Knowledge Hub) or an admin delete learned places.
create or replace function public.forget_insurer_rules(p_ids uuid[])
returns int language plpgsql security definer set search_path = public as $$
declare n int; who text;
begin
  if not ((public.is_role('bsd') and (public.has_module('pi_requests') or public.has_module('knowledge_hub'))) or public.is_role('admin')) then
    raise exception 'Only bsd or an admin can delete what the readers learned';
  end if;
  select string_agg(distinct insurer, ', ') into who from public.insurer_label_rules where id = any(p_ids);
  delete from public.insurer_label_rules where id = any(p_ids);
  get diagnostics n = row_count;
  if n > 0 then perform public.log_event('insurer.forgotten', 'insurer', who, jsonb_build_object('places', n)); end if;
  return n;
end $$;

commit;
