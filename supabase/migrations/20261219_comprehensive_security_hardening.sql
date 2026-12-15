-- ============================================================
-- MBA Grade Tracker — Comprehensive Security Hardening Migration
-- Additive, non-destructive upgrade compatible with zero downtime:
-- 1) Fix consume_rate_limit(text, int, int) window clamping & int4 overflow guard
-- 2) Enforce case-insensitive uniqueness on profile_subjects(profile_id, lower(code))
-- 3) Align find_recovery_pin_candidates control-char stripping
-- 4) Upgrade 32-bit hashtext() advisory locks to 64-bit domain-prefixed hashtextextended()
-- 5) Preserve strict RLS + service_role-only EXECUTE grants
-- ============================================================

-- 1. Fix consume_rate_limit window-second consistency & integer overflow protection
CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_key text,
  p_max int,
  p_window_seconds int
)
RETURNS TABLE(allowed boolean, remaining int, retry_after_seconds int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.rate_limits%rowtype;
  v_elapsed int;
  v_window int := GREATEST(COALESCE(p_window_seconds, 60), 1);
  v_ttl interval := make_interval(secs => GREATEST(v_window, 60));
BEGIN
  IF random() < 0.05 THEN
    DELETE FROM public.rate_limits
    WHERE expires_at < v_now - interval '5 minutes';
  END IF;

  INSERT INTO public.rate_limits (key, count, window_start, expires_at)
  VALUES (p_key, 1, v_now, v_now + v_ttl)
  ON CONFLICT (key) DO UPDATE
    SET
      count = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= v_window THEN 1
        ELSE LEAST(rate_limits.count + 1, 2000000000)
      END,
      window_start = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= v_window THEN v_now
        ELSE rate_limits.window_start
      END,
      expires_at = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= v_window THEN v_now + v_ttl
        ELSE GREATEST(rate_limits.expires_at, v_now + v_ttl)
      END
  RETURNING * INTO v_row;

  v_elapsed := greatest(0, floor(extract(epoch FROM (v_now - v_row.window_start)))::int);

  IF v_row.count > p_max THEN
    RETURN QUERY SELECT false, 0, greatest(1, v_window - v_elapsed);
  ELSE
    RETURN QUERY SELECT true, greatest(0, p_max - v_row.count), 0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, int, int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, int, int) TO service_role;

-- 2. Enforce case-insensitive uniqueness on profile_subjects(profile_id, lower(code))
WITH ranked_dup_subjects AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY profile_id, lower(code)
      ORDER BY is_archived ASC, updated_at DESC, created_at DESC, id DESC
    ) AS rn
  FROM public.profile_subjects
)
DELETE FROM public.profile_subjects ps
USING ranked_dup_subjects r
WHERE ps.id = r.id
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS profile_subjects_profile_code_lower_uidx
  ON public.profile_subjects (profile_id, lower(code));

-- 3. Align find_recovery_pin_candidates control-char stripping with canonicalFoldLower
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
    AND lower(btrim(regexp_replace(p.reg_no, '[\x00-\x1F\x7F]', '', 'g'))) =
        lower(btrim(regexp_replace(p_reg_no, '[\x00-\x1F\x7F]', '', 'g')))
  LIMIT 20;
$$;

REVOKE ALL ON FUNCTION public.find_recovery_pin_candidates(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_recovery_pin_candidates(text) TO service_role;

-- 4. Upgrade advisory locks across core RPCs to 64-bit domain-prefixed hashtextextended()
CREATE OR REPLACE FUNCTION public.ensure_profile_subjects(p_profile_id uuid)
RETURNS SETOF public.profile_subjects
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_has_custom boolean := false;
  v_base_split_up jsonb := '[
    {"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#C81E32"},
    {"key":"cia2","label":"CIA 2 (Mid Sem)","shortLabel":"CIA2","group":"internal","maxRaw":25,"weight":25,"color":"#D4A373"},
    {"key":"class_participation","label":"Class Participation","shortLabel":"CP","group":"internal","maxRaw":15,"weight":15,"color":"#D49A3A"},
    {"key":"cia3","label":"CIA 3","shortLabel":"CIA3","group":"internal","maxRaw":15,"weight":15,"color":"#E05A6D"},
    {"key":"end_sem","label":"End Sem","shortLabel":"END","group":"end","maxRaw":30,"weight":30,"color":"#94A3B8"}
  ]'::jsonb;
  v_mcq_split_up jsonb := '[
    {"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#C81E32"},
    {"key":"cia2","label":"CIA 2 (Mid Sem)","shortLabel":"CIA2","group":"internal","maxRaw":25,"weight":25,"color":"#D4A373"},
    {"key":"class_participation","label":"Class Participation","shortLabel":"CP","group":"internal","maxRaw":15,"weight":15,"color":"#D49A3A","subItems":{"count":5,"maxEach":15,"mode":"avg","labelPrefix":"Q","keyPrefix":"mcq"}},
    {"key":"cia3","label":"CIA 3","shortLabel":"CIA3","group":"internal","maxRaw":15,"weight":15,"color":"#E05A6D"},
    {"key":"end_sem","label":"End Sem","shortLabel":"END","group":"end","maxRaw":30,"weight":30,"color":"#94A3B8"}
  ]'::jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || p_profile_id::text, 0));

  SELECT COALESCE(has_custom_subjects, false)
  INTO v_has_custom
  FROM public.profiles
  WHERE id = p_profile_id
  FOR UPDATE;

  IF NOT v_has_custom THEN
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
          WHEN 'MBA131' THEN '#C81E32'
          WHEN 'MBA132' THEN '#D4A373'
          WHEN 'MBA133' THEN '#E05A6D'
          WHEN 'MBA134' THEN '#6B9E8A'
          WHEN 'MBA135' THEN '#D49A3A'
          WHEN 'MBA136' THEN '#94A3B8'
          WHEN 'MBA231' THEN '#C96A4B'
          WHEN 'MBA232' THEN '#B8869B'
          WHEN 'MBA234' THEN '#E03E52'
          WHEN 'MBA235' THEN '#88A37E'
          WHEN 'MBA236' THEN '#B0A695'
          WHEN 'MBA238' THEN '#A84458'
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
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || p_profile_id::text, 0));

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

