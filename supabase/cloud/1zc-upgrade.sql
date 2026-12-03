-- UPGRADE for a project that already ran 1zb-upgrade.sql.
-- Paste the whole file into SQL Editor and Run once. Deletes nothing you have. Safe to run again.
--
-- What it adds (Kumar, 3 Dec 2026): "Save draft" on the case preparation form. A draft is visible only to the
-- introducer who saved it (never ops, BSD or admin), is listed under New request > Your drafts, is removed when the
-- request is submitted, and is deleted automatically once it has not been saved for 30 days. Until you run it, the
-- Save draft button says the draft could not be saved; everything else works.

begin;
-- Save draft on the case preparation form (Kumar, 3 Dec 2026: "Yup i do want that").
--
-- A draft is the introducer's own unfinished form (client details included). Only that introducer can read, change or
-- delete it: ops, BSD and admins never see drafts, and a draft is not a request (no reference, not on any board).
-- Drafts not saved for 30 days are deleted (PDPA: client details are not kept longer than needed), each time anyone
-- saves or lists drafts. Submitting the form deletes its draft.

create table if not exists public.request_drafts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  request_type text not null default 'case_prep' check (request_type in ('pi', 'case_prep')),
  client_name text,
  form jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists request_drafts_owner_idx on public.request_drafts (owner_id, updated_at desc);
alter table public.request_drafts enable row level security;
revoke all on public.request_drafts from public, anon, authenticated;
grant select, delete on public.request_drafts to authenticated;
drop policy if exists request_drafts_own_read on public.request_drafts;
create policy request_drafts_own_read on public.request_drafts for select to authenticated
  using (owner_id = auth.uid() and public.has_role('introducer'));
drop policy if exists request_drafts_own_delete on public.request_drafts;
create policy request_drafts_own_delete on public.request_drafts for delete to authenticated
  using (owner_id = auth.uid() and public.has_role('introducer'));

create or replace function public.purge_old_drafts()
returns void language sql security definer set search_path = public as $$
  delete from public.request_drafts where updated_at < now() - interval '30 days';
$$;
revoke execute on function public.purge_old_drafts() from public, anon, authenticated;

-- Saves a new draft (p_id null) or updates the introducer's own one. Returns its id.
create or replace function public.save_draft(p_id uuid, p_type text, p_form jsonb, p_client_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare did uuid;
begin
  if not public.has_role('introducer') then raise exception 'Only introducers can save drafts'; end if;
  if coalesce(p_type, '') not in ('pi', 'case_prep') then raise exception 'Unknown request type'; end if;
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

-- The introducer's drafts, newest first (old ones are removed first).
create or replace function public.my_drafts()
returns setof public.request_drafts language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role('introducer') then return; end if;
  perform public.purge_old_drafts();
  return query select * from public.request_drafts where owner_id = auth.uid() order by updated_at desc;
end $$;
revoke execute on function public.my_drafts() from public, anon;
grant execute on function public.my_drafts() to authenticated;

commit;
