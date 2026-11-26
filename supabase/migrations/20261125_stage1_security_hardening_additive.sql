-- Stage 1: Zero-downtime additive security migration
-- Preserves 100% compatibility with live client until BFF + RLS lockdown (Stage 2)

alter table public.profiles
  add column if not exists recovery_pin_hash text,
  add column if not exists recovery_key_hash text,
  add column if not exists updated_at timestamptz not null default now();

alter table public.devices
  add column if not exists secret_hash text,
  add column if not exists claimed_at timestamptz,
  add column if not exists revoked_at timestamptz;

alter table public.sync_codes
  add column if not exists code_hash text,
  add column if not exists failed_attempts int not null default 0;

create index if not exists sync_codes_code_hash_idx
  on public.sync_codes(code_hash)
  where code_hash is not null;

-- Private audit trail table (RLS enabled, no anon/authenticated policies)
create table if not exists public.security_events (
  id bigserial primary key,
  event_type text not null,
  profile_id uuid references public.profiles(id) on delete set null,
  device_id uuid references public.devices(device_id) on delete set null,
  ip_hash text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists security_events_created_at_idx on public.security_events(created_at desc);
create index if not exists security_events_profile_id_idx on public.security_events(profile_id);
alter table public.security_events enable row level security;

-- Private rate limiting table (RLS enabled, no anon/authenticated policies)
create table if not exists public.rate_limits (
  key text primary key,
  count int not null default 0,
  window_start timestamptz not null default now()
);
alter table public.rate_limits enable row level security;

-- Safe numeric range constraints (preserving historical end_sem <= 50 rows)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'marks_cia1_range') then
    alter table public.marks add constraint marks_cia1_range check (cia1 is null or (cia1 >= 0 and cia1 <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_cia2_range') then
    alter table public.marks add constraint marks_cia2_range check (cia2 is null or (cia2 >= 0 and cia2 <= 25));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_cp_range') then
    alter table public.marks add constraint marks_cp_range check (class_participation is null or (class_participation >= 0 and class_participation <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_cia3_range') then
    alter table public.marks add constraint marks_cia3_range check (cia3 is null or (cia3 >= 0 and cia3 <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_end_sem_range') then
    alter table public.marks add constraint marks_end_sem_range check (end_sem is null or (end_sem >= 0 and end_sem <= 50));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_mcq1_range') then
    alter table public.marks add constraint marks_mcq1_range check (mcq1 is null or (mcq1 >= 0 and mcq1 <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_mcq2_range') then
    alter table public.marks add constraint marks_mcq2_range check (mcq2 is null or (mcq2 >= 0 and mcq2 <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_mcq3_range') then
    alter table public.marks add constraint marks_mcq3_range check (mcq3 is null or (mcq3 >= 0 and mcq3 <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_mcq4_range') then
    alter table public.marks add constraint marks_mcq4_range check (mcq4 is null or (mcq4 >= 0 and mcq4 <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'marks_mcq5_range') then
    alter table public.marks add constraint marks_mcq5_range check (mcq5 is null or (mcq5 >= 0 and mcq5 <= 15));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'extra_marks_range') then
    alter table public.extra_marks add constraint extra_marks_range check (marks is null or (marks >= 0 and marks <= 100));
  end if;
end $$;

alter function public.create_sync_code(uuid) set search_path = public, pg_temp;
alter function public.redeem_sync_code(text, uuid) set search_path = public, pg_temp;

create or replace function public.consume_rate_limit(
  p_key text,
  p_max int,
  p_window_seconds int
)
returns table(allowed boolean, remaining int, retry_after_seconds int)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_row public.rate_limits%rowtype;
  v_elapsed int;
begin
  insert into public.rate_limits (key, count, window_start)
  values (p_key, 1, v_now)
  on conflict (key) do update
    set
      count = case
        when extract(epoch from (v_now - rate_limits.window_start)) >= p_window_seconds then 1
        else rate_limits.count + 1
      end,
      window_start = case
        when extract(epoch from (v_now - rate_limits.window_start)) >= p_window_seconds then v_now
        else rate_limits.window_start
      end
  returning * into v_row;

  v_elapsed := greatest(0, floor(extract(epoch from (v_now - v_row.window_start)))::int);

  if v_row.count > p_max then
    return query select false, 0, greatest(1, p_window_seconds - v_elapsed);
  else
    return query select true, greatest(0, p_max - v_row.count), 0;
  end if;
end;
$$;

revoke all on function public.consume_rate_limit(text, int, int) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, int, int) to service_role;
