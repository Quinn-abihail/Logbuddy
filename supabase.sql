-- LogBuddy cloud storage. Paste this into Supabase → SQL Editor → New query, then click Run.
-- Each user gets one row holding their whole logbook. Row Level Security means a
-- logged-in user can only ever see or change their own row.

create table if not exists public.logbooks (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.logbooks enable row level security;

drop policy if exists "Read own logbook"   on public.logbooks;
drop policy if exists "Create own logbook" on public.logbooks;
drop policy if exists "Update own logbook" on public.logbooks;
drop policy if exists "Delete own logbook" on public.logbooks;

create policy "Read own logbook"   on public.logbooks for select to authenticated using (auth.uid() = user_id);
create policy "Create own logbook" on public.logbooks for insert to authenticated with check (auth.uid() = user_id);
create policy "Update own logbook" on public.logbooks for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Delete own logbook" on public.logbooks for delete to authenticated using (auth.uid() = user_id);

grant select, insert, update, delete on public.logbooks to authenticated;
revoke all on public.logbooks from anon;
