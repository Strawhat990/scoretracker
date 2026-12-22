-- ============================================================
-- Case 3 empty-browser relink orphan cleanup (additive, idempotent)
-- Deletes p_source_id ONLY when p_copy_meta = true AND p_source_id is
-- completely empty and unreferenced (no devices, auth_identities,
-- support_queries, security_events, sync_codes, recovery PIN/key, or data).
-- use_cloud (p_copy_meta = false) never deletes p_source_id.
-- ============================================================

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

  IF p_copy_meta THEN
    DELETE FROM public.profiles p
    WHERE p.id = p_source_id
      AND p.recovery_pin_hash IS NULL
      AND p.recovery_key_hash IS NULL
      AND NOT public.profile_has_data(p_source_id)
      AND NOT EXISTS (SELECT 1 FROM public.devices d WHERE d.profile_id = p_source_id)
      AND NOT EXISTS (SELECT 1 FROM public.auth_identities ai WHERE ai.profile_id = p_source_id)
      AND NOT EXISTS (SELECT 1 FROM public.support_queries sq WHERE sq.profile_id = p_source_id)
      AND NOT EXISTS (SELECT 1 FROM public.security_events se WHERE se.profile_id = p_source_id)
      AND NOT EXISTS (SELECT 1 FROM public.sync_codes sc WHERE sc.profile_id = p_source_id);
  END IF;

  RETURN QUERY SELECT true, 'relinked'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.relink_empty_profile_device(uuid, uuid, uuid, text, boolean, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.relink_empty_profile_device(uuid, uuid, uuid, text, boolean, text) TO service_role;
