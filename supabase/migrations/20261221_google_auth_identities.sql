-- ============================================================
-- MBA Grade Tracker — Optional Google Sign-In Migration
-- Additive, zero-downtime migration:
-- 1) auth_identities table (keyed by provider + provider_sub, zero-anon RLS)
-- 2) oauth_used_nonces table (single-use OAuth state/pending replay protection)
-- 3) set_updated_at() triggers on profiles, marks, extra_marks, profile_subjects
-- 4) Transactional RPCs: consume_oauth_nonce, link_google_identity,
--    preview_profile_merge, relink_empty_profile_device, merge_profiles
-- 5) Updated get_dashboard_payload (googleLinked + googleEmail, never provider_sub)
-- 6) Updated save_device_mark (optional server-clock p_expected_updated_at guard)
-- 7) Updated prune_operational_tables (prune expired oauth_used_nonces)
-- ============================================================

-- 1. AUTH IDENTITIES
CREATE TABLE IF NOT EXISTS public.auth_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'google' CHECK (provider IN ('google')),
  provider_sub text NOT NULL CHECK (char_length(provider_sub) BETWEEN 1 AND 255),
  email text CHECK (email IS NULL OR char_length(email) <= 254),
  name text CHECK (name IS NULL OR char_length(name) <= 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_sub),
  UNIQUE (profile_id, provider)
);

ALTER TABLE public.auth_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_identities FROM public, anon, authenticated;
GRANT ALL ON public.auth_identities TO service_role;

