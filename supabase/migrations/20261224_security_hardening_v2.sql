-- ============================================================
-- MBA Grade Tracker — Security Hardening v2 (Additive, Idempotent)
-- 1) _fold_identifier(text): aligns SQL folding with JS canonicalFoldLower
--    (NFKC, control/zero-width/bidi strip, Turkish İ/ı folding, lower+btrim)
-- 2) find_recovery_pin_candidates & update_profile_safe use _fold_identifier
-- 3) create_profile_subject: atomic advisory-locked 100-subject cap + lower(code) guard
-- 4) prune_empty_orphan_profiles: bounded cleanup of empty unreferenced profiles
-- Zero-anon RLS + service_role-only EXECUTE grants preserved everywhere.
-- ============================================================

-- 1. Canonical identifier folding helper (aligned with lib/server/normalize.ts)
CREATE OR REPLACE FUNCTION public._fold_identifier(p_raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT lower(
    btrim(
      replace(
        replace(
          regexp_replace(
            normalize(COALESCE(p_raw, ''), NFKC),
            E'[\\x00-\\x1F\\x7F-\\x9F\\u00AD\\u034F\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFE00-\\uFE0F\\uFEFF]',
            '',
            'g'
          ),
          chr(304), 'I'
        ),
        chr(305), 'i'
      )
    )
  );
$$;

REVOKE ALL ON FUNCTION public._fold_identifier(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._fold_identifier(text) TO service_role;

-- 2. Align find_recovery_pin_candidates with _fold_identifier
DROP FUNCTION IF EXISTS public.find_recovery_pin_candidates(text);
CREATE OR REPLACE FUNCTION public.find_recovery_pin_candidates(p_reg_no text)
RETURNS TABLE(
  id uuid,
  name text,
  reg_no text,
  recovery_pin_hash text,
  recovery_pin_failed_attempts int,
  recovery_pin_locked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    p.id,
    p.name,
    p.reg_no,
    p.recovery_pin_hash,
    p.recovery_pin_failed_attempts,
    p.recovery_pin_locked_at
  FROM public.profiles p
  WHERE p.recovery_pin_hash IS NOT NULL
    AND p.reg_no IS NOT NULL
    AND public._fold_identifier(p.reg_no) = public._fold_identifier(p_reg_no)
  LIMIT 20;
$$;

REVOKE ALL ON FUNCTION public.find_recovery_pin_candidates(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_recovery_pin_candidates(text) TO service_role;

-- 3. Align update_profile_safe reg_no advisory lock & collision check with _fold_identifier
CREATE OR REPLACE FUNCTION public.update_profile_safe(
  p_profile_id uuid,
  p_set_name boolean DEFAULT false,
  p_name text DEFAULT NULL,
  p_set_reg_no boolean DEFAULT false,
  p_reg_no text DEFAULT NULL,
  p_set_pin boolean DEFAULT false,
  p_pin_hash text DEFAULT NULL,
  p_clear_key boolean DEFAULT false,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE(updated boolean, collision boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_current_reg text;
  v_folded_new text;
  v_folded_cur text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('profile:' || p_profile_id::text, 0));

  SELECT reg_no INTO v_current_reg
  FROM public.profiles
  WHERE id = p_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  IF p_set_reg_no AND p_reg_no IS NOT NULL AND public._fold_identifier(p_reg_no) <> '' THEN
    v_folded_new := public._fold_identifier(p_reg_no);
    v_folded_cur := CASE WHEN v_current_reg IS NOT NULL THEN public._fold_identifier(v_current_reg) ELSE NULL END;
    PERFORM pg_advisory_xact_lock(hashtextextended('reg_no:' || v_folded_new, 0));

    IF v_folded_cur IS DISTINCT FROM v_folded_new AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id <> p_profile_id
        AND p.reg_no IS NOT NULL
        AND public._fold_identifier(p.reg_no) = v_folded_new
    ) THEN
      RETURN QUERY SELECT false, true;
      RETURN;
    END IF;
  END IF;

  UPDATE public.profiles
  SET
    name = CASE WHEN p_set_name THEN NULLIF(p_name, '') ELSE name END,
    reg_no = CASE WHEN p_set_reg_no THEN NULLIF(p_reg_no, '') ELSE reg_no END,
    recovery_pin_hash = CASE WHEN p_set_pin THEN p_pin_hash ELSE recovery_pin_hash END,
    recovery_pin_failed_attempts = CASE WHEN p_set_pin THEN 0 ELSE recovery_pin_failed_attempts END,
    recovery_pin_locked_at = CASE WHEN p_set_pin THEN NULL ELSE recovery_pin_locked_at END,
    recovery_key_hash = CASE WHEN p_clear_key THEN NULL ELSE recovery_key_hash END,
    updated_at = p_now
  WHERE id = p_profile_id;

  RETURN QUERY SELECT true, false;
END;
$$;

REVOKE ALL ON FUNCTION public.update_profile_safe(uuid, boolean, text, boolean, text, boolean, text, boolean, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_profile_safe(uuid, boolean, text, boolean, text, boolean, text, boolean, timestamptz) TO service_role;

-- 4. Atomic create_profile_subject RPC (prevents concurrent cap bypass beyond 100 subjects)
CREATE OR REPLACE FUNCTION public.create_profile_subject(
  p_profile_id uuid,
  p_code text,
  p_short_name text,
  p_full_name text,
  p_trimester int,
  p_sort_order int,
  p_color_hex text,
  p_split_up jsonb,
  p_max_subjects int DEFAULT 100,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE(created boolean, reason text, subject jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count int := 0;
  v_max int := LEAST(GREATEST(COALESCE(p_max_subjects, 100), 1), 200);
  v_row public.profile_subjects%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || p_profile_id::text, 0));

  PERFORM 1 FROM public.profiles WHERE id = p_profile_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'profile_missing'::text, NULL::jsonb;
    RETURN;
  END IF;

  SELECT count(*)::int INTO v_count
  FROM public.profile_subjects ps
  WHERE ps.profile_id = p_profile_id;

  IF v_count >= v_max THEN
    RETURN QUERY SELECT false, 'limit_reached'::text, NULL::jsonb;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.profile_subjects ps
    WHERE ps.profile_id = p_profile_id
      AND lower(ps.code) = lower(p_code)
  ) THEN
    RETURN QUERY SELECT false, 'duplicate_code'::text, NULL::jsonb;
    RETURN;
  END IF;

  INSERT INTO public.profile_subjects (
    profile_id, code, short_name, full_name, trimester, sort_order,
    color_hex, split_up, is_archived, created_at, updated_at
  )
  VALUES (
    p_profile_id, p_code, p_short_name, p_full_name, p_trimester, p_sort_order,
    p_color_hex, p_split_up, false, p_now, p_now
  )
  RETURNING * INTO v_row;

  RETURN QUERY SELECT
    true,
    'created'::text,
    jsonb_build_object(
      'code', v_row.code,
      'short_name', v_row.short_name,
      'full_name', v_row.full_name,
      'trimester', v_row.trimester,
      'sort_order', v_row.sort_order,
      'color_hex', v_row.color_hex,
      'split_up', v_row.split_up,
      'is_archived', v_row.is_archived
    );
EXCEPTION
  WHEN unique_violation THEN
    RETURN QUERY SELECT false, 'duplicate_code'::text, NULL::jsonb;
END;
$$;

REVOKE ALL ON FUNCTION public.create_profile_subject(uuid, text, text, text, int, int, text, jsonb, int, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_profile_subject(uuid, text, text, text, int, int, text, jsonb, int, timestamptz) TO service_role;

-- 5. Bounded cleanup for empty unreferenced orphan profiles (stops storage bloat / admin OOM DoS)
CREATE OR REPLACE FUNCTION public.prune_empty_orphan_profiles(
  p_min_age_days int DEFAULT 30,
  p_batch_limit int DEFAULT 500
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cutoff timestamptz := now() - make_interval(days => GREATEST(COALESCE(p_min_age_days, 30), 7));
  v_limit int := LEAST(GREATEST(COALESCE(p_batch_limit, 500), 1), 2000);
  v_deleted bigint := 0;
BEGIN
  WITH candidates AS (
    SELECT p.id
    FROM public.profiles p
    WHERE COALESCE(p.updated_at, now()) < v_cutoff
      AND p.name IS NULL
      AND p.reg_no IS NULL
      AND p.recovery_pin_hash IS NULL
      AND p.recovery_key_hash IS NULL
      AND NOT COALESCE(p.has_custom_subjects, false)
      AND NOT EXISTS (SELECT 1 FROM public.auth_identities ai WHERE ai.profile_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.support_queries sq WHERE sq.profile_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.sync_codes sc WHERE sc.profile_id = p.id AND sc.expires_at >= now())
      AND NOT EXISTS (
        SELECT 1 FROM public.devices d
        WHERE d.profile_id = p.id
          AND d.revoked_at IS NULL
          AND COALESCE(d.last_seen_at, d.first_seen_at, now()) >= v_cutoff
      )
      AND NOT public.profile_has_data(p.id)
    ORDER BY COALESCE(p.updated_at, now()) ASC
    LIMIT v_limit
  )
  DELETE FROM public.profiles p
  USING candidates c
  WHERE p.id = c.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_empty_orphan_profiles(int, int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_empty_orphan_profiles(int, int) TO service_role;

NOTIFY pgrst, 'reload schema';
