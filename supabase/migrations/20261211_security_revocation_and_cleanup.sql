-- Additive, non-blocking security hardening migration:
-- 1. Server-side admin session revocation table (invalidates logged-out admin tokens before exp)
-- 2. Drop unused legacy SQL sync functions that relied on non-CSPRNG random()

CREATE TABLE IF NOT EXISTS public.admin_revoked_tokens (
  jti text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_revoked_tokens_expires_at_idx
  ON public.admin_revoked_tokens(expires_at);

ALTER TABLE public.admin_revoked_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.admin_revoked_tokens FROM public, anon, authenticated;
GRANT ALL ON public.admin_revoked_tokens TO service_role;

-- Legacy functions replaced by app/api/sync/* + lib/server/marksHelpers.ts (crypto.randomInt + HMAC)
DROP FUNCTION IF EXISTS public.create_sync_code(uuid);
DROP FUNCTION IF EXISTS public.redeem_sync_code(text, uuid);