-- 2. SINGLE-USE OAUTH NONCES (prevents state & pending-token replay across serverless instances)
CREATE TABLE IF NOT EXISTS public.oauth_used_nonces (
  jti text PRIMARY KEY CHECK (char_length(jti) BETWEEN 16 AND 128),
  expires_at timestamptz NOT NULL,
  used_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oauth_used_nonces_expires_at_idx
  ON public.oauth_used_nonces(expires_at);

ALTER TABLE public.oauth_used_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.oauth_used_nonces FROM public, anon, authenticated;
GRANT ALL ON public.oauth_used_nonces TO service_role;

-- 3. UPDATED_AT TRIGGERS (missing in earlier migrations)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := GREATEST(now(), COALESCE(NEW.updated_at, now()));
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO service_role;

DROP TRIGGER IF EXISTS profiles_set_updated_at ON public.profiles;
CREATE TRIGGER profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS marks_set_updated_at ON public.marks;
CREATE TRIGGER marks_set_updated_at
  BEFORE UPDATE ON public.marks
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS extra_marks_set_updated_at ON public.extra_marks;
CREATE TRIGGER extra_marks_set_updated_at
  BEFORE UPDATE ON public.extra_marks
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS profile_subjects_set_updated_at ON public.profile_subjects;
CREATE TRIGGER profile_subjects_set_updated_at
  BEFORE UPDATE ON public.profile_subjects
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 4. UPDATE prune_operational_tables (preserves existing 4-column return signature)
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

  DELETE FROM public.oauth_used_nonces
  WHERE expires_at < v_now;

  RETURN QUERY SELECT v_events, v_sync, v_tokens, v_rl;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_operational_tables(int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_operational_tables(int) TO service_role;

-- 5. ATOMIC SINGLE-USE OAUTH NONCE CONSUMER
CREATE OR REPLACE FUNCTION public.consume_oauth_nonce(
  p_jti text,
  p_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted int := 0;
BEGIN
  IF p_jti IS NULL OR char_length(p_jti) < 16 OR char_length(p_jti) > 128 THEN
    RETURN false;
  END IF;

  IF random() < 0.05 THEN
    DELETE FROM public.oauth_used_nonces
    WHERE expires_at < now();
  END IF;

  INSERT INTO public.oauth_used_nonces (jti, expires_at)
  VALUES (p_jti, p_expires_at)
  ON CONFLICT (jti) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_oauth_nonce(text, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_oauth_nonce(text, timestamptz) TO service_role;

-- 6. LINK GOOGLE IDENTITY (atomic, deadlock-safe, enforces 1:1 profile <-> google sub)
CREATE OR REPLACE FUNCTION public.link_google_identity(
  p_profile_id uuid,
  p_sub text,
  p_email text DEFAULT NULL,
  p_name text DEFAULT NULL
)
RETURNS TABLE(linked boolean, reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing_profile_id uuid;
  v_existing_sub text;
  v_now timestamptz := now();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('profile:' || p_profile_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('google_sub:' || p_sub, 0));

  PERFORM 1 FROM public.profiles WHERE id = p_profile_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'profile_missing'::text;
    RETURN;
  END IF;

  SELECT ai.profile_id
  INTO v_existing_profile_id
  FROM public.auth_identities ai
  WHERE ai.provider = 'google'
    AND ai.provider_sub = p_sub
  FOR UPDATE;

  IF v_existing_profile_id IS NOT NULL THEN
    IF v_existing_profile_id <> p_profile_id THEN
      RETURN QUERY SELECT false, 'sub_taken'::text;
      RETURN;
    END IF;

    UPDATE public.auth_identities
    SET
      email = NULLIF(p_email, ''),
      name = NULLIF(p_name, ''),
      last_login_at = v_now
    WHERE provider = 'google'
      AND provider_sub = p_sub;

    RETURN QUERY SELECT true, 'signed_in'::text;
    RETURN;
  END IF;

  SELECT ai.provider_sub
  INTO v_existing_sub
  FROM public.auth_identities ai
  WHERE ai.profile_id = p_profile_id
    AND ai.provider = 'google'
  FOR UPDATE;

  IF v_existing_sub IS NOT NULL AND v_existing_sub <> p_sub THEN
    RETURN QUERY SELECT false, 'already_linked_other'::text;
    RETURN;
  END IF;

  INSERT INTO public.auth_identities (
    profile_id, provider, provider_sub, email, name, created_at, last_login_at
  )
  VALUES (
    p_profile_id, 'google', p_sub, NULLIF(p_email, ''), NULLIF(p_name, ''), v_now, v_now
  );

  -- Populate blank profile display name when Google provides one (never overwrite user-chosen name)
  IF p_name IS NOT NULL AND btrim(p_name) <> '' THEN
    UPDATE public.profiles
    SET name = btrim(p_name)
    WHERE id = p_profile_id
      AND (name IS NULL OR btrim(name) = '');
  END IF;

  RETURN QUERY SELECT true, 'linked'::text;
EXCEPTION
  WHEN unique_violation THEN
    RETURN QUERY SELECT false, 'conflict'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.link_google_identity(uuid, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_google_identity(uuid, text, text, text) TO service_role;

-- 7. HELPER: Does a marks row contain any non-null score (legacy or custom)?
CREATE OR REPLACE FUNCTION public._mark_row_has_data(m public.marks)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT (
    m.cia1 IS NOT NULL OR
    m.cia2 IS NOT NULL OR
    m.class_participation IS NOT NULL OR
    m.mcq1 IS NOT NULL OR
    m.mcq2 IS NOT NULL OR
    m.mcq3 IS NOT NULL OR
    m.mcq4 IS NOT NULL OR
    m.mcq5 IS NOT NULL OR
    m.cia3 IS NOT NULL OR
    m.end_sem IS NOT NULL OR
    EXISTS (
      SELECT 1
      FROM jsonb_each(COALESCE(m.custom_marks, '{}'::jsonb)) kv
      WHERE jsonb_typeof(kv.value) = 'number'
    )
  );
$$;

REVOKE ALL ON FUNCTION public._mark_row_has_data(public.marks) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._mark_row_has_data(public.marks) TO service_role;

-- 8. PREVIEW PROFILE MERGE (read-only counts for conflict modal)
CREATE OR REPLACE FUNCTION public.preview_profile_merge(
  p_source_id uuid,
  p_target_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_src public.profiles%ROWTYPE;
  v_tgt public.profiles%ROWTYPE;
  v_src_marks int := 0;
  v_tgt_marks int := 0;
  v_src_extra int := 0;
  v_tgt_extra int := 0;
  v_src_custom int := 0;
  v_tgt_custom int := 0;
  v_collisions int := 0;
BEGIN
  SELECT * INTO v_src FROM public.profiles WHERE id = p_source_id;
  SELECT * INTO v_tgt FROM public.profiles WHERE id = p_target_id;
  IF v_src.id IS NULL OR v_tgt.id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::int INTO v_src_marks
  FROM public.marks m
  WHERE m.profile_id = p_source_id AND public._mark_row_has_data(m);

  SELECT count(*)::int INTO v_tgt_marks
  FROM public.marks m
  WHERE m.profile_id = p_target_id AND public._mark_row_has_data(m);

  SELECT count(*)::int INTO v_src_extra
  FROM public.extra_marks e
  WHERE e.profile_id = p_source_id AND e.marks IS NOT NULL;

  SELECT count(*)::int INTO v_tgt_extra
  FROM public.extra_marks e
  WHERE e.profile_id = p_target_id AND e.marks IS NOT NULL;

  SELECT count(*)::int INTO v_src_custom
  FROM public.profile_subjects ps
  WHERE ps.profile_id = p_source_id AND NOT ps.is_archived;

  SELECT count(*)::int INTO v_tgt_custom
  FROM public.profile_subjects ps
  WHERE ps.profile_id = p_target_id AND NOT ps.is_archived;

  SELECT count(*)::int INTO v_collisions
  FROM public.marks ms
  JOIN public.marks mt
    ON mt.profile_id = p_target_id
   AND lower(mt.subject_code) = lower(ms.subject_code)
  WHERE ms.profile_id = p_source_id
    AND public._mark_row_has_data(ms)
    AND public._mark_row_has_data(mt);

  RETURN jsonb_build_object(
    'source', jsonb_build_object(
      'name', v_src.name,
      'regNo', v_src.reg_no,
      'subjectMarksCount', v_src_marks,
      'extraMarksCount', v_src_extra,
      'customSubjectsCount', v_src_custom,
      'hasCustomSubjects', COALESCE(v_src.has_custom_subjects, false)
    ),
    'target', jsonb_build_object(
      'name', v_tgt.name,
      'regNo', v_tgt.reg_no,
      'subjectMarksCount', v_tgt_marks,
      'extraMarksCount', v_tgt_extra,
      'customSubjectsCount', v_tgt_custom,
      'hasCustomSubjects', COALESCE(v_tgt.has_custom_subjects, false)
    ),
    'collisions', v_collisions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.preview_profile_merge(uuid, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preview_profile_merge(uuid, uuid) TO service_role;

-- 9. RELINK CALLING DEVICE (empty source auto-relink OR user chose "use_cloud")
DROP FUNCTION IF EXISTS public.relink_empty_profile_device(uuid, uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.relink_empty_profile_device(uuid, uuid, uuid, text, boolean, text);
CREATE OR REPLACE FUNCTION public.relink_empty_profile_device(
  p_device_id uuid,
  p_source_id uuid,
  p_target_id uuid,
  p_new_secret_hash text,
  p_copy_meta boolean DEFAULT true,
  p_expected_google_sub text DEFAULT NULL
)
RETURNS TABLE(relinked boolean, reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first uuid;
  v_second uuid;
  v_src public.profiles%ROWTYPE;
  v_tgt public.profiles%ROWTYPE;
  v_dev public.devices%ROWTYPE;
  v_now timestamptz := now();
  v_src_reg_folded text;
  v_sub_owner uuid;
BEGIN
  IF p_source_id = p_target_id THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('profile:' || p_target_id::text, 0));
    IF p_expected_google_sub IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('google_sub:' || p_expected_google_sub, 0));
      SELECT ai.profile_id INTO v_sub_owner
      FROM public.auth_identities ai
      WHERE ai.provider = 'google' AND ai.provider_sub = p_expected_google_sub
      FOR UPDATE;
      IF v_sub_owner IS DISTINCT FROM p_target_id THEN
        RETURN QUERY SELECT false, 'google_link_changed'::text;
        RETURN;
      END IF;
    END IF;
    UPDATE public.devices
    SET secret_hash = p_new_secret_hash, claimed_at = v_now, last_seen_at = v_now
    WHERE device_id = p_device_id AND revoked_at IS NULL AND profile_id = p_target_id;
    RETURN QUERY SELECT FOUND, CASE WHEN FOUND THEN 'same_profile'::text ELSE 'device_revoked'::text END;
    RETURN;
  END IF;

  IF p_source_id < p_target_id THEN
    v_first := p_source_id;
    v_second := p_target_id;
  ELSE
    v_first := p_target_id;
    v_second := p_source_id;
  END IF;

  -- Global lock order: subjects(asc) -> profile(asc) -> google_sub -> profiles(asc) -> devices -> marks(asc) -> extra_marks(asc) -> reg_no
  PERFORM pg_advisory_xact_lock(hashtextextended('profile:' || v_first::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('profile:' || v_second::text, 0));

  IF p_expected_google_sub IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('google_sub:' || p_expected_google_sub, 0));
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = v_first FOR UPDATE;
  PERFORM 1 FROM public.profiles WHERE id = v_second FOR UPDATE;

  SELECT * INTO v_src FROM public.profiles WHERE id = p_source_id;
  SELECT * INTO v_tgt FROM public.profiles WHERE id = p_target_id;
  IF v_src.id IS NULL OR v_tgt.id IS NULL THEN
    RETURN QUERY SELECT false, 'profile_missing'::text;
    RETURN;
  END IF;

  SELECT * INTO v_dev
  FROM public.devices
  WHERE device_id = p_device_id
  FOR UPDATE;

  IF NOT FOUND OR v_dev.revoked_at IS NOT NULL OR v_dev.profile_id <> p_source_id THEN
    RETURN QUERY SELECT false, 'device_mismatch'::text;
    RETURN;
  END IF;

  IF p_expected_google_sub IS NOT NULL THEN
    SELECT ai.profile_id INTO v_sub_owner
    FROM public.auth_identities ai
    WHERE ai.provider = 'google' AND ai.provider_sub = p_expected_google_sub
    FOR UPDATE;
    IF v_sub_owner IS DISTINCT FROM p_target_id THEN
      RETURN QUERY SELECT false, 'google_link_changed'::text;
      RETURN;
    END IF;
  END IF;

  IF p_copy_meta THEN
    -- Lock source marks/extra_marks rows so concurrent updates cannot slip in between check and relink
    PERFORM 1
    FROM public.marks
    WHERE profile_id = p_source_id
    ORDER BY profile_id, subject_code
    FOR UPDATE;

    PERFORM 1
    FROM public.extra_marks
    WHERE profile_id = p_source_id
    ORDER BY profile_id, type
    FOR UPDATE;

    IF public.profile_has_data(p_source_id) THEN
      RETURN QUERY SELECT false, 'source_has_data'::text;
      RETURN;
    END IF;

    v_src_reg_folded := CASE WHEN v_src.reg_no IS NOT NULL AND btrim(v_src.reg_no) <> '' THEN lower(btrim(v_src.reg_no)) ELSE NULL END;
    IF v_src_reg_folded IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('reg_no:' || v_src_reg_folded, 0));
    END IF;

    UPDATE public.profiles
    SET
      name = CASE WHEN (name IS NULL OR btrim(name) = '') AND v_src.name IS NOT NULL AND btrim(v_src.name) <> '' THEN v_src.name ELSE name END,
      reg_no = CASE
        WHEN (reg_no IS NULL OR btrim(reg_no) = '') AND v_src_reg_folded IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM public.profiles p2
            WHERE p2.id <> p_target_id AND p2.id <> p_source_id
              AND p2.reg_no IS NOT NULL AND lower(btrim(p2.reg_no)) = v_src_reg_folded
          )
        THEN v_src.reg_no
        ELSE reg_no
      END,
      recovery_pin_hash = CASE WHEN recovery_pin_hash IS NULL THEN v_src.recovery_pin_hash ELSE recovery_pin_hash END,
      recovery_pin_failed_attempts = CASE WHEN recovery_pin_hash IS NULL AND v_src.recovery_pin_hash IS NOT NULL THEN v_src.recovery_pin_failed_attempts ELSE recovery_pin_failed_attempts END,
      recovery_pin_locked_at = CASE WHEN recovery_pin_hash IS NULL AND v_src.recovery_pin_hash IS NOT NULL THEN v_src.recovery_pin_locked_at ELSE recovery_pin_locked_at END,
      recovery_key_hash = CASE WHEN recovery_key_hash IS NULL THEN v_src.recovery_key_hash ELSE recovery_key_hash END
    WHERE id = p_target_id;
  END IF;

  UPDATE public.devices
  SET
    profile_id = p_target_id,
    secret_hash = p_new_secret_hash,
    claimed_at = v_now,
    last_seen_at = v_now
  WHERE device_id = p_device_id
    AND revoked_at IS NULL;

  RETURN QUERY SELECT true, 'relinked'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.relink_empty_profile_device(uuid, uuid, uuid, text, boolean, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.relink_empty_profile_device(uuid, uuid, uuid, text, boolean, text) TO service_role;

-- 10. ATOMIC MERGE PROFILES (deadlock-safe, preserves all visible marks, recomputes rollups)
DROP FUNCTION IF EXISTS public.merge_profiles(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.merge_profiles(uuid, uuid, uuid, text, text);
CREATE OR REPLACE FUNCTION public.merge_profiles(
  p_source_id uuid,
  p_target_id uuid,
  p_calling_device_id uuid,
  p_new_secret_hash text,
  p_expected_google_sub text DEFAULT NULL
)
RETURNS TABLE(merged boolean, reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first uuid;
  v_second uuid;
  v_src public.profiles%ROWTYPE;
  v_tgt public.profiles%ROWTYPE;
  v_dev public.devices%ROWTYPE;
  v_sub_owner uuid;
  v_now timestamptz := now();
  v_src_custom boolean := false;
  v_tgt_custom boolean := false;
  v_src_reg_folded text;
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
  v_sm public.marks%ROWTYPE;
  v_tm public.marks%ROWTYPE;
  v_tm_found boolean;
  v_target_code text;
  v_merged_row public.marks%ROWTYPE;
  v_src_newer boolean;
  v_custom jsonb;
  v_kv record;
  v_tkv_val jsonb;
  v_split_up jsonb;
  v_comp jsonb;
  v_sub jsonb;
  v_parent_key text;
  v_mode text;
  v_max_each numeric;
  v_weight numeric;
  v_count int;
  v_keys jsonb;
  v_key_prefix text;
  v_sub_key text;
  v_idx int;
  v_val numeric;
  v_sum numeric;
  v_any boolean;
  v_rollup_val numeric;
  v_is_default_mcq boolean;
  v_has_any_mcq boolean;
  v_src_sub_exists boolean;
BEGIN
  IF p_source_id IS NULL OR p_target_id IS NULL OR p_source_id = p_target_id THEN
    RETURN QUERY SELECT false, 'invalid_profiles'::text;
    RETURN;
  END IF;

  IF p_source_id < p_target_id THEN
    v_first := p_source_id;
    v_second := p_target_id;
  ELSE
    v_first := p_target_id;
    v_second := p_source_id;
  END IF;

  -- Global lock order: subjects(asc) -> profile(asc) -> google_sub -> profiles(asc) -> devices -> marks(asc) -> extra_marks(asc) -> reg_no
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || v_first::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('subjects:' || v_second::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('profile:' || v_first::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('profile:' || v_second::text, 0));

  IF p_expected_google_sub IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('google_sub:' || p_expected_google_sub, 0));
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = v_first FOR UPDATE;
  PERFORM 1 FROM public.profiles WHERE id = v_second FOR UPDATE;

  SELECT * INTO v_src FROM public.profiles WHERE id = p_source_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'source_missing'::text;
    RETURN;
  END IF;

  SELECT * INTO v_tgt FROM public.profiles WHERE id = p_target_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'target_missing'::text;
    RETURN;
  END IF;

  SELECT * INTO v_dev
  FROM public.devices
  WHERE device_id = p_calling_device_id
  FOR UPDATE;

  IF NOT FOUND OR v_dev.revoked_at IS NOT NULL OR v_dev.profile_id <> p_source_id THEN
    RETURN QUERY SELECT false, 'device_mismatch'::text;
    RETURN;
  END IF;

  -- Re-verify Google identity ownership inside locks so cross-tab unlink/re-link aborts cleanly
  IF p_expected_google_sub IS NOT NULL THEN
    SELECT ai.profile_id INTO v_sub_owner
    FROM public.auth_identities ai
    WHERE ai.provider = 'google' AND ai.provider_sub = p_expected_google_sub
    FOR UPDATE;
    IF v_sub_owner IS DISTINCT FROM p_target_id THEN
      RETURN QUERY SELECT false, 'google_link_changed'::text;
      RETURN;
    END IF;
  END IF;

  -- Refuse merge if source itself owns a Google identity
  SELECT EXISTS (
    SELECT 1 FROM public.auth_identities ai
    WHERE ai.profile_id = p_source_id AND ai.provider = 'google'
  ) INTO v_src_sub_exists;
  IF v_src_sub_exists THEN
    RETURN QUERY SELECT false, 'source_already_linked'::text;
    RETURN;
  END IF;

  -- Lock ALL existing marks and extra_marks rows for both profiles in deterministic order
  -- so concurrent same-profile UPDATEs cannot slip in before ON DELETE CASCADE.
  PERFORM 1
  FROM public.marks
  WHERE profile_id IN (p_source_id, p_target_id)
  ORDER BY profile_id, subject_code
  FOR UPDATE;

  PERFORM 1
  FROM public.extra_marks
  WHERE profile_id IN (p_source_id, p_target_id)
  ORDER BY profile_id, type
  FOR UPDATE;

  v_src_custom := COALESCE(v_src.has_custom_subjects, false)
    OR EXISTS (SELECT 1 FROM public.profile_subjects WHERE profile_id = p_source_id);
  v_tgt_custom := COALESCE(v_tgt.has_custom_subjects, false)
    OR EXISTS (SELECT 1 FROM public.profile_subjects WHERE profile_id = p_target_id);

  -- 1. Merge profile_subjects (target/cloud wins on lower(code) collision)
  IF v_src_custom OR v_tgt_custom THEN
    -- If target uses custom list and source used default curriculum, preserve any default subject
    -- that carries marks in source so those marks are never hidden/orphaned after merge.
    IF v_tgt_custom AND NOT v_src_custom THEN
      INSERT INTO public.profile_subjects (
        profile_id, code, short_name, full_name, trimester, sort_order, color_hex, split_up
      )
      SELECT
        p_target_id,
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
        CASE WHEN s.code IN ('MBA134', 'MBA236') THEN v_mcq_split_up ELSE v_base_split_up END
      FROM public.subjects s
      WHERE EXISTS (
        SELECT 1 FROM public.marks ms
        WHERE ms.profile_id = p_source_id
          AND lower(ms.subject_code) = lower(s.code)
          AND public._mark_row_has_data(ms)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.profile_subjects pst
        WHERE pst.profile_id = p_target_id
          AND lower(pst.code) = lower(s.code)
      )
      ON CONFLICT (profile_id, code) DO NOTHING;
    END IF;

    -- If source is custom and target is still on default curriculum, materialize target's defaults first
    IF v_src_custom AND NOT v_tgt_custom THEN
      INSERT INTO public.profile_subjects (
        profile_id, code, short_name, full_name, trimester, sort_order, color_hex, split_up
      )
      SELECT
        p_target_id,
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
        CASE WHEN s.code IN ('MBA134', 'MBA236') THEN v_mcq_split_up ELSE v_base_split_up END
      FROM public.subjects s
      ORDER BY s.trimester, s.sort_order
      ON CONFLICT (profile_id, code) DO NOTHING;
    END IF;

    -- Union any source profile_subjects whose lower(code) isn't already on target (cloud wins collisions)
    INSERT INTO public.profile_subjects (
      profile_id, code, short_name, full_name, trimester, sort_order, color_hex, split_up, is_archived, created_at, updated_at
    )
    SELECT
      p_target_id, ps.code, ps.short_name, ps.full_name, ps.trimester, ps.sort_order,
      ps.color_hex, ps.split_up, ps.is_archived, ps.created_at, ps.updated_at
    FROM public.profile_subjects ps
    WHERE ps.profile_id = p_source_id
      AND NOT EXISTS (
        SELECT 1 FROM public.profile_subjects pst
        WHERE pst.profile_id = p_target_id
          AND lower(pst.code) = lower(ps.code)
      )
    ON CONFLICT DO NOTHING;

    -- Unarchive any target subject that receives non-null marks from source so zero marks stay hidden
    UPDATE public.profile_subjects pst
    SET is_archived = false, updated_at = v_now
    WHERE pst.profile_id = p_target_id
      AND pst.is_archived = true
      AND EXISTS (
        SELECT 1 FROM public.marks ms
        WHERE ms.profile_id = p_source_id
          AND lower(ms.subject_code) = lower(pst.code)
          AND public._mark_row_has_data(ms)
      );

    UPDATE public.profiles
    SET has_custom_subjects = true
    WHERE id = p_target_id;
  END IF;

  -- 2. Merge marks row-by-row case-insensitively into target's canonical subject code
  --    (non-null beats null; both non-null -> newer updated_at wins; recompute rollups)
  FOR v_sm IN SELECT * FROM public.marks WHERE profile_id = p_source_id ORDER BY subject_code LOOP
    v_target_code := NULL;
    v_split_up := NULL;
    SELECT ps.code, ps.split_up INTO v_target_code, v_split_up
    FROM public.profile_subjects ps
    WHERE ps.profile_id = p_target_id
      AND lower(ps.code) = lower(v_sm.subject_code)
    LIMIT 1;

    IF v_target_code IS NULL THEN
      SELECT s.code INTO v_target_code
      FROM public.subjects s
      WHERE lower(s.code) = lower(v_sm.subject_code)
      LIMIT 1;
    END IF;
    v_target_code := COALESCE(v_target_code, v_sm.subject_code);

    SELECT * INTO v_tm
    FROM public.marks
    WHERE profile_id = p_target_id
      AND lower(subject_code) = lower(v_target_code)
    ORDER BY (subject_code = v_target_code) DESC, updated_at DESC
    LIMIT 1
    FOR UPDATE;
    v_tm_found := FOUND;

    IF NOT v_tm_found THEN
      v_merged_row := v_sm;
      v_merged_row.profile_id := p_target_id;
      v_merged_row.subject_code := v_target_code;
      v_custom := COALESCE(v_sm.custom_marks, '{}'::jsonb);
    ELSE
      v_src_newer := COALESCE(v_sm.updated_at, '-infinity'::timestamptz) > COALESCE(v_tm.updated_at, '-infinity'::timestamptz);

      v_merged_row := v_tm;
      v_merged_row.subject_code := v_target_code;
      v_merged_row.cia1 := CASE WHEN v_tm.cia1 IS NULL THEN v_sm.cia1 WHEN v_sm.cia1 IS NULL THEN v_tm.cia1 WHEN v_src_newer THEN v_sm.cia1 ELSE v_tm.cia1 END;
      v_merged_row.cia2 := CASE WHEN v_tm.cia2 IS NULL THEN v_sm.cia2 WHEN v_sm.cia2 IS NULL THEN v_tm.cia2 WHEN v_src_newer THEN v_sm.cia2 ELSE v_tm.cia2 END;
      v_merged_row.class_participation := CASE WHEN v_tm.class_participation IS NULL THEN v_sm.class_participation WHEN v_sm.class_participation IS NULL THEN v_tm.class_participation WHEN v_src_newer THEN v_sm.class_participation ELSE v_tm.class_participation END;
      v_merged_row.mcq1 := CASE WHEN v_tm.mcq1 IS NULL THEN v_sm.mcq1 WHEN v_sm.mcq1 IS NULL THEN v_tm.mcq1 WHEN v_src_newer THEN v_sm.mcq1 ELSE v_tm.mcq1 END;
      v_merged_row.mcq2 := CASE WHEN v_tm.mcq2 IS NULL THEN v_sm.mcq2 WHEN v_sm.mcq2 IS NULL THEN v_tm.mcq2 WHEN v_src_newer THEN v_sm.mcq2 ELSE v_tm.mcq2 END;
      v_merged_row.mcq3 := CASE WHEN v_tm.mcq3 IS NULL THEN v_sm.mcq3 WHEN v_sm.mcq3 IS NULL THEN v_tm.mcq3 WHEN v_src_newer THEN v_sm.mcq3 ELSE v_tm.mcq3 END;
      v_merged_row.mcq4 := CASE WHEN v_tm.mcq4 IS NULL THEN v_sm.mcq4 WHEN v_sm.mcq4 IS NULL THEN v_tm.mcq4 WHEN v_src_newer THEN v_sm.mcq4 ELSE v_tm.mcq4 END;
      v_merged_row.mcq5 := CASE WHEN v_tm.mcq5 IS NULL THEN v_sm.mcq5 WHEN v_sm.mcq5 IS NULL THEN v_tm.mcq5 WHEN v_src_newer THEN v_sm.mcq5 ELSE v_tm.mcq5 END;
      v_merged_row.cia3 := CASE WHEN v_tm.cia3 IS NULL THEN v_sm.cia3 WHEN v_sm.cia3 IS NULL THEN v_tm.cia3 WHEN v_src_newer THEN v_sm.cia3 ELSE v_tm.cia3 END;
      v_merged_row.end_sem := CASE WHEN v_tm.end_sem IS NULL THEN v_sm.end_sem WHEN v_sm.end_sem IS NULL THEN v_tm.end_sem WHEN v_src_newer THEN v_sm.end_sem ELSE v_tm.end_sem END;

      -- Union custom_marks JSONB keys (number beats null; both numbers -> newer row updated_at wins)
      v_custom := COALESCE(v_tm.custom_marks, '{}'::jsonb);
      FOR v_kv IN SELECT key, value FROM jsonb_each(COALESCE(v_sm.custom_marks, '{}'::jsonb)) LOOP
        v_tkv_val := v_custom -> v_kv.key;
        IF jsonb_typeof(v_kv.value) = 'number' THEN
          IF v_tkv_val IS NULL OR jsonb_typeof(v_tkv_val) <> 'number' OR v_src_newer THEN
            v_custom := jsonb_set(v_custom, ARRAY[v_kv.key], v_kv.value, true);
          END IF;
        ELSIF v_tkv_val IS NULL THEN
          v_custom := jsonb_set(v_custom, ARRAY[v_kv.key], 'null'::jsonb, true);
        END IF;
      END LOOP;
    END IF;

    -- Recompute rollups using the winning target split_up (or default split_up)
    v_is_default_mcq := upper(v_target_code) IN ('MBA134', 'MBA236') AND v_split_up IS NULL;
    v_has_any_mcq := (
      v_merged_row.mcq1 IS NOT NULL OR v_merged_row.mcq2 IS NOT NULL OR
      v_merged_row.mcq3 IS NOT NULL OR v_merged_row.mcq4 IS NOT NULL OR
      v_merged_row.mcq5 IS NOT NULL
    );

    IF v_is_default_mcq AND v_has_any_mcq THEN
      v_sum := 0;
      FOREACH v_val IN ARRAY ARRAY[v_merged_row.mcq1, v_merged_row.mcq2, v_merged_row.mcq3, v_merged_row.mcq4, v_merged_row.mcq5] LOOP
        IF v_val IS NOT NULL THEN
          v_sum := v_sum + (LEAST(GREATEST(v_val, 0), 15) / 5.0);
        END IF;
      END LOOP;
      v_merged_row.class_participation := round(v_sum, 1)::numeric(5,2);
    ELSIF v_split_up IS NOT NULL AND jsonb_typeof(v_split_up) = 'array' THEN
      FOR v_comp IN SELECT * FROM jsonb_array_elements(v_split_up) LOOP
        v_sub := v_comp->'subItems';
        IF v_sub IS NULL OR jsonb_typeof(v_sub) <> 'object' THEN
          CONTINUE;
        END IF;
        v_parent_key := v_comp->>'key';
        v_mode := COALESCE(v_sub->>'mode', 'avg');
        v_max_each := COALESCE((v_sub->>'maxEach')::numeric, 0);
        v_weight := COALESCE((v_comp->>'weight')::numeric, 0);
        v_count := COALESCE((v_sub->>'count')::int, 0);
        v_keys := v_sub->'keys';
        v_key_prefix := COALESCE(v_sub->>'keyPrefix', v_parent_key || '_sub');
        v_sum := 0;
        v_any := false;

        IF v_count > 0 AND v_max_each > 0 AND v_weight > 0 THEN
          FOR v_idx IN 1..v_count LOOP
            IF v_keys IS NOT NULL AND jsonb_typeof(v_keys) = 'array' AND jsonb_array_length(v_keys) >= v_idx THEN
              v_sub_key := v_keys->>(v_idx - 1);
            ELSIF v_parent_key = 'class_participation' AND v_count = 5 AND v_key_prefix = 'mcq' THEN
              v_sub_key := 'mcq' || v_idx::text;
            ELSE
              v_sub_key := v_key_prefix || v_idx::text;
            END IF;

            v_val := CASE v_sub_key
              WHEN 'cia1' THEN v_merged_row.cia1
              WHEN 'cia2' THEN v_merged_row.cia2
              WHEN 'class_participation' THEN v_merged_row.class_participation
              WHEN 'mcq1' THEN v_merged_row.mcq1
              WHEN 'mcq2' THEN v_merged_row.mcq2
              WHEN 'mcq3' THEN v_merged_row.mcq3
              WHEN 'mcq4' THEN v_merged_row.mcq4
              WHEN 'mcq5' THEN v_merged_row.mcq5
              WHEN 'cia3' THEN v_merged_row.cia3
              WHEN 'end_sem' THEN v_merged_row.end_sem
              ELSE CASE WHEN jsonb_typeof(v_custom->v_sub_key) = 'number' THEN (v_custom->>v_sub_key)::numeric ELSE NULL END
            END;
            IF v_val IS NOT NULL THEN
              v_sum := v_sum + LEAST(GREATEST(v_val, 0), v_max_each);
              v_any := true;
            END IF;
          END LOOP;

          IF v_any THEN
            IF v_mode = 'sum' THEN
              v_rollup_val := round(LEAST(v_sum, v_weight), 1);
            ELSE
              v_rollup_val := round((v_sum / (v_count * v_max_each)) * v_weight, 1);
            END IF;

            IF v_parent_key = 'cia1' THEN v_merged_row.cia1 := v_rollup_val;
            ELSIF v_parent_key = 'cia2' THEN v_merged_row.cia2 := v_rollup_val;
            ELSIF v_parent_key = 'class_participation' THEN v_merged_row.class_participation := v_rollup_val;
            ELSIF v_parent_key = 'cia3' THEN v_merged_row.cia3 := v_rollup_val;
            ELSIF v_parent_key = 'end_sem' THEN v_merged_row.end_sem := v_rollup_val;
            ELSE
              v_custom := jsonb_set(v_custom, ARRAY[v_parent_key], to_jsonb(v_rollup_val), true);
            END IF;
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF NOT v_tm_found THEN
      INSERT INTO public.marks (
        profile_id, subject_code, cia1, cia2, class_participation,
        mcq1, mcq2, mcq3, mcq4, mcq5, cia3, end_sem, custom_marks, updated_at
      )
      VALUES (
        p_target_id, v_target_code, v_merged_row.cia1, v_merged_row.cia2, v_merged_row.class_participation,
        v_merged_row.mcq1, v_merged_row.mcq2, v_merged_row.mcq3, v_merged_row.mcq4, v_merged_row.mcq5,
        v_merged_row.cia3, v_merged_row.end_sem,
        v_custom, GREATEST(COALESCE(v_sm.updated_at, v_now), v_now)
      );
    ELSE
      UPDATE public.marks
      SET
        subject_code = v_target_code,
        cia1 = v_merged_row.cia1,
        cia2 = v_merged_row.cia2,
        class_participation = v_merged_row.class_participation,
        mcq1 = v_merged_row.mcq1,
        mcq2 = v_merged_row.mcq2,
        mcq3 = v_merged_row.mcq3,
        mcq4 = v_merged_row.mcq4,
        mcq5 = v_merged_row.mcq5,
        cia3 = v_merged_row.cia3,
        end_sem = v_merged_row.end_sem,
        custom_marks = v_custom,
        updated_at = GREATEST(COALESCE(v_tm.updated_at, v_now), COALESCE(v_sm.updated_at, v_now), v_now)
      WHERE profile_id = p_target_id
        AND subject_code = v_tm.subject_code;
    END IF;
  END LOOP;

  -- 3. Merge extra_marks (non-null beats null; both non-null -> newer updated_at wins)
  INSERT INTO public.extra_marks (profile_id, type, marks, updated_at)
  SELECT p_target_id, es.type, es.marks, GREATEST(COALESCE(es.updated_at, v_now), v_now)
  FROM public.extra_marks es
  WHERE es.profile_id = p_source_id
  ON CONFLICT (profile_id, type) DO UPDATE
    SET
      marks = CASE
        WHEN public.extra_marks.marks IS NULL THEN EXCLUDED.marks
        WHEN EXCLUDED.marks IS NULL THEN public.extra_marks.marks
        WHEN EXCLUDED.updated_at > public.extra_marks.updated_at THEN EXCLUDED.marks
        ELSE public.extra_marks.marks
      END,
      updated_at = GREATEST(public.extra_marks.updated_at, EXCLUDED.updated_at, v_now);

  -- 4. Adopt missing profile metadata & recovery credentials (preserve PIN failure budget/lockout!)
  v_src_reg_folded := CASE WHEN v_src.reg_no IS NOT NULL AND btrim(v_src.reg_no) <> '' THEN lower(btrim(v_src.reg_no)) ELSE NULL END;
  IF v_src_reg_folded IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('reg_no:' || v_src_reg_folded, 0));
  END IF;

  UPDATE public.profiles
  SET
    name = CASE WHEN (name IS NULL OR btrim(name) = '') AND v_src.name IS NOT NULL AND btrim(v_src.name) <> '' THEN v_src.name ELSE name END,
    reg_no = CASE
      WHEN (reg_no IS NULL OR btrim(reg_no) = '') AND v_src_reg_folded IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.profiles p2
          WHERE p2.id <> p_target_id AND p2.id <> p_source_id
            AND p2.reg_no IS NOT NULL AND lower(btrim(p2.reg_no)) = v_src_reg_folded
        )
      THEN v_src.reg_no
      ELSE reg_no
    END,
    recovery_pin_hash = CASE WHEN recovery_pin_hash IS NULL THEN v_src.recovery_pin_hash ELSE recovery_pin_hash END,
    recovery_pin_failed_attempts = CASE WHEN recovery_pin_hash IS NULL AND v_src.recovery_pin_hash IS NOT NULL THEN v_src.recovery_pin_failed_attempts ELSE recovery_pin_failed_attempts END,
    recovery_pin_locked_at = CASE WHEN recovery_pin_hash IS NULL AND v_src.recovery_pin_hash IS NOT NULL THEN v_src.recovery_pin_locked_at ELSE recovery_pin_locked_at END,
    recovery_key_hash = CASE WHEN recovery_key_hash IS NULL THEN v_src.recovery_key_hash ELSE recovery_key_hash END,
    updated_at = v_now
  WHERE id = p_target_id;

  -- 5. Re-point all devices, support queries, and security events; drop stale sync codes
  UPDATE public.devices
  SET
    profile_id = p_target_id,
    secret_hash = CASE WHEN device_id = p_calling_device_id THEN p_new_secret_hash ELSE secret_hash END,
    claimed_at = CASE WHEN device_id = p_calling_device_id THEN v_now ELSE claimed_at END,
    last_seen_at = CASE WHEN device_id = p_calling_device_id THEN v_now ELSE last_seen_at END
  WHERE profile_id = p_source_id;

  UPDATE public.support_queries
  SET profile_id = p_target_id
  WHERE profile_id = p_source_id;

  UPDATE public.security_events
  SET profile_id = p_target_id
  WHERE profile_id = p_source_id;

  DELETE FROM public.sync_codes
  WHERE profile_id = p_source_id;

  -- 6. Delete merged source profile last inside the same transaction
  DELETE FROM public.profiles
  WHERE id = p_source_id;

  RETURN QUERY SELECT true, 'merged'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.merge_profiles(uuid, uuid, uuid, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_profiles(uuid, uuid, uuid, text, text) TO service_role;

-- 11. UPDATE get_dashboard_payload (adds googleLinked + googleEmail; never returns provider_sub)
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
  v_google_email text;
  v_google_linked boolean := false;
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

  SELECT true, ai.email
  INTO v_google_linked, v_google_email
  FROM public.auth_identities ai
  WHERE ai.profile_id = v_dev.profile_id
    AND ai.provider = 'google'
  LIMIT 1;
  v_google_linked := COALESCE(v_google_linked, false);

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
      'hasCustomSubjects', COALESCE(v_prof.has_custom_subjects, false),
      'googleLinked', v_google_linked,
      'googleEmail', v_google_email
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

-- 12. UPDATE save_device_mark (optional millisecond-truncated server-clock optimistic guard)
DROP FUNCTION IF EXISTS public.save_device_mark(uuid, text, jsonb, jsonb, text[], boolean, jsonb, timestamptz);
CREATE OR REPLACE FUNCTION public.save_device_mark(
  p_profile_id uuid,
  p_subject_code text,
  p_legacy_patch jsonb DEFAULT '{}'::jsonb,
  p_custom_patch jsonb DEFAULT '{}'::jsonb,
  p_provided_keys text[] DEFAULT '{}'::text[],
  p_is_mcq boolean DEFAULT false,
  p_rollups jsonb DEFAULT '[]'::jsonb,
  p_now timestamptz DEFAULT now(),
  p_expected_updated_at timestamptz DEFAULT NULL
)
RETURNS SETOF public.marks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.marks%ROWTYPE;
  v_existed boolean := false;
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

  SELECT *
  INTO v_row
  FROM public.marks
  WHERE profile_id = p_profile_id
    AND subject_code = p_subject_code
  FOR UPDATE;

  v_existed := FOUND;

  IF NOT v_existed THEN
    INSERT INTO public.marks (profile_id, subject_code, custom_marks, updated_at)
    VALUES (p_profile_id, p_subject_code, '{}'::jsonb, p_now)
    ON CONFLICT (profile_id, subject_code) DO NOTHING;

    SELECT *
    INTO v_row
    FROM public.marks
    WHERE profile_id = p_profile_id
      AND subject_code = p_subject_code
    FOR UPDATE;
  ELSIF p_expected_updated_at IS NOT NULL
    AND v_row.updated_at IS NOT NULL
    AND date_trunc('milliseconds', v_row.updated_at) > date_trunc('milliseconds', p_expected_updated_at) THEN
    -- Stale write rejected cleanly without overwriting newer server row
    RETURN NEXT v_row;
    RETURN;
  END IF;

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
    updated_at = GREATEST(p_now, now(), COALESCE(v_row.updated_at + interval '1 millisecond', p_now))
  WHERE profile_id = p_profile_id
    AND subject_code = p_subject_code
  RETURNING * INTO v_row;

  RETURN NEXT v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.save_device_mark(uuid, text, jsonb, jsonb, text[], boolean, jsonb, timestamptz, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_device_mark(uuid, text, jsonb, jsonb, text[], boolean, jsonb, timestamptz, timestamptz) TO service_role;

-- 13. EXACT PROFILE DATA CHECK RPC (no arbitrary row-count limit)
CREATE OR REPLACE FUNCTION public.profile_has_data(p_profile_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = p_profile_id AND COALESCE(p.has_custom_subjects, false) = true
    )
    OR EXISTS (
      SELECT 1 FROM public.extra_marks e
      WHERE e.profile_id = p_profile_id AND e.marks IS NOT NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.marks m
      WHERE m.profile_id = p_profile_id AND public._mark_row_has_data(m)
    )
  );
$$;

REVOKE ALL ON FUNCTION public.profile_has_data(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.profile_has_data(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
