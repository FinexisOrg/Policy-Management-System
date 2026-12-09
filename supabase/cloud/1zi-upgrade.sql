-- UPGRADE for a project that already ran 1zf-upgrade.sql (1zg and 1zh need not be run first).
-- Paste the whole file into SQL Editor and Run once. Deletes nothing you have. Safe to run again.
--
-- What it adds (Kumar, 10 Dec 2026: the free reader should remember everything about a new layout after one save):
-- the reader learns values written inside sentences, numbers written as 1.500.000 or 1 131,00, words in other
-- languages (Wanita, Non-fumeuse, Rupiah), the policy currency, Terminal Illness and Accidental Death. Until this runs,
-- everything works as before; those kinds of places are just not saved.

begin;
-- The reader remembers more of a new layout (Kumar, 10 Dec 2026: after one confirmed save, the free reader should read
-- the next PI of that layout without Claude):
--  'near'  = a value inside a sentence or a long line ("you would pay £8,535.00 in total", "Coverage expires at age 60");
--            label = up to 5 words just before it (never a number).
--  'word'  = in this insurer's PIs the word(s) in label mean value for this field ("wanita" = Female, "rupiah" = IDR,
--            "no tidak" beside "Smoker / Perokok" = Non-Smoker). value is one of the comparison's own words, never a
--            client's.
--  'fixed' = also a plan's policy currency when its PIs show amounts only as "$" (label = the currency code).
--  cut on a number place = how the insurer writes numbers: '.' 1.234.567,89, ' ' 1 234 567,89, '#' an amount for
--  Terminal Illness or Accidental Death. New fields: currency and terminal_illness (accidental_death was there).
alter table public.insurer_label_rules add column if not exists value text not null default '';
alter table public.insurer_label_rules drop constraint if exists insurer_label_rules_value_check;
alter table public.insurer_label_rules add constraint insurer_label_rules_value_check check (
  value in ('', 'Male', 'Female', 'Smoker', 'Non-Smoker', 'Included', 'NA') or value ~ '^[A-Z]{3}$');
alter table public.insurer_label_rules drop constraint if exists insurer_label_rules_how_check;
alter table public.insurer_label_rules add constraint insurer_label_rules_how_check
  check (how in ('beside', 'under', 'row', 'na', 'absent', 'fixed', 'near', 'word'));
alter table public.insurer_label_rules drop constraint if exists insurer_label_rules_field_check;
alter table public.insurer_label_rules add constraint insurer_label_rules_field_check check (field in ('insured_name', 'date_of_birth',
  'gender', 'residency', 'underwriting_class', 'currency', 'cover_age', 'insurer', 'policy_name', 'policy_term', 'premium_term',
  'annual_premium', 'total_premium', 'death_sa', 'terminal_illness', 'accidental_death', 'base_premium', 'tpd_sa', 'tpd_premium', 'ci_sa',
  'ci_premium', 'cash_value', 'campaigns') or field ~ '^kb_[A-Za-z]{2,30}$');
alter table public.insurer_label_rules drop constraint if exists insurer_label_rules_kept_check;
alter table public.insurer_label_rules add constraint insurer_label_rules_kept_check check (
  (how <> 'absent' or (label = 'absent' and length(btrim(plan)) > 0))
  and (how <> 'fixed' or (length(btrim(plan)) > 0 and ((field = 'kb_planType' and length(label) between 2 and 40)
                                                       or (field = 'currency' and label ~ '^[A-Z]{3}$'))))
  and (how <> 'word' or (field in ('gender', 'underwriting_class', 'currency', 'terminal_illness', 'accidental_death') and value <> ''))
  and (how = 'word' or value = ''));

-- Ops or bsd save the places learned from one saved comparison (now with value, for 'word' places).
create or replace function public.teach_insurer(p_rules jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not (public.has_role('ops') or public.has_role('bsd')) then raise exception 'Only ops or bsd can teach the PI reader'; end if;
  if jsonb_typeof(p_rules) <> 'array' or jsonb_array_length(p_rules) > 200 then raise exception 'Bad list of places'; end if;
  with x as (
    insert into public.insurer_label_rules (insurer, field, how, label, label_offset, factor, cut, plan, row_at, corrects, value)
    select btrim(r ->> 'insurer'), r ->> 'field', r ->> 'how', r ->> 'label', coalesce((r ->> 'offset')::int, 0),
           coalesce((r ->> 'factor')::int, 1), coalesce(r ->> 'cut', ''), btrim(coalesce(r ->> 'plan', '')),
           coalesce(r ->> 'row', ''), coalesce((r ->> 'corrects')::boolean, false), coalesce(r ->> 'value', '')
      from jsonb_array_elements(p_rules) r
    on conflict (lower(insurer), field, how, label, label_offset, factor, cut, lower(plan), row_at)
      do update set corrects = insurer_label_rules.corrects or excluded.corrects
      where excluded.corrects and not insurer_label_rules.corrects
    returning (xmax = 0) as added)
  select count(*) filter (where added) into n from x;
  if n > 0 then
    perform public.log_event('insurer.taught', 'insurer', (select btrim(p_rules -> 0 ->> 'insurer')), jsonb_build_object('places', n));
  end if;
  return n;
end $$;
revoke execute on function public.teach_insurer(jsonb) from public, anon;
grant execute on function public.teach_insurer(jsonb) to authenticated;
commit;
