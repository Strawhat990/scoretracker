-- Additive, zero-downtime flow hardening migration:
-- 1) Explicit profiles.has_custom_subjects flag (distinguishes uncustomized profiles from empty customized lists)
-- 2) Transactional ensure_profile_subjects flag update
-- 3) Atomic rename_profile_subject with optional p_sort_order / p_is_archived and unconditional target-code marks cleanup
-- 4) PostgREST schema cache reload notification

-- 1. Track explicit subject customization per profile
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS has_custom_subjects boolean NOT NULL DEFAULT false;

-- Backfill existing profiles that already materialized profile_subjects
UPDATE public.profiles p
SET has_custom_subjects = true
WHERE EXISTS (
  SELECT 1 FROM public.profile_subjects ps WHERE ps.profile_id = p.id
)
  AND NOT p.has_custom_subjects;

-- 2. Update ensure_profile_subjects to mark profiles.has_custom_subjects = true atomically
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

  UPDATE public.profiles
  SET has_custom_subjects = true
  WHERE id = p_profile_id;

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

-- 3. Replace rename_profile_subject with atomic sort_order/is_archived updates and unconditional target-code marks purge
DROP FUNCTION IF EXISTS public.rename_profile_subject(uuid, text, text, text, text, int, text, jsonb);

CREATE OR REPLACE FUNCTION public.rename_profile_subject(
  p_profile_id uuid,
  p_old_code text,
  p_new_code text,
  p_short_name text,
  p_full_name text,
  p_trimester int,
  p_color_hex text,
  p_split_up jsonb,
  p_sort_order int DEFAULT NULL,
  p_is_archived boolean DEFAULT NULL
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
    sort_order = COALESCE(p_sort_order, sort_order),
    is_archived = COALESCE(p_is_archived, is_archived),
    updated_at = now()
  WHERE profile_id = p_profile_id
    AND code = p_old_code
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_old_code <> p_new_code THEN
    DELETE FROM public.marks
    WHERE profile_id = p_profile_id
      AND subject_code = p_new_code;

    UPDATE public.marks
    SET subject_code = p_new_code, updated_at = now()
    WHERE profile_id = p_profile_id
      AND subject_code = p_old_code;
  END IF;

  RETURN NEXT v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.rename_profile_subject(uuid, text, text, text, text, int, text, jsonb, int, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rename_profile_subject(uuid, text, text, text, text, int, text, jsonb, int, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';
