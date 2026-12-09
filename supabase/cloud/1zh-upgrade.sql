-- UPGRADE for a project that already ran 1zg-upgrade.sql.
-- Paste the whole file into SQL Editor and Run once. Safe to run again.
--
-- What it does (Kumar, 10 Dec 2026: cut the Claude reader's cost): adds reader_cache, where the claude-reader Edge
-- Function keeps Claude's answer for a document for 14 days. Opening a request page again re-reads its PIs; with
-- this, a PI Claude already read is answered from the cache and costs nothing. Nothing else changes. Until you run
-- it, everything works; every reading is just paid again. Deploy the updated claude-reader function too.

begin;
-- reader_cache: Claude's answer for a document, kept 14 days so the same document read again (the request page opened
--   again, the same PDF on another request) costs nothing. Keyed by a SHA-256 of the instructions, model and the
--   document as sent; no file name, request or person. Only the claude-reader Edge Function (service role) reads or
--   writes it; it removes answers older than 14 days each time it keeps a new one.
create table if not exists public.reader_cache (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  task text not null check (task in ('pi', 'kb_summary', 'kb_rates', 'kb_financing')),
  model text not null,
  result jsonb not null,
  at timestamptz not null default now()
);
create index if not exists reader_cache_at_idx on public.reader_cache (at);
alter table public.reader_cache enable row level security;
revoke all on public.reader_cache from public, anon, authenticated;
grant select, insert, update, delete on public.reader_cache to service_role;
commit;

select count(*) as answers_kept from public.reader_cache;
