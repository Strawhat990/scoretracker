-- Additive transactional hardening & performance RPC migration.
-- Execute 20261217_indexes_concurrently.sql separately outside a transaction block.
-- Preserves 100% compatibility with live deployments (no dropped active columns).

-- 1. Expire duplicate active sync codes so partial unique index succeeds cleanly
WITH ranked AS (
  SELECT
    code,
    ROW_NUMBER() OVER (PARTITION BY code_hash ORDER BY created_at DESC, code DESC) AS rn
  FROM public.sync_codes
  WHERE used_at IS NULL
    AND code_hash IS NOT NULL
)
UPDATE public.sync_codes sc
SET used_at = now()
FROM ranked r
WHERE sc.code = r.code
  AND r.rn > 1;

-- 2. Make rate_limits.expires_at non-null so cleanup queries are SARGable
UPDATE public.rate_limits
SET expires_at = window_start + interval '2 hours'
WHERE expires_at IS NULL;

ALTER TABLE public.rate_limits
  ALTER COLUMN expires_at SET DEFAULT (now() + interval '2 hours'),
  ALTER COLUMN expires_at SET NOT NULL;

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
  v_ttl interval := make_interval(secs => GREATEST(COALESCE(p_window_seconds, 60), 60));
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
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN 1
        ELSE rate_limits.count + 1
      END,
      window_start = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN v_now
        ELSE rate_limits.window_start
      END,
      expires_at = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN v_now + v_ttl
        ELSE GREATEST(rate_limits.expires_at, v_now + v_ttl)
      END
  RETURNING * INTO v_row;

  v_elapsed := greatest(0, floor(extract(epoch FROM (v_now - v_row.window_start)))::int);

  IF v_row.count > p_max THEN
    RETURN QUERY SELECT false, 0, greatest(1, p_window_seconds - v_elapsed);
  ELSE
    RETURN QUERY SELECT true, greatest(0, p_max - v_row.count), 0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, int, int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, int, int) TO service_role;

CREATE OR REPLACE FUNCTION public.prune_operational_tables(p_event_retention_days int DEFAULT 90)
RETURNS TABLE(
  deleted_security_events bigint,
  deleted_sync_codes bigint,
  deleted_revoked_tokens bigint,
  deleted_rate_limits bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_days int := GREATEST(COALESCE(p_event_retention_days, 90), 7);
  v_events bigint := 0;
  v_sync bigint := 0;
  v_tokens bigint := 0;
  v_rl bigint := 0;
BEGIN
  DELETE FROM public.security_events
  WHERE created_at < v_now - make_interval(days => v_days);
  GET DIAGNOSTICS v_events = ROW_COUNT;

  DELETE FROM public.sync_codes
  WHERE expires_at < v_now - interval '24 hours';
  GET DIAGNOSTICS v_sync = ROW_COUNT;

  DELETE FROM public.admin_revoked_tokens
  WHERE expires_at < v_now;
  GET DIAGNOSTICS v_tokens = ROW_COUNT;

  DELETE FROM public.rate_limits
  WHERE expires_at < v_now - interval '5 minutes';
  GET DIAGNOSTICS v_rl = ROW_COUNT;

  RETURN QUERY SELECT v_events, v_sync, v_tokens, v_rl;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_operational_tables(int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_operational_tables(int) TO service_role;

-- 3. Support 2-decimal precision on legacy marks & JSONB structural invariants
DO $$
DECLARE
  v_col text;
  v_cols text[] := ARRAY[
    'cia1', 'cia2', 'class_participation', 'cia3', 'end_sem',
    'mcq1', 'mcq2', 'mcq3', 'mcq4', 'mcq5'
  ];
BEGIN
  FOREACH v_col IN ARRAY v_cols LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'marks'
        AND column_name = v_col
        AND (numeric_precision < 5 OR numeric_scale < 2)
    ) THEN
      EXECUTE format('ALTER TABLE public.marks ALTER COLUMN %I TYPE numeric(5,2)', v_col);
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'extra_marks'
      AND column_name = 'marks'
      AND numeric_scale < 2
  ) THEN
    ALTER TABLE public.extra_marks ALTER COLUMN marks TYPE numeric(5,2);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'marks_custom_marks_object_chk') THEN
    ALTER TABLE public.marks
      ADD CONSTRAINT marks_custom_marks_object_chk
      CHECK (custom_marks IS NULL OR jsonb_typeof(custom_marks) = 'object') NOT VALID;
    ALTER TABLE public.marks VALIDATE CONSTRAINT marks_custom_marks_object_chk;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_subjects_split_up_array_chk') THEN
    ALTER TABLE public.profile_subjects
      ADD CONSTRAINT profile_subjects_split_up_array_chk
      CHECK (jsonb_typeof(split_up) = 'array') NOT VALID;
    ALTER TABLE public.profile_subjects VALIDATE CONSTRAINT profile_subjects_split_up_array_chk;
  END IF;
