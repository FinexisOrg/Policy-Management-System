-- UPGRADE for a project that already ran 1zc-upgrade.sql.
-- Paste the whole file into SQL Editor and Run once. Deletes nothing you have. Safe to run again.
--
-- What it adds (Kumar, 9 Dec 2026): Admin > Document reader. One setting for everyone: the current reader (in the
-- browser) or Claude, which reads every PI and Knowledge Bank document through the claude-reader Edge Function.
-- It starts on the current reader. Deploy the claude-reader function (README, 6f) before switching to Claude.

begin;
-- Document reader: Claude or the current reader, one setting for everyone (Kumar, 9 Dec 2026: "changing to claude
-- means that claude is used automatically for every reading for every user on the webpage and vice versa").
--
-- reader_settings: the one site-wide choice ('current' = pdf.js, OCR and the reading rules in the browser;
--   'claude' = the claude-reader Edge Function sends the document to Anthropic's API), the Claude model and a monthly
--   spending limit. Everyone signed in can ask which reader is on (reader_mode); only an admin can change it.
-- reader_keys: the Claude Console API keys, encrypted by the Edge Function. Nobody signed in can read this table,
--   not even an admin: only the Edge Function (service role) uses it. Admins see the last 4 characters.
-- reader_usage: one row per document Claude read (who, what, model, tokens, cost, ok or the error). No document
--   contents are kept.

create table if not exists public.reader_settings (
  id boolean primary key default true check (id),
  mode text not null default 'current' check (mode in ('current', 'claude')),
  model text not null default 'claude-sonnet-5-5' check (model in ('claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5')),
  monthly_limit_usd numeric(10, 2) not null default 50 check (monthly_limit_usd >= 0 and monthly_limit_usd <= 100000),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.reader_settings (id) values (true) on conflict (id) do nothing;
alter table public.reader_settings enable row level security;
revoke all on public.reader_settings from public, anon, authenticated;
grant select, insert, update, delete on public.reader_settings to service_role;

create table if not exists public.reader_keys (
  slot text primary key check (slot in ('main', 'second')),
  cipher text not null,
  iv text not null,
  last4 text not null,
  saved_by uuid references public.profiles (id) on delete set null,
  saved_at timestamptz not null default now(),
  test_ok boolean,
  test_at timestamptz,
  test_note text
);
alter table public.reader_keys enable row level security;
revoke all on public.reader_keys from public, anon, authenticated;
grant select, insert, update, delete on public.reader_keys to service_role;

create table if not exists public.reader_usage (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid references public.profiles (id) on delete set null,
  task text not null check (task in ('pi', 'kb_summary', 'kb_rates', 'kb_financing', 'test')),
  file_name text,
  model text,
  key_slot text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_usd numeric(12, 6) not null default 0,
  ok boolean not null default true,
  error text
);
create index if not exists reader_usage_at_idx on public.reader_usage (at desc);
alter table public.reader_usage enable row level security;
revoke all on public.reader_usage from public, anon, authenticated;
grant select, insert, update, delete on public.reader_usage to service_role;
grant usage on sequence public.reader_usage_id_seq to service_role;

-- Which reader is on, for every signed-in user's browser.
create or replace function public.reader_mode()
returns text language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null then 'current' else coalesce((select mode from public.reader_settings where id), 'current') end;
$$;
revoke execute on function public.reader_mode() from public, anon;
grant execute on function public.reader_mode() to authenticated;

-- Who may have documents read by Claude: the people who read PIs and Knowledge Bank documents (ops, BSD) and admins
-- (for the connection test). Used by the Edge Function, with the caller's own token.
create or replace function public.reader_can_use()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_role('ops') or public.is_role('bsd') or public.is_role('admin');
$$;
revoke execute on function public.reader_can_use() from public, anon;
grant execute on function public.reader_can_use() to authenticated;

-- Admin: change the reader, model and monthly limit.
create or replace function public.reader_save_settings(p_mode text, p_model text, p_limit numeric)
returns void language plpgsql security definer set search_path = public as $$
declare old public.reader_settings;
begin
  if not public.has_role('admin') then raise exception 'Only an admin can change the document reader'; end if;
  if p_mode not in ('current', 'claude') then raise exception 'Choose Current reader or Claude'; end if;
  if p_model not in ('claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5') then raise exception 'Choose a Claude model'; end if;
  if p_limit is null or p_limit < 0 or p_limit > 100000 then raise exception 'The monthly limit must be between 0 and 100,000 US dollars'; end if;
  if p_mode = 'claude' and not exists (select 1 from public.reader_keys) then
    raise exception 'Save a Claude API key before switching to Claude';
  end if;
  select * into old from public.reader_settings where id for update;
  update public.reader_settings set mode = p_mode, model = p_model, monthly_limit_usd = round(p_limit, 2),
    updated_by = auth.uid(), updated_at = now() where id;
  perform public.log_event('reader.updated', 'reader_settings', null,
    jsonb_build_object('mode', p_mode, 'model', p_model, 'monthly_limit_usd', round(p_limit, 2), 'was_mode', old.mode));
end $$;
revoke execute on function public.reader_save_settings(text, text, numeric) from public, anon;
grant execute on function public.reader_save_settings(text, text, numeric) to authenticated;

-- Admin: the audit entry for a key saved, replaced or removed (the Edge Function stores the key itself).
-- Removing the last key switches the reader back to the current reader, so nobody is left without one.
create or replace function public.reader_log_key(p_slot text, p_action text, p_last4 text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role('admin') then raise exception 'Only an admin can change API keys'; end if;
  if p_slot not in ('main', 'second') or p_action not in ('saved', 'removed') then raise exception 'Unknown key change'; end if;
  if p_action = 'removed' and not exists (select 1 from public.reader_keys) then
    update public.reader_settings set mode = 'current', updated_by = auth.uid(), updated_at = now() where id and mode = 'claude';
  end if;
  perform public.log_event('reader.key_' || p_action, 'reader_keys', p_slot,
    jsonb_build_object('slot', p_slot, 'last4', left(coalesce(p_last4, ''), 4)));
end $$;
revoke execute on function public.reader_log_key(text, text, text) from public, anon;
grant execute on function public.reader_log_key(text, text, text) to authenticated;

-- Admin: everything the Document reader page shows. Never the keys themselves.
create or replace function public.reader_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s public.reader_settings; month_start timestamptz := date_trunc('month', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore';
begin
  if not public.has_role('admin') then raise exception 'Only an admin can see the document reader settings'; end if;
  select * into s from public.reader_settings where id;
  return jsonb_build_object(
    'mode', coalesce(s.mode, 'current'), 'model', coalesce(s.model, 'claude-sonnet-5-5'),
    'monthly_limit_usd', coalesce(s.monthly_limit_usd, 50), 'updated_at', s.updated_at,
    'updated_by', (select nullif(full_name, '') from public.profiles where id = s.updated_by),
    'keys', coalesce((select jsonb_agg(jsonb_build_object('slot', k.slot, 'last4', k.last4, 'saved_at', k.saved_at,
        'saved_by', (select nullif(full_name, '') from public.profiles where id = k.saved_by),
        'test_ok', k.test_ok, 'test_at', k.test_at, 'test_note', k.test_note) order by k.slot) from public.reader_keys k), '[]'),
    'month_docs', (select count(*) from public.reader_usage where at >= month_start and task <> 'test' and ok),
    'month_pi', (select count(*) from public.reader_usage where at >= month_start and task = 'pi' and ok),
    'month_kb', (select count(*) from public.reader_usage where at >= month_start and task like 'kb_%' and ok),
    'month_spent', (select coalesce(sum(cost_usd), 0) from public.reader_usage where at >= month_start),
    'errors_7d', (select count(*) from public.reader_usage where at >= now() - interval '7 days' and not ok),
    'last', (select jsonb_build_object('at', u.at, 'task', u.task, 'file_name', u.file_name, 'ok', u.ok, 'error', u.error)
               from public.reader_usage u where u.task <> 'test' order by u.at desc limit 1)
  );
end $$;
revoke execute on function public.reader_status() from public, anon;
grant execute on function public.reader_status() to authenticated;

-- For the Edge Function (service role only): spent this calendar month (Singapore time), for the monthly limit.
create or replace function public.reader_month_spent()
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(cost_usd), 0) from public.reader_usage
   where at >= date_trunc('month', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore';
$$;
revoke execute on function public.reader_month_spent() from public, anon, authenticated;
grant execute on function public.reader_month_spent() to service_role;

commit;
