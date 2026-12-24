-- supabase/migrations/007_whoop_digest.sql
--
-- Turns on the daily sleep and recovery email (supabase/functions/whoop-digest).
-- Applying this starts the schedule: set the function's secrets and deploy it
-- first. To stop the emails: select cron.unschedule('whoop-digest');

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Which days were already emailed. Only the service role (the function) uses
-- it: RLS is on with no policies, and clients have no grants.
create table whoop_digest_sent (
  user_id  uuid not null references users(id) on delete cascade,
  cycle_id bigint not null,
  sent_at  timestamptz not null default now(),
  primary key (user_id, cycle_id)
);

alter table whoop_digest_sent enable row level security;
revoke all on table whoop_digest_sent from anon, authenticated;
grant select, insert, update on table whoop_digest_sent to service_role;

-- A random secret that only the scheduled call knows. It is generated here,
-- so it never appears in this repo, and all it can do is trigger the email.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'whoop_digest_secret');

create function public.digest_secret_matches(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'whoop_digest_secret' and decrypted_secret = p_secret
  );
$$;

revoke all on function public.digest_secret_matches(text) from public, anon, authenticated;
grant execute on function public.digest_secret_matches(text) to service_role;

create function public.run_whoop_digest()
returns bigint
language sql
security definer
set search_path = ''
as $$
  select net.http_post(
    url := 'https://dxyutzlddddgzjfmuwel.supabase.co/functions/v1/whoop-digest',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-digest-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'whoop_digest_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$$;

revoke all on function public.run_whoop_digest() from public, anon, authenticated, service_role;

-- 05:23 UTC: 10:53 in India, 21:23 (22:23 in summer) in California.
select cron.schedule('whoop-digest', '23 5 * * *', 'select public.run_whoop_digest()');