END $$;

-- 4. Fix ensure_profile_subjects: honor purged custom empty lists & align Charcoal+Crimson palette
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
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text));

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

-- 5. Atomic session creation (eliminates orphan profiles on crash)
DROP FUNCTION IF EXISTS public.init_device_session(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.init_device_session(
  p_device_id uuid,
  p_profile_id uuid,
  p_secret_hash text
)
RETURNS TABLE(created boolean, device_id uuid, profile_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
BEGIN
  INSERT INTO public.profiles (id)
  VALUES (p_profile_id);

  INSERT INTO public.devices (device_id, profile_id, secret_hash, claimed_at, last_seen_at)
  VALUES (p_device_id, p_profile_id, p_secret_hash, v_now, v_now);

  RETURN QUERY SELECT true, p_device_id, p_profile_id;
END;
$$;

REVOKE ALL ON FUNCTION public.init_device_session(uuid, uuid, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.init_device_session(uuid, uuid, text) TO service_role;

-- 6. Single-RTT Dashboard Payload RPC (device verification meta + profile + subjects + marks + extra_marks)
CREATE OR REPLACE FUNCTION public.get_dashboard_payload(
  p_device_id uuid,
  p_touch_last_seen boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dev public.devices%ROWTYPE;
  v_prof public.profiles%ROWTYPE;
  v_profile_subjects jsonb;
  v_default_subjects jsonb;
  v_marks jsonb;
  v_extra_marks jsonb;
BEGIN
  SELECT *
  INTO v_dev
  FROM public.devices d
  WHERE d.device_id = p_device_id;

  IF NOT FOUND OR v_dev.revoked_at IS NOT NULL THEN
    RETURN NULL;
  END IF;

  IF p_touch_last_seen AND (v_dev.last_seen_at IS NULL OR v_dev.last_seen_at < now() - interval '5 minutes') THEN
    UPDATE public.devices
    SET last_seen_at = now()
    WHERE device_id = p_device_id
      AND revoked_at IS NULL;
  END IF;

  SELECT *
  INTO v_prof
  FROM public.profiles p
  WHERE p.id = v_dev.profile_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'code', ps.code,
        'short_name', ps.short_name,
        'full_name', ps.full_name,
        'trimester', ps.trimester,
        'sort_order', ps.sort_order,
        'color_hex', ps.color_hex,
        'split_up', ps.split_up,
        'is_archived', ps.is_archived
      )
      ORDER BY ps.trimester, ps.sort_order, ps.created_at
    ),
    '[]'::jsonb
  )
  INTO v_profile_subjects
  FROM public.profile_subjects ps
  WHERE ps.profile_id = v_dev.profile_id;

  IF jsonb_array_length(v_profile_subjects) = 0 AND NOT COALESCE(v_prof.has_custom_subjects, false) THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'code', s.code,
          'short_name', s.short_name,
          'full_name', s.full_name,
          'trimester', s.trimester,
          'sort_order', s.sort_order
        )
        ORDER BY s.sort_order
      ),
      '[]'::jsonb
    )
    INTO v_default_subjects
    FROM public.subjects s;
  ELSE
    v_default_subjects := '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_code', m.subject_code,
        'cia1', m.cia1,
        'cia2', m.cia2,
        'class_participation', m.class_participation,
        'mcq1', m.mcq1,
        'mcq2', m.mcq2,
        'mcq3', m.mcq3,
        'mcq4', m.mcq4,
        'mcq5', m.mcq5,
        'cia3', m.cia3,
        'end_sem', m.end_sem,
        'custom_marks', m.custom_marks,
        'updated_at', m.updated_at
      )
    ),
    '[]'::jsonb
  )
  INTO v_marks
  FROM public.marks m
  WHERE m.profile_id = v_dev.profile_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'type', e.type,
        'marks', e.marks,
        'updated_at', e.updated_at
      )
    ),
    '[]'::jsonb
  )
  INTO v_extra_marks
  FROM public.extra_marks e
  WHERE e.profile_id = v_dev.profile_id;

  RETURN jsonb_build_object(
    'device', jsonb_build_object(
      'device_id', v_dev.device_id,
      'profile_id', v_dev.profile_id,
      'secret_hash', v_dev.secret_hash,
      'claimed_at', v_dev.claimed_at,
      'last_seen_at', v_dev.last_seen_at
    ),
    'profile', jsonb_build_object(
      'name', v_prof.name,
      'reg_no', v_prof.reg_no,
      'hasRecoveryPin', v_prof.recovery_pin_hash IS NOT NULL,
      'hasRecoveryKey', v_prof.recovery_key_hash IS NOT NULL,
      'hasCustomSubjects', COALESCE(v_prof.has_custom_subjects, false)
    ),
    'customized', (jsonb_array_length(v_profile_subjects) > 0 OR COALESCE(v_prof.has_custom_subjects, false)),
    'profileSubjects', v_profile_subjects,
    'defaultSubjects', v_default_subjects,
    'marks', v_marks,
    'extraMarks', v_extra_marks
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_dashboard_payload(uuid, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_dashboard_payload(uuid, boolean) TO service_role;

-- 7. Atomic marks upsert + JSONB merge + locked SQL rollup (closes partial-upsert, custom_marks, & rollup races)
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
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text || ':' || p_subject_code));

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

