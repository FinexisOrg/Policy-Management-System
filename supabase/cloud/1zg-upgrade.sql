-- UPGRADE for a project that already ran 1zf-upgrade.sql.
-- Paste the whole file into SQL Editor and Run once. Safe to run again.
--
-- What it does (Kumar, 9 Dec 2026): removes the three planned modules Introducer Intelligence, Content Studio and
-- LinkedIn Outreach. They were "coming soon" placeholders that were never built, so no request, document or client
-- data is touched. Their role defaults and per-person switches go with them (on delete cascade). Earlier audit log
-- entries that mention them are kept. PI Requests, Product Comparison Matrix and Knowledge Hub stay as they are.
-- The app already hides these three before this runs; this cleans them out of the database.

begin;
delete from public.app_modules where key in ('introducer_intelligence', 'content_studio', 'linkedin_outreach');
commit;

select key, name, live from public.app_modules order by sort;
