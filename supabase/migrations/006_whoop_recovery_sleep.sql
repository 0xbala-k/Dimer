-- supabase/migrations/006_whoop_recovery_sleep.sql
--
-- Whoop recovery (one row per cycle) and sleeps (one row per sleep, naps
-- included), synced alongside whoop_cycles. Columns follow Whoop's v2 API
-- names. Scores are null until Whoop has scored the record.
--
-- Rows cascade-delete with their users row and are re-synced from Whoop, so
-- merge_anonymous_account (002, 004) needs no change, as with 003.

create table whoop_recovery (
  user_id            uuid not null references users(id) on delete cascade,
  cycle_id           bigint not null,      -- Whoop's cycle id
  sleep_id           uuid,                 -- the sleep this recovery is based on
  score_state        text not null,        -- SCORED | PENDING_SCORE | UNSCORABLE
  recovery_score     numeric,              -- 0-100
  resting_heart_rate numeric,
  hrv_rmssd_milli    numeric,
  spo2_percentage    numeric,              -- Whoop 4.0+
  skin_temp_celsius  numeric,              -- Whoop 4.0+
  updated_at         timestamptz default now(),
  primary key (user_id, cycle_id)
);

create table whoop_sleep (
  user_id                      uuid not null references users(id) on delete cascade,
  sleep_id                     uuid not null,
  cycle_id                     bigint not null,
  start                        timestamptz not null,
  "end"                        timestamptz not null,
  tz_offset                    text,           -- Whoop's timezone_offset, e.g. "-08:00"
  nap                          boolean not null,
  score_state                  text not null,  -- SCORED | PENDING_SCORE | UNSCORABLE
  sleep_performance_percentage numeric,        -- asleep / needed, 0-100
  sleep_efficiency_percentage  numeric,        -- asleep / in bed, 0-100
  sleep_consistency_percentage numeric,
  respiratory_rate             numeric,
  in_bed_milli                 bigint,
  asleep_milli                 bigint,         -- light + slow wave + REM
  sleep_needed_milli           bigint,         -- baseline + debt + strain + nap credit
  updated_at                   timestamptz default now(),
  primary key (user_id, sleep_id)
);

create index on whoop_sleep(user_id, cycle_id);
create index on whoop_sleep(user_id, start);

-- RLS
alter table whoop_recovery enable row level security;
alter table whoop_sleep enable row level security;

create policy whoop_recovery_owner on whoop_recovery
  for all using (auth.uid() = user_id);

create policy whoop_sleep_owner on whoop_sleep
  for all using (auth.uid() = user_id);