-- 8. Atomic sync_codes allocation & redemption RPCs (single RTT, zero orphan/burn race)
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
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text));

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

CREATE OR REPLACE FUNCTION public.redeem_sync_code(
  p_code_hash text,
  p_current_device_id uuid,
  p_target_device_id uuid,
  p_secret_hash text,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE(redeemed boolean, reason text, profile_id uuid, device_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text;
  v_profile_id uuid;
  v_dev public.devices%ROWTYPE;
  v_final_device_id uuid := COALESCE(p_target_device_id, p_current_device_id);
BEGIN
  SELECT * INTO v_dev
  FROM public.devices d
  WHERE d.device_id = p_current_device_id;

  IF NOT FOUND OR v_dev.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'device_revoked'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  UPDATE public.sync_codes sc
  SET used_at = p_now
  WHERE sc.code_hash = p_code_hash
    AND sc.used_at IS NULL
    AND sc.expires_at > p_now
  RETURNING sc.code, sc.profile_id INTO v_code, v_profile_id;

  IF v_profile_id IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_code'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  IF v_final_device_id <> p_current_device_id THEN
    INSERT INTO public.devices (device_id, profile_id, secret_hash, claimed_at, last_seen_at)
    VALUES (v_final_device_id, v_profile_id, p_secret_hash, p_now, p_now);

    UPDATE public.devices
    SET revoked_at = p_now
    WHERE device_id = p_current_device_id
      AND revoked_at IS NULL;
  ELSE
    UPDATE public.devices
    SET
      profile_id = v_profile_id,
      secret_hash = p_secret_hash,
      claimed_at = p_now,
      last_seen_at = p_now
    WHERE device_id = p_current_device_id
      AND revoked_at IS NULL;
  END IF;

  RETURN QUERY SELECT true, 'ok'::text, v_profile_id, v_final_device_id;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_sync_code(text, uuid, uuid, text, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_sync_code(text, uuid, uuid, text, timestamptz) TO service_role;

-- 9. Batch subject reorder & atomic reset RPCs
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
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text));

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

DROP FUNCTION IF EXISTS public.reset_profile_subjects(uuid, text[], boolean);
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
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text));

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

-- 10. Single-RTT Admin Overview exact counts (eliminates 6 separate support & event count queries)
CREATE OR REPLACE FUNCTION public.get_admin_overview_stats()
RETURNS TABLE(
  support_open bigint,
  support_in_progress bigint,
  support_resolved bigint,
  support_total bigint,
  security_events_total bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    (SELECT count(*) FILTER (WHERE status = 'open') FROM public.support_queries),
    (SELECT count(*) FILTER (WHERE status = 'in_progress') FROM public.support_queries),
    (SELECT count(*) FILTER (WHERE status = 'resolved') FROM public.support_queries),
    (SELECT count(*) FROM public.support_queries),
    (SELECT count(*) FROM public.security_events);
$$;

REVOKE ALL ON FUNCTION public.get_admin_overview_stats() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_overview_stats() TO service_role;

NOTIFY pgrst, 'reload schema';
