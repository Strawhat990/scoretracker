-- ============================================================
-- MBA Grade Tracker — Supabase Schema
-- Device-based, account-less auth with 6-digit cross-device sync
-- ============================================================

-- 1. PROFILES
-- A profile represents one "dataset" of marks. Multiple devices can
-- point at the same profile once they've been linked via a sync code.
create table if not exists profiles (
  id uuid primary key default gen_random_uuid(),
  created_date date not null default current_date,
  created_time varchar(5) not null default to_char(now(), 'HH24:MI'),
  name text,
  reg_no text
);

-- 2. DEVICES
-- Every browser/device that opens the app gets a row here the first
-- time it loads, generated from a locally-stored device id (uuid).
create table if not exists devices (
  device_id uuid primary key,
  profile_id uuid not null references profiles(id) on delete cascade,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists devices_profile_id_idx on devices(profile_id);

-- 3. SYNC CODES
-- Short-lived 6-digit codes used to link a second device to an
-- existing profile. Codes expire after 10 minutes and are single-use.
create table if not exists sync_codes (
  code text primary key check (char_length(code) = 6),
  profile_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  used_at timestamptz
);

create index if not exists sync_codes_profile_id_idx on sync_codes(profile_id);

-- 4. SUBJECTS
-- Subjects table holds all trimesters. `trimester` column distinguishes them
-- so a single query can fetch subjects per trimester without separate tables.
create table if not exists subjects (
  code text primary key,           -- e.g. 'MBA131'
  short_name text not null,        -- e.g. 'A/C'
  full_name text not null,         -- e.g. 'Financial Accounting for Managers'
  sort_order int not null default 0,
  trimester int not null default 1 -- 1 = Trimester 1, 2 = Trimester 2, etc.
);

-- Add trimester column if upgrading an existing DB (idempotent)
alter table subjects add column if not exists trimester int not null default 1;

-- Trimester 1 subjects
insert into subjects (code, short_name, full_name, sort_order, trimester) values
  ('MBA131', 'A/C',  'Financial Accounting for Managers',        1, 1),
  ('MBA132', 'ME',   'Managerial Economics',                     2, 1),
  ('MBA133', 'MM',   'Marketing Management',                     3, 1),
  ('MBA134', 'SFB',  'Statistics for Business',                  4, 1),
  ('MBA135', 'OB',   'Organizational Behaviour',                 5, 1),
  ('MBA136', 'MDBS', 'Management of Digital Business Systems',   6, 1)
on conflict (code) do update set trimester = excluded.trimester;

-- Trimester 2 subjects
insert into subjects (code, short_name, full_name, sort_order, trimester) values
  ('MBA231', 'AMM',   'Advanced Marketing Management',                  1, 2),
  ('MBA232', 'MHR',   'Management of Human Resources',                  2, 2),
  ('MBA234', 'FM',    'Financial Management',                            3, 2),
  ('MBA235', 'OM',    'Operations Management',                           4, 2),
  ('MBA236', 'BA&AI', 'Business Analytics and Artificial Intelligence',  5, 2),
  ('MBA238', 'MS',    'Management Science',                              6, 2)
on conflict (code) do update set trimester = excluded.trimester;

-- 5. MARKS
-- One row per (profile, subject). Raw inputs are stored; totals are
-- computed application-side (see lib/grading.ts) so the scaling rule
-- (End Sem /50 -> /30) lives in one place and is easy to audit/change.
create table if not exists marks (
  profile_id uuid not null references profiles(id) on delete cascade,
  subject_code text not null references subjects(code) on delete cascade,
  cia1 numeric(4,1),              -- out of 15
  cia2 numeric(4,1),              -- out of 25 (mid sem)
  class_participation numeric(4,1), -- out of 15
  mcq1 numeric(4,1),              -- Optional MCQ inputs for specific subjects
  mcq2 numeric(4,1),
  mcq3 numeric(4,1),
  mcq4 numeric(4,1),
  mcq5 numeric(4,1),
  cia3 numeric(4,1),              -- out of 15
  end_sem numeric(4,1),           -- out of 30 (entered directly)
  updated_at timestamptz not null default now(),
  primary key (profile_id, subject_code)
);

-- 6. EXTRA MARKS
-- Non-subject marks (e.g. Mentoring, AIM) that don't follow the
-- standard CIA/End-Sem structure. Just a single marks value per type.
create table if not exists extra_marks (
  profile_id uuid not null references profiles(id) on delete cascade,
  type text not null,                 -- e.g. 'mentoring', 'aim', 'mentoring_t2', 'scp'
  marks numeric(5,1),                 -- final marks
  updated_at timestamptz not null default now(),
  primary key (profile_id, type)
);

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
alter table marks enable row level security;
alter table extra_marks enable row level security;

drop policy if exists "anon full access - profiles" on profiles;
drop policy if exists "anon full access - devices" on devices;
drop policy if exists "anon full access - sync_codes" on sync_codes;
drop policy if exists "anon read - subjects" on subjects;
drop policy if exists "anon full access - marks" on marks;
drop policy if exists "anon full access - extra_marks" on extra_marks;

revoke all on public.profiles from anon, authenticated;
revoke all on public.devices from anon, authenticated;
revoke all on public.sync_codes from anon, authenticated;
revoke all on public.subjects from anon, authenticated;
revoke all on public.marks from anon, authenticated;
revoke all on public.extra_marks from anon, authenticated;
