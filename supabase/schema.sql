-- ============================================================
-- MBA Grade Tracker — Consolidated Supabase Schema
-- Device-based, account-less auth with 6-digit cross-device sync,
-- per-profile custom subjects, support queries, and zero-anon RLS.
-- ============================================================

-- 1. PROFILES
create table if not exists profiles (
  id uuid primary key default gen_random_uuid(),
  created_date date not null default current_date,
  created_time varchar(5) not null default to_char(now(), 'HH24:MI'),
  name text,
  reg_no text,
  recovery_pin_hash text,
  recovery_pin_failed_attempts int not null default 0,
  recovery_pin_locked_at timestamptz,
  recovery_key_hash text,
  has_custom_subjects boolean not null default false,
  updated_at timestamptz not null default now()
);

create index if not exists profiles_recovery_key_hash_idx
  on profiles(recovery_key_hash)
  where recovery_key_hash is not null;

create index if not exists profiles_reg_no_lower_idx
  on profiles(lower(btrim(reg_no)))
  where recovery_pin_hash is not null and reg_no is not null;

create index if not exists profiles_reg_no_canon_idx
  on profiles(lower(btrim(reg_no)))
  where reg_no is not null;

create index if not exists profiles_updated_at_idx
  on profiles(updated_at desc);

-- 2. DEVICES
create table if not exists devices (
  device_id uuid primary key,
  profile_id uuid not null references profiles(id) on delete cascade,
  secret_hash text,
  claimed_at timestamptz,
  revoked_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists devices_profile_id_idx on devices(profile_id);
create index if not exists devices_profile_active_idx on devices(profile_id) where revoked_at is null;
create index if not exists devices_last_seen_at_idx on devices(last_seen_at desc);

-- 3. SYNC CODES
create table if not exists sync_codes (
  code text primary key check (char_length(code) = 6),
  code_hash text,
  failed_attempts int not null default 0,
  profile_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  used_at timestamptz
);

create index if not exists sync_codes_profile_id_idx on sync_codes(profile_id);
create unique index if not exists sync_codes_active_code_hash_uidx
  on sync_codes(code_hash)
  where used_at is null and code_hash is not null;
create index if not exists sync_codes_expires_at_idx on sync_codes(expires_at);

-- 4. SUBJECTS (default curriculum seeds)
create table if not exists subjects (
  code text primary key,
  short_name text not null,
  full_name text not null,
  sort_order int not null default 0,
  trimester int not null default 1
);

alter table subjects add column if not exists trimester int not null default 1;

insert into subjects (code, short_name, full_name, sort_order, trimester) values
  ('MBA131', 'A/C',  'Financial Accounting for Managers',        1, 1),
  ('MBA132', 'ME',   'Managerial Economics',                     2, 1),
  ('MBA133', 'MM',   'Marketing Management',                     3, 1),
  ('MBA134', 'SFB',  'Statistics for Business',                  4, 1),
  ('MBA135', 'OB',   'Organizational Behaviour',                 5, 1),
  ('MBA136', 'MDBS', 'Management of Digital Business Systems',   6, 1)
on conflict (code) do update set trimester = excluded.trimester;

insert into subjects (code, short_name, full_name, sort_order, trimester) values
  ('MBA231', 'AMM',   'Advanced Marketing Management',                  1, 2),
  ('MBA232', 'MHR',   'Management of Human Resources',                  2, 2),
  ('MBA234', 'FM',    'Financial Management',                            3, 2),
  ('MBA235', 'OM',    'Operations Management',                           4, 2),
  ('MBA236', 'BA&AI', 'Business Analytics and Artificial Intelligence',  5, 2),
  ('MBA238', 'MS',    'Management Science',                              6, 2)
on conflict (code) do update set trimester = excluded.trimester;

-- 5. PROFILE SUBJECTS (lazy-materialized per-profile curriculum)
create table if not exists profile_subjects (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  code text not null,
  short_name text not null,
  full_name text not null,
  trimester int not null check (trimester between 1 and 12),
  sort_order int not null default 0,
  color_hex text,
  split_up jsonb not null check (jsonb_typeof(split_up) = 'array'),
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (profile_id, code)
);

create index if not exists profile_subjects_profile_trim_sort_idx
  on profile_subjects(profile_id, trimester, sort_order);
create unique index if not exists profile_subjects_profile_code_lower_uidx
  on profile_subjects(profile_id, lower(code));

-- 6. MARKS
create table if not exists marks (
  profile_id uuid not null references profiles(id) on delete cascade,
  subject_code text not null,
  cia1 numeric(5,2) check (cia1 is null or (cia1 >= 0 and cia1 <= 999)),
  cia2 numeric(5,2) check (cia2 is null or (cia2 >= 0 and cia2 <= 999)),
  class_participation numeric(5,2) check (class_participation is null or (class_participation >= 0 and class_participation <= 999)),
  mcq1 numeric(5,2) check (mcq1 is null or (mcq1 >= 0 and mcq1 <= 999)),
  mcq2 numeric(5,2) check (mcq2 is null or (mcq2 >= 0 and mcq2 <= 999)),
  mcq3 numeric(5,2) check (mcq3 is null or (mcq3 >= 0 and mcq3 <= 999)),
  mcq4 numeric(5,2) check (mcq4 is null or (mcq4 >= 0 and mcq4 <= 999)),
  mcq5 numeric(5,2) check (mcq5 is null or (mcq5 >= 0 and mcq5 <= 999)),
  cia3 numeric(5,2) check (cia3 is null or (cia3 >= 0 and cia3 <= 999)),
  end_sem numeric(5,2) check (end_sem is null or (end_sem >= 0 and end_sem <= 999)),
  custom_marks jsonb not null default '{}'::jsonb check (jsonb_typeof(custom_marks) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (profile_id, subject_code)
);

-- 7. EXTRA MARKS
create table if not exists extra_marks (
  profile_id uuid not null references profiles(id) on delete cascade,
  type text not null,
  marks numeric(5,2) check (marks is null or (marks >= 0 and marks <= 100)),
  updated_at timestamptz not null default now(),
  primary key (profile_id, type)
);

-- 8. SECURITY EVENTS, RATE LIMITS, ADMIN REVOKED TOKENS & SUPPORT QUERIES
create table if not exists security_events (
  id bigserial primary key,
  event_type text not null,
  profile_id uuid references profiles(id) on delete set null,
  device_id uuid references devices(device_id) on delete set null,
  ip_hash text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists security_events_created_at_idx on security_events(created_at desc);
create index if not exists security_events_profile_id_idx on security_events(profile_id);
create index if not exists security_events_device_id_idx on security_events(device_id) where device_id is not null;
create index if not exists security_events_event_type_created_idx on security_events(event_type, created_at desc);

create table if not exists rate_limits (
  key text primary key,
  count int not null default 0,
  window_start timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '2 hours')
);

create index if not exists rate_limits_expires_at_idx on rate_limits(expires_at);

create table if not exists admin_revoked_tokens (
  jti text primary key,
  expires_at timestamptz not null,
  revoked_at timestamptz not null default now()
);

create index if not exists admin_revoked_tokens_expires_at_idx on admin_revoked_tokens(expires_at);

create table if not exists support_queries (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references profiles(id) on delete set null,
  device_id uuid,
  sender_name text,
  sender_email text not null,
  reg_no text,
  category text not null check (category in ('bug', 'sync_recovery', 'feature', 'grading', 'other')),
  subject text not null,
  message text not null,
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved')),
  admin_notes text,
  resolved_at timestamptz,
  ip_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists support_queries_status_created_idx on support_queries(status, created_at desc);
create index if not exists support_queries_created_at_idx on support_queries(created_at desc);
create index if not exists support_queries_profile_id_idx on support_queries(profile_id) where profile_id is not null;

-- 9. AUTH IDENTITIES & SINGLE-USE OAUTH NONCES (optional Google sign-in)
create table if not exists auth_identities (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  provider text not null default 'google' check (provider in ('google')),
  provider_sub text not null check (char_length(provider_sub) between 1 and 255),
  email text check (email is null or char_length(email) <= 254),
  name text check (name is null or char_length(name) <= 120),
  created_at timestamptz not null default now(),
  last_login_at timestamptz not null default now(),
  unique (provider, provider_sub),
  unique (profile_id, provider)
);

create table if not exists oauth_used_nonces (
  jti text primary key check (char_length(jti) between 16 and 128),
  expires_at timestamptz not null,
  used_at timestamptz not null default now()
);

create index if not exists oauth_used_nonces_expires_at_idx on oauth_used_nonces(expires_at);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := greatest(now(), coalesce(new.updated_at, now()));
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;
grant execute on function public.set_updated_at() to service_role;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles for each row execute function public.set_updated_at();

drop trigger if exists marks_set_updated_at on public.marks;
create trigger marks_set_updated_at before update on public.marks for each row execute function public.set_updated_at();

drop trigger if exists extra_marks_set_updated_at on public.extra_marks;
create trigger extra_marks_set_updated_at before update on public.extra_marks for each row execute function public.set_updated_at();

drop trigger if exists profile_subjects_set_updated_at on public.profile_subjects;
create trigger profile_subjects_set_updated_at before update on public.profile_subjects for each row execute function public.set_updated_at();

-- ============================================================
-- Row Level Security (Zero-Anon BFF Lockdown)
-- All application reads/writes go through Next.js BFF API routes
-- using SUPABASE_SERVICE_ROLE_KEY. Direct anon/authenticated
-- client access is denied across every table.
-- ============================================================

alter table profiles enable row level security;
alter table devices enable row level security;
alter table sync_codes enable row level security;
alter table subjects enable row level security;
alter table profile_subjects enable row level security;
alter table marks enable row level security;
alter table extra_marks enable row level security;
alter table security_events enable row level security;
alter table rate_limits enable row level security;
alter table admin_revoked_tokens enable row level security;
alter table support_queries enable row level security;
alter table auth_identities enable row level security;
alter table oauth_used_nonces enable row level security;

drop policy if exists "anon full access - profiles" on profiles;
drop policy if exists "anon full access - devices" on devices;
drop policy if exists "anon full access - sync_codes" on sync_codes;
drop policy if exists "anon read - subjects" on subjects;
drop policy if exists "anon full access - marks" on marks;
drop policy if exists "anon full access - extra_marks" on extra_marks;

revoke all on public.profiles from public, anon, authenticated;
revoke all on public.devices from public, anon, authenticated;
revoke all on public.sync_codes from public, anon, authenticated;
revoke all on public.subjects from public, anon, authenticated;
revoke all on public.profile_subjects from public, anon, authenticated;
revoke all on public.marks from public, anon, authenticated;
revoke all on public.extra_marks from public, anon, authenticated;
revoke all on public.security_events from public, anon, authenticated;
revoke all on public.rate_limits from public, anon, authenticated;
revoke all on public.admin_revoked_tokens from public, anon, authenticated;
revoke all on public.support_queries from public, anon, authenticated;
revoke all on public.auth_identities from public, anon, authenticated;
revoke all on public.oauth_used_nonces from public, anon, authenticated;

grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