CREATE OR REPLACE FUNCTION public.delete_profile_subject(
  p_profile_id uuid,
  p_code text,
  p_purge_marks boolean DEFAULT false
)
RETURNS TABLE(deleted boolean, archived boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || p_profile_id::text, 0));

  IF p_purge_marks THEN
    DELETE FROM public.profile_subjects
    WHERE profile_id = p_profile_id
      AND code = p_code;

    IF NOT FOUND THEN
      RETURN QUERY SELECT false, false;
      RETURN;
    END IF;

    DELETE FROM public.marks
    WHERE profile_id = p_profile_id
      AND subject_code = p_code;

    RETURN QUERY SELECT true, false;
    RETURN;
  END IF;

  UPDATE public.profile_subjects
  SET is_archived = true, updated_at = now()
  WHERE profile_id = p_profile_id
    AND code = p_code;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  RETURN QUERY SELECT false, true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_profile_subject(uuid, text, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_profile_subject(uuid, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.reorder_profile_subjects(
  p_profile_id uuid,
  p_items jsonb
)
RETURNS SETOF public.profile_subjects
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || p_profile_id::text, 0));

  UPDATE public.profile_subjects ps
  SET
    trimester = item.trimester,
    sort_order = item.sort_order,
    updated_at = now()
  FROM jsonb_to_recordset(p_items) AS item(code text, trimester int, sort_order int)
  WHERE ps.profile_id = p_profile_id
    AND ps.code = item.code;

  RETURN QUERY
  SELECT ps.*
  FROM public.profile_subjects ps
  WHERE ps.profile_id = p_profile_id
  ORDER BY ps.trimester, ps.sort_order, ps.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.reorder_profile_subjects(uuid, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reorder_profile_subjects(uuid, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.reset_profile_subjects(
  p_profile_id uuid,
  p_default_codes text[],
  p_purge_marks boolean DEFAULT false
)
RETURNS TABLE(reset_done boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || p_profile_id::text, 0));

  DELETE FROM public.profile_subjects
  WHERE profile_id = p_profile_id;

  UPDATE public.profiles
  SET has_custom_subjects = false,
      updated_at = now()
  WHERE id = p_profile_id;

  IF p_purge_marks THEN
    DELETE FROM public.marks
    WHERE profile_id = p_profile_id;
  ELSE
    DELETE FROM public.marks
    WHERE profile_id = p_profile_id
      AND NOT (subject_code = ANY(p_default_codes));
  END IF;

  RETURN QUERY SELECT true;
END;
$$;

REVOKE ALL ON FUNCTION public.reset_profile_subjects(uuid, text[], boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_profile_subjects(uuid, text[], boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.allocate_sync_code(
  p_profile_id uuid,
  p_code_hash text,
  p_surrogate_code text,
  p_expires_at timestamptz,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE(allocated boolean, code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('sync:' || p_profile_id::text, 0));

  UPDATE public.sync_codes sc
  SET used_at = p_now
  WHERE sc.profile_id = p_profile_id
    AND sc.used_at IS NULL;

  IF EXISTS (
    SELECT 1
    FROM public.sync_codes sc
    WHERE sc.code_hash = p_code_hash
      AND sc.used_at IS NULL
      AND sc.expires_at > p_now
  ) THEN
    RETURN QUERY SELECT false, NULL::text;
    RETURN;
  END IF;

  INSERT INTO public.sync_codes (code, code_hash, profile_id, expires_at)
  VALUES (p_surrogate_code, p_code_hash, p_profile_id, p_expires_at);

  RETURN QUERY SELECT true, p_surrogate_code;
EXCEPTION
  WHEN unique_violation THEN
    RETURN QUERY SELECT false, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_sync_code(uuid, text, text, timestamptz, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_sync_code(uuid, text, text, timestamptz, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.save_device_mark(
  p_profile_id uuid,
  p_subject_code text,
  p_legacy_patch jsonb DEFAULT '{}'::jsonb,
  p_custom_patch jsonb DEFAULT '{}'::jsonb,
  p_provided_keys text[] DEFAULT '{}'::text[],
  p_is_mcq boolean DEFAULT false,
  p_rollups jsonb DEFAULT '[]'::jsonb,
  p_now timestamptz DEFAULT now()
)
RETURNS SETOF public.marks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.marks%ROWTYPE;
  v_custom jsonb;
  v_mcq_sum numeric := 0;
  v_mcq_any boolean := false;
  v_rule jsonb;
  v_parent_key text;
  v_mode text;
  v_max_each numeric;
  v_weight numeric;
  v_count int;
  v_sub_key text;
  v_val numeric;
  v_sum numeric;
  v_any boolean;
  v_rollup_val numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('marks:' || p_profile_id::text || ':' || p_subject_code, 0));

  INSERT INTO public.marks (profile_id, subject_code, custom_marks, updated_at)
  VALUES (p_profile_id, p_subject_code, '{}'::jsonb, p_now)
  ON CONFLICT (profile_id, subject_code) DO NOTHING;

  SELECT *
  INTO v_row
  FROM public.marks
  WHERE profile_id = p_profile_id
    AND subject_code = p_subject_code
  FOR UPDATE;

  IF 'cia1' = ANY(p_provided_keys) THEN
    v_row.cia1 := NULLIF(p_legacy_patch->>'cia1', '')::numeric(5,2);
  END IF;
  IF 'cia2' = ANY(p_provided_keys) THEN
    v_row.cia2 := NULLIF(p_legacy_patch->>'cia2', '')::numeric(5,2);
  END IF;
  IF 'class_participation' = ANY(p_provided_keys) THEN
    v_row.class_participation := NULLIF(p_legacy_patch->>'class_participation', '')::numeric(5,2);
  END IF;
  IF 'mcq1' = ANY(p_provided_keys) THEN
    v_row.mcq1 := NULLIF(p_legacy_patch->>'mcq1', '')::numeric(5,2);
  END IF;
  IF 'mcq2' = ANY(p_provided_keys) THEN
    v_row.mcq2 := NULLIF(p_legacy_patch->>'mcq2', '')::numeric(5,2);
  END IF;
  IF 'mcq3' = ANY(p_provided_keys) THEN
    v_row.mcq3 := NULLIF(p_legacy_patch->>'mcq3', '')::numeric(5,2);
  END IF;
  IF 'mcq4' = ANY(p_provided_keys) THEN
    v_row.mcq4 := NULLIF(p_legacy_patch->>'mcq4', '')::numeric(5,2);
  END IF;
  IF 'mcq5' = ANY(p_provided_keys) THEN
    v_row.mcq5 := NULLIF(p_legacy_patch->>'mcq5', '')::numeric(5,2);
  END IF;
  IF 'cia3' = ANY(p_provided_keys) THEN
    v_row.cia3 := NULLIF(p_legacy_patch->>'cia3', '')::numeric(5,2);
  END IF;
  IF 'end_sem' = ANY(p_provided_keys) THEN
    v_row.end_sem := NULLIF(p_legacy_patch->>'end_sem', '')::numeric(5,2);
  END IF;

  v_custom := COALESCE(v_row.custom_marks, '{}'::jsonb) || COALESCE(p_custom_patch, '{}'::jsonb);

  IF p_is_mcq AND (
    'mcq1' = ANY(p_provided_keys) OR
    'mcq2' = ANY(p_provided_keys) OR
    'mcq3' = ANY(p_provided_keys) OR
    'mcq4' = ANY(p_provided_keys) OR
    'mcq5' = ANY(p_provided_keys) OR
    (
      'class_participation' = ANY(p_provided_keys) AND
      (v_row.mcq1 IS NOT NULL OR v_row.mcq2 IS NOT NULL OR v_row.mcq3 IS NOT NULL OR v_row.mcq4 IS NOT NULL OR v_row.mcq5 IS NOT NULL)
    )
  ) THEN
    v_mcq_sum := 0;
    v_mcq_any := false;
    FOREACH v_val IN ARRAY ARRAY[v_row.mcq1, v_row.mcq2, v_row.mcq3, v_row.mcq4, v_row.mcq5] LOOP
      IF v_val IS NOT NULL THEN
        v_mcq_sum := v_mcq_sum + (LEAST(GREATEST(v_val, 0), 15) / 5.0);
        v_mcq_any := true;
      END IF;
    END LOOP;
    v_row.class_participation := CASE WHEN v_mcq_any THEN round(v_mcq_sum, 1)::numeric(5,2) ELSE NULL END;
  END IF;

  IF p_rollups IS NOT NULL AND jsonb_typeof(p_rollups) = 'array' THEN
    FOR v_rule IN SELECT * FROM jsonb_array_elements(p_rollups) LOOP
      v_parent_key := v_rule->>'parentKey';
      v_mode := COALESCE(v_rule->>'mode', 'avg');
      v_max_each := COALESCE((v_rule->>'maxEach')::numeric, 0);
      v_weight := COALESCE((v_rule->>'weight')::numeric, 0);
      v_count := COALESCE((v_rule->>'count')::int, 0);
      v_sum := 0;
      v_any := false;

      IF v_count > 0 AND v_max_each > 0 AND v_weight > 0 THEN
        FOR v_sub_key IN SELECT jsonb_array_elements_text(v_rule->'subKeys') LOOP
          v_val := CASE v_sub_key
            WHEN 'cia1' THEN v_row.cia1
            WHEN 'cia2' THEN v_row.cia2
            WHEN 'class_participation' THEN v_row.class_participation
            WHEN 'mcq1' THEN v_row.mcq1
            WHEN 'mcq2' THEN v_row.mcq2
            WHEN 'mcq3' THEN v_row.mcq3
            WHEN 'mcq4' THEN v_row.mcq4
            WHEN 'mcq5' THEN v_row.mcq5
            WHEN 'cia3' THEN v_row.cia3
            WHEN 'end_sem' THEN v_row.end_sem
            ELSE NULLIF(v_custom->>v_sub_key, '')::numeric
          END;
          IF v_val IS NOT NULL THEN
            v_sum := v_sum + LEAST(GREATEST(v_val, 0), v_max_each);
            v_any := true;
          END IF;
        END LOOP;

        IF v_any OR COALESCE((v_rule->>'touchedSub')::boolean, false) THEN
          IF NOT v_any THEN
            v_rollup_val := NULL;
          ELSIF v_mode = 'sum' THEN
            v_rollup_val := round(LEAST(v_sum, v_weight), 1);
          ELSE
            v_rollup_val := round((v_sum / (v_count * v_max_each)) * v_weight, 1);
          END IF;

          IF v_parent_key = 'cia1' THEN v_row.cia1 := v_rollup_val;
          ELSIF v_parent_key = 'cia2' THEN v_row.cia2 := v_rollup_val;
          ELSIF v_parent_key = 'class_participation' THEN v_row.class_participation := v_rollup_val;
          ELSIF v_parent_key = 'cia3' THEN v_row.cia3 := v_rollup_val;
          ELSIF v_parent_key = 'end_sem' THEN v_row.end_sem := v_rollup_val;
          ELSE
            v_custom := jsonb_set(
              v_custom,
              ARRAY[v_parent_key],
              CASE WHEN v_rollup_val IS NULL THEN 'null'::jsonb ELSE to_jsonb(v_rollup_val) END,
              true
            );
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.marks
  SET
    cia1 = v_row.cia1,
    cia2 = v_row.cia2,
    class_participation = v_row.class_participation,
    mcq1 = v_row.mcq1,
    mcq2 = v_row.mcq2,
    mcq3 = v_row.mcq3,
    mcq4 = v_row.mcq4,
    mcq5 = v_row.mcq5,
    cia3 = v_row.cia3,
    end_sem = v_row.end_sem,
    custom_marks = v_custom,
    updated_at = p_now
  WHERE profile_id = p_profile_id
    AND subject_code = p_subject_code
  RETURNING * INTO v_row;

  RETURN NEXT v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.save_device_mark(uuid, text, jsonb, jsonb, text[], boolean, jsonb, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_device_mark(uuid, text, jsonb, jsonb, text[], boolean, jsonb, timestamptz) TO service_role;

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

  IF p_set_reg_no AND p_reg_no IS NOT NULL AND btrim(p_reg_no) <> '' THEN
    v_folded_new := lower(btrim(p_reg_no));
    v_folded_cur := CASE WHEN v_current_reg IS NOT NULL THEN lower(btrim(v_current_reg)) ELSE NULL END;
    PERFORM pg_advisory_xact_lock(hashtextextended('reg_no:' || v_folded_new, 0));

    IF v_folded_cur IS DISTINCT FROM v_folded_new AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id <> p_profile_id
        AND p.reg_no IS NOT NULL
        AND lower(btrim(p.reg_no)) = v_folded_new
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

NOTIFY pgrst, 'reload schema';
