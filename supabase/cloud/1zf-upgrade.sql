-- UPGRADE for a project that already ran 1ze-upgrade.sql (needs 1za and 1o).
-- Paste the whole file into SQL Editor and Run once. Deletes nothing you have. Safe to run again.
--
-- What it adds (Kumar, 10 Dec 2026): the document reader remembers, per plan, which main values its documents do not
-- show and a Knowledge Bank product's plan type, so the next document of a plan saved before is read without Claude.
-- Until this runs, everything else works; those two are just not remembered.

begin;
-- The reader remembers more per plan (Kumar, 10 Dec 2026), so a document of a plan saved before is read without Claude:
--  'absent' = a main value this plan's documents do not show (no total premium on many overseas PIs; a Product Summary
--             with no free-look period). label is 'absent'.
--  'fixed'  = a Knowledge Bank product's plan type (many Product Summaries never say "term"). field 'kb_planType',
--             label = the plan type. Neither holds a client value.
alter table public.insurer_label_rules drop constraint if exists insurer_label_rules_how_check;
alter table public.insurer_label_rules add constraint insurer_label_rules_how_check
  check (how in ('beside', 'under', 'row', 'na', 'absent', 'fixed'));
alter table public.insurer_label_rules drop constraint if exists insurer_label_rules_kept_check;
alter table public.insurer_label_rules add constraint insurer_label_rules_kept_check check (
  (how <> 'absent' or (label = 'absent' and length(btrim(plan)) > 0))
  and (how <> 'fixed' or (field = 'kb_planType' and length(btrim(plan)) > 0 and length(label) between 2 and 40)));

create or replace function public.kb_teach(p_rules jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.kb_member() then raise exception 'Only ops and BSD with the Knowledge Hub can teach the reader'; end if;
  if jsonb_typeof(p_rules) <> 'array' or jsonb_array_length(p_rules) > 100 then raise exception 'Bad list of places'; end if;
  if exists (select 1 from jsonb_array_elements(p_rules) r
             where not ((r ->> 'field') ~ '^kb_[A-Za-z]{2,30}$' or (r ->> 'field') in ('policy_name', 'insurer'))
                or (r ->> 'how') not in ('beside', 'under', 'absent', 'fixed')) then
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

commit;
