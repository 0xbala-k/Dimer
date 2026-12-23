-- supabase/migrations/005_keepalive.sql
--
-- One row that the scheduled keep-alive (.github/workflows/supabase-keepalive.yml)
-- updates, so the free-tier project sees real database writes. The old ping
-- read food_logs with the public key, which RLS answers with zero rows, and
-- the project was paused on 2026-12-15 anyway.
--
-- Anyone holding the public key can call keepalive(). All it can do is bump
-- this one row.

create table keepalive (
  id        smallint primary key default 1 check (id = 1),
  pinged_at timestamptz not null default now(),
  pings     bigint not null default 0
);

insert into keepalive (id) values (1);

alter table keepalive enable row level security;

-- Readable so the workflow can check that the write landed. There is no write
-- policy: only keepalive() can change the row.
create policy keepalive_read on keepalive
  for select using (true);

revoke all on table keepalive from anon, authenticated;
grant select on table keepalive to anon, authenticated;

create function public.keepalive()
returns bigint
language sql
security definer
set search_path = ''
as $$
  insert into public.keepalive as k (id, pinged_at, pings) values (1, now(), 1)
  on conflict (id) do update set pinged_at = now(), pings = k.pings + 1
  returning pings;
$$;

revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated;
