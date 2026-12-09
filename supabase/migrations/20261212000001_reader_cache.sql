-- Claude reader cache (Kumar, 10 Dec 2026): Claude's answer for a document kept 14 days, so re-reading the same
-- document costs nothing. Service role only.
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
