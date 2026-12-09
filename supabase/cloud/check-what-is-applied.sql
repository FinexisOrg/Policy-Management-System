-- Which setup files has this database already had? Paste the whole file into Supabase SQL Editor and click Run.
-- It only READS: it changes nothing and is safe to run at any time, as often as you like.
--
-- One row per step, in run order. "applied" says:
--   yes  the step is already in the database
--   NO   still to run. Run the NO steps IN ORDER, oldest first, and never re-run an older upgrade after a newer one
--        (it would put back older versions of functions; see "Run order and the re-run hazard" in docs/HANDOVER.md).
-- The "1h-undo" row is a warning, not a step: it must say "no".
-- A fresh project set up with today's 1-setup.sql shows "yes" for every upgrade (1-setup.sql already contains them).
-- 1e also needs at least one active Admin login, and 5 / 5b need the pg_cron schedules, so those can say NO on a
-- fresh project until steps 5, 6b and 6c of supabase/cloud/README.md are done.
select step,
       case when step = '1h-undo needed?' then case when applied then 'YES - stop, ask before running anything' else 'no' end
            when applied then 'yes' else 'NO' end as applied,
       what
from (values
  ( 1, '1b',  to_regclass('public.notifications') is not null,
      'notifications, new workflow rules'),
  ( 2, '1c',  to_regclass('public.saved_filters') is not null,
      'urgent flag, deadline settings, reopen, bulk assign, saved filters'),
  ( 3, '1d',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pi_requests' and column_name = 'urgent_auto'),
      'urgent and due times hidden from introducers; overdue requests marked urgent automatically'),
  ( 4, '1e',  exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'app_role' and e.enumlabel = 'admin')
              and exists (select 1 from public.profiles where role::text = 'admin' and active),
      'Admin role, and at least one active Admin login'),
  ( 5, '1f',  not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'request_clients' and column_name = 'nric'),
      'NRIC/FIN removed'),
  ( 6, '1g',  to_regprocedure('public.file_is_listed(text)') is not null,
      'removing files works (Storage API)'),
  ( 7, '1h-undo needed?', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pi_requests' and column_name = 'riders'),
      'must say "no". YES means the withdrawn 1h form (11-12 Nov) is still in the database'),
  ( 8, '1i',  to_regclass('public.app_modules') is not null,
      'module access per role and per person'),
  ( 9, '1j',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'request_documents' and column_name = 'is_pack'),
      'PI pack (introducers get one restricted PDF)'),
  (10, '1k',  to_regclass('public.storage_cleanup_queue') is not null,
      'auto-delete of long-overdue requests (rules only; 5b switches the daily run on)'),
  (11, '1l',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pi_requests' and column_name = 'date_of_birth'),
      'client date of birth on the request form'),
  (12, '1m',  to_regclass('public.insurer_label_rules') is not null,
      'PI reader: teach a new insurer'),
  (13, '1n',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'insurer_label_rules' and column_name = 'row_at'),
      'PI reader learns table rows and ops corrections'),
  (14, '1o',  exists (select 1 from pg_constraint where conname = 'insurer_label_rules_na_check'),
      'PI reader remembers NAs per plan'),
  (15, '1p',  to_regclass('public.kb_products') is not null
              and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pi_requests' and column_name = 'plan_kb_id'),
      'new PI request form + Knowledge Bank tables + compare pop-up'),
  (16, '1q',  to_regclass('public.kb_product_history') is not null,
      'Knowledge Hub screens (documents, versions, product records), kb-docs bucket'),
  (17, '1r',  to_regprocedure('public.add_products_to_request(text,uuid[])') is not null,
      'Product Comparison Matrix module, "Add to PI request"'),
  (18, '1s',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kb_documents' and column_name = 'doc_type_name'),
      'more Knowledge Bank document types (Training, Product Financing, Circulars, Others)'),
  (19, '1t',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kb_products' and column_name = 'auto_read'),
      'uploads read into searchable products, no BSD check'),
  (20, '1u',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kb_checked_products' and column_name = 'ages_stated'),
      'products searchable without stated entry ages'),
  (21, '1v',  to_regprocedure('public.kb_products_group()') is not null,
      '12 product categories (ins / inv), every plan type searchable'),
  (22, '1w',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kb_documents' and column_name = 'plan_type'),
      'one Product field; documents for a whole category'),
  (23, '1x',  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kb_products' and column_name = 'fin_rates'),
      'Premium financing category and financing rates'),
  (24, '1y',  to_regclass('public.pi_requests_submitted_at_idx') is not null,
      'faster board and backlog with many requests'),
  (25, '1z',  to_regprocedure('public.kb_assumed_ages()') is not null,
      'entry ages 18 to 55 assumed when a Product Summary states none'),
  (26, '1za', to_regprocedure('public.kb_teach(jsonb)') is not null,
      'Knowledge Bank reader learns from corrections (shared with the PI reader)'),
  (27, '1zb', to_regclass('public.public_holidays') is not null
              and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pi_requests' and column_name = 'request_type'),
      'case preparation requests; PI form without "Client type"'),
  (28, '1zc', to_regclass('public.request_drafts') is not null,
      '"Save draft" on the case preparation form'),
  (29, '1zd', to_regclass('public.reader_settings') is not null,
      'Admin > Document reader: Claude or the current reader'),
  (30, '1ze', exists (select 1 from pg_constraint where conname = 'pi_requests_request_type_check' and pg_get_constraintdef(oid) like '%quote%'),
      'Quote requests (Get Quote on My Requests)'),
  (31, '1zf', exists (select 1 from pg_constraint where conname = 'insurer_label_rules_how_check' and pg_get_constraintdef(oid) like '%absent%'),
      'reader remembers per plan: values a plan never shows, Knowledge Bank plan type'),
  (32, '1zg', case when to_regclass('public.app_modules') is not null then (xpath('/row/c/text()',
         query_to_xml('select count(*) as c from public.app_modules where key in (''introducer_intelligence'', ''content_studio'', ''linkedin_outreach'')', false, true, '')))[1]::text::int = 0
         else false end,
      'Introducer Intelligence, Content Studio and LinkedIn Outreach removed'),
  (33, '1zh', to_regclass('public.reader_cache') is not null,
      'Claude reader keeps answers 14 days: the same document read again is free'),
  (34, '1zi', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'insurer_label_rules' and column_name = 'value'),
      'reader remembers more of new layouts: values in sentences, other number styles and languages, currency'),
  (35, '5 (optional)', case when to_regclass('cron.job') is not null then (xpath('/row/c/text()',
         query_to_xml('select count(*) as c from cron.job where jobname = ''pi-deadline-notices''', false, true, '')))[1]::text::int = 1
         else false end,
      'deadline checks every 15 minutes (pg_cron)'),
  (36, '5b',  case when to_regclass('cron.job') is not null then (xpath('/row/c/text()',
         query_to_xml('select count(*) as c from cron.job where jobname in (''pi-auto-delete-overdue'', ''pi-clean-deleted-files'')', false, true, '')))[1]::text::int = 2
         else false end,
      'daily 3 AM (Singapore) auto-delete + hourly file clean-up schedules (pg_cron)'),
  (37, '6d webhook (optional)', to_regclass('public.notifications') is not null and exists (
         select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid join pg_namespace n on n.oid = p.pronamespace
         where t.tgrelid = to_regclass('public.notifications') and not t.tgisinternal and n.nspname = 'supabase_functions'),
      'database webhook on notifications for the notify-email Edge Function (email alerts)')
) as t(n, step, applied, what)
order by n;
