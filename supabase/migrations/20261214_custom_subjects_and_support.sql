-- Additive, zero-downtime migration for per-profile custom subjects,
-- flexible grading split-ups, and student support queries.
-- Safe on live production database: zero table rewrites or row locks.

-- 1. Per-profile subjects table (lazy-materialized on first customization)
CREATE TABLE IF NOT EXISTS public.profile_subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  code text NOT NULL,
  short_name text NOT NULL,
  full_name text NOT NULL,
  trimester int NOT NULL CHECK (trimester BETWEEN 1 AND 12),
  sort_order int NOT NULL DEFAULT 0,
  color_hex text,
  split_up jsonb NOT NULL,
  is_archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (profile_id, code)
);

CREATE INDEX IF NOT EXISTS profile_subjects_profile_trim_sort_idx
  ON public.profile_subjects(profile_id, trimester, sort_order);

ALTER TABLE public.profile_subjects ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.profile_subjects FROM public, anon, authenticated;
GRANT ALL ON public.profile_subjects TO service_role;

-- 2. Lazy clone-on-first-customization RPC (atomic advisory lock per profile)
CREATE OR REPLACE FUNCTION public.ensure_profile_subjects(p_profile_id uuid)
RETURNS SETOF public.profile_subjects
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_base_split_up jsonb := '[
    {"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#A78BFA"},
    {"key":"cia2","label":"CIA 2 (Mid Sem)","shortLabel":"CIA2","group":"internal","maxRaw":25,"weight":25,"color":"#34D399"},
    {"key":"class_participation","label":"Class Participation","shortLabel":"CP","group":"internal","maxRaw":15,"weight":15,"color":"#FBBF24"},
    {"key":"cia3","label":"CIA 3","shortLabel":"CIA3","group":"internal","maxRaw":15,"weight":15,"color":"#F87171"},
    {"key":"end_sem","label":"End Sem","shortLabel":"END","group":"end","maxRaw":30,"weight":30,"color":"#FB923C"}
  ]'::jsonb;
  v_mcq_split_up jsonb := '[
    {"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#A78BFA"},
    {"key":"cia2","label":"CIA 2 (Mid Sem)","shortLabel":"CIA2","group":"internal","maxRaw":25,"weight":25,"color":"#34D399"},
    {"key":"class_participation","label":"Class Participation","shortLabel":"CP","group":"internal","maxRaw":15,"weight":15,"color":"#FBBF24","subItems":{"count":5,"maxEach":15,"mode":"avg","labelPrefix":"Q","keyPrefix":"mcq"}},
    {"key":"cia3","label":"CIA 3","shortLabel":"CIA3","group":"internal","maxRaw":15,"weight":15,"color":"#F87171"},
    {"key":"end_sem","label":"End Sem","shortLabel":"END","group":"end","maxRaw":30,"weight":30,"color":"#FB923C"}
  ]'::jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text));

  IF NOT EXISTS (
    SELECT 1 FROM public.profile_subjects WHERE profile_id = p_profile_id
  ) THEN
    INSERT INTO public.profile_subjects (
      profile_id, code, short_name, full_name, trimester, sort_order, color_hex, split_up
    )
    SELECT
      p_profile_id,
      s.code,
      s.short_name,
      s.full_name,
      s.trimester,
      s.sort_order,
      CASE s.code
        WHEN 'MBA131' THEN '#60A5FA'
        WHEN 'MBA132' THEN '#C084FC'
        WHEN 'MBA133' THEN '#F472B6'
        WHEN 'MBA134' THEN '#2DD4BF'
        WHEN 'MBA135' THEN '#FBBF24'
        WHEN 'MBA136' THEN '#4ADE80'
        WHEN 'MBA231' THEN '#FB923C'
        WHEN 'MBA232' THEN '#38BDF8'
        WHEN 'MBA234' THEN '#F87171'
        WHEN 'MBA235' THEN '#A3E635'
        WHEN 'MBA236' THEN '#818CF8'
        WHEN 'MBA238' THEN '#22D3EE'
        ELSE NULL
      END,
      CASE
        WHEN s.code IN ('MBA134', 'MBA236') THEN v_mcq_split_up
        ELSE v_base_split_up
      END
    FROM public.subjects s
    ORDER BY s.trimester, s.sort_order
    ON CONFLICT (profile_id, code) DO NOTHING;
  END IF;

  RETURN QUERY
  SELECT ps.*
  FROM public.profile_subjects ps
  WHERE ps.profile_id = p_profile_id
  ORDER BY ps.trimester, ps.sort_order, ps.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_profile_subjects(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_profile_subjects(uuid) TO service_role;

-- 3. Transactional subject update + optional code rename across marks
CREATE OR REPLACE FUNCTION public.rename_profile_subject(
  p_profile_id uuid,
  p_old_code text,
  p_new_code text,
  p_short_name text,
  p_full_name text,
  p_trimester int,
  p_color_hex text,
  p_split_up jsonb
)
RETURNS SETOF public.profile_subjects
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_updated public.profile_subjects%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text));

  UPDATE public.profile_subjects
  SET
    code = p_new_code,
    short_name = p_short_name,
    full_name = p_full_name,
    trimester = p_trimester,
    color_hex = p_color_hex,
    split_up = p_split_up,
    updated_at = now()
  WHERE profile_id = p_profile_id
    AND code = p_old_code
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_old_code <> p_new_code THEN
    -- Clear any orphaned marks row at target code only if source code has marks
    IF EXISTS (
      SELECT 1 FROM public.marks
      WHERE profile_id = p_profile_id AND subject_code = p_old_code
    ) THEN
      DELETE FROM public.marks
      WHERE profile_id = p_profile_id AND subject_code = p_new_code;
    END IF;

    UPDATE public.marks
    SET subject_code = p_new_code, updated_at = now()
    WHERE profile_id = p_profile_id
      AND subject_code = p_old_code;
  END IF;

  RETURN NEXT v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.rename_profile_subject(uuid, text, text, text, text, int, text, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rename_profile_subject(uuid, text, text, text, text, int, text, jsonb) TO service_role;

-- 4. Relax rigid marks constraints to support custom subject codes, weights, and custom components
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_subject_code_fkey;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_cia1_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_cia2_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_cp_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_cia3_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_end_sem_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_mcq1_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_mcq2_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_mcq3_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_mcq4_range;
ALTER TABLE public.marks DROP CONSTRAINT IF EXISTS marks_mcq5_range;

ALTER TABLE public.marks
  ADD COLUMN IF NOT EXISTS custom_marks jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
DECLARE
  v_col text;
  v_con text;
  v_cols text[] := ARRAY[
    'cia1', 'cia2', 'class_participation', 'cia3', 'end_sem',
    'mcq1', 'mcq2', 'mcq3', 'mcq4', 'mcq5'
  ];
  v_cons text[] := ARRAY[
    'marks_cia1_sanity', 'marks_cia2_sanity', 'marks_cp_sanity', 'marks_cia3_sanity', 'marks_end_sem_sanity',
    'marks_mcq1_sanity', 'marks_mcq2_sanity', 'marks_mcq3_sanity', 'marks_mcq4_sanity', 'marks_mcq5_sanity'
  ];
  i int;
BEGIN
  FOR i IN 1..array_length(v_cols, 1) LOOP
    v_col := v_cols[i];
    v_con := v_cons[i];
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = v_con) THEN
      EXECUTE format(
        'ALTER TABLE public.marks ADD CONSTRAINT %I CHECK (%I IS NULL OR (%I >= 0 AND %I <= 1000)) NOT VALID',
        v_con, v_col, v_col, v_col
      );
      EXECUTE format('ALTER TABLE public.marks VALIDATE CONSTRAINT %I', v_con);
    END IF;
  END LOOP;
END $$;

-- 5. Support queries table (service_role only)
CREATE TABLE IF NOT EXISTS public.support_queries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  device_id uuid,
  sender_name text,
  sender_email text NOT NULL,
  reg_no text,
  category text NOT NULL CHECK (category IN ('bug', 'sync_recovery', 'feature', 'grading', 'other')),
  subject text NOT NULL,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
  admin_notes text,
  resolved_at timestamptz,
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS support_queries_status_created_idx
  ON public.support_queries(status, created_at DESC);

CREATE INDEX IF NOT EXISTS support_queries_profile_id_idx
  ON public.support_queries(profile_id)
  WHERE profile_id IS NOT NULL;

ALTER TABLE public.support_queries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.support_queries FROM public, anon, authenticated;
GRANT ALL ON public.support_queries TO service_role;
