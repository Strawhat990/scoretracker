import { NextResponse } from "next/server";
import { attachSessionCookie, authenticateDeviceCookieOnly } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getGoogleAuthEnv } from "@/lib/server/env";
import {
  GOOGLE_PENDING_COOKIE_NAME,
  OAUTH_DONE_COOKIE_NAME,
  OAUTH_DONE_TTL_SECONDS,
  OAUTH_STATE_COOKIE_NAME,
  attachOAuthCookie,
  clearOAuthCookie,
  consumeOAuthNonce,
  exchangeGoogleCode,
  generateRandomBase64Url,
  readSignedCookie,
  reconcileGoogleIdentityForDevice,
  resolveSafeAuthOrigin,
  safeAuthRedirect,
  signOAuthDoneToken,
  timingSafeEqualString,
  verifyGoogleIdToken,
  verifyOAuthStateToken,
} from "@/lib/server/googleAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

function redirectClearingState(
  origin: string,
  outcome: Parameters<typeof safeAuthRedirect>[1],
  reason?: Parameters<typeof safeAuthRedirect>[2]
): NextResponse {
  const res = safeAuthRedirect(origin, outcome, reason);
  clearOAuthCookie(res, OAUTH_STATE_COOKIE_NAME);
  return res;
}

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  const fallbackOrigin = resolveSafeAuthOrigin(req);

  try {
    const googleEnv = getGoogleAuthEnv();
    if (!googleEnv) {
      const res = NextResponse.json(
        { error: "Google sign-in is not enabled on this deployment" },
        { status: 503, headers: { "Cache-Control": "private, no-store, no-cache, must-revalidate" } }
      );
      clearOAuthCookie(res, OAUTH_STATE_COOKIE_NAME);
      return res;
    }

    const origin = googleEnv.redirectOrigin;
    const url = new URL(req.url);
    const providerErr = url.searchParams.get("error");
    if (providerErr) {
      return redirectClearingState(
        origin,
        "error",
        providerErr === "access_denied" ? "cancelled" : "provider_error"
      );
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`google_cb_mem:${ipHash}`, 20, 60);
    if (!memRl.allowed) {
      return redirectClearingState(origin, "error", "rate_limited");
    }

    const [ipRl, globalRl] = await Promise.all([
      checkRateLimit(`google_cb:${ipHash}`, 15, 900, true),
      checkRateLimit("google_cb_global", 400, 900, true),
    ]);
    if (!ipRl.allowed || !globalRl.allowed) {
      return redirectClearingState(origin, "error", "rate_limited");
    }

    const rawStateCookie = readSignedCookie(req, OAUTH_STATE_COOKIE_NAME);
    const statePayload = verifyOAuthStateToken(rawStateCookie);
    if (!statePayload) {
      return redirectClearingState(origin, "error", "expired");
    }

    const returnedState = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    if (
      !returnedState ||
      !code ||
      code.length > 2048 ||
      !timingSafeEqualString(returnedState, statePayload.state)
    ) {
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        ipHash,
        metadata: { reason: "state_mismatch" },
      });
      return redirectClearingState(origin, "error", "invalid_state");
    }

    const auth = await authenticateDeviceCookieOnly(req);
    if (!auth || auth.deviceId !== statePayload.did || auth.profileId !== statePayload.pid) {
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        deviceId: auth?.deviceId ?? null,
        profileId: auth?.profileId ?? null,
        ipHash,
        metadata: { reason: "device_mismatch" },
      });
      return redirectClearingState(origin, "error", "invalid_state");
    }

    const supabase = getSupabaseAdmin();
    const consumed = await consumeOAuthNonce(supabase, statePayload.jti, statePayload.exp);
    if (!consumed) {
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        deviceId: auth.deviceId,
        profileId: auth.profileId,
        ipHash,
        metadata: { reason: "state_replayed" },
      });
      return redirectClearingState(origin, "error", "expired");
    }

    const exchanged = await exchangeGoogleCode(code, statePayload.cv, googleEnv);
    if (!exchanged.ok) {
      logEvent("warn", "google_token_exchange_failed", {
        requestId,
        error: exchanged.error,
      });
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        deviceId: auth.deviceId,
        profileId: auth.profileId,
        ipHash,
        metadata: { reason: "token_exchange_failed" },
      });
      return redirectClearingState(origin, "error", "provider_error");
    }

    const verified = await verifyGoogleIdToken(
      exchanged.idToken,
      statePayload.nonce,
      googleEnv
    );
    if (!verified.ok) {
      logEvent("warn", "google_id_token_rejected", {
        requestId,
        reason: verified.error,
      });
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        deviceId: auth.deviceId,
        profileId: auth.profileId,
        ipHash,
        metadata: { reason: verified.error },
      });
      return redirectClearingState(origin, "error", "token_invalid");
    }

    const result = await reconcileGoogleIdentityForDevice({
      supabase,
      auth,
      claims: verified.claims,
      ipHash,
      requestId,
      route: "/api/auth/google/callback",
    });

    if (result.kind === "error") {
      return redirectClearingState(origin, "error", result.reason);
    }

    if (result.kind === "conflict") {
      const res = redirectClearingState(origin, "conflict");
      attachOAuthCookie(res, GOOGLE_PENDING_COOKIE_NAME, result.pendingToken);
      return res;
    }

    const res = redirectClearingState(origin, result.kind);
    const doneToken = signOAuthDoneToken({
      jti: generateRandomBase64Url(24),
      did: auth.deviceId,
      pid: result.profileId,
      outcome: result.kind,
      exp: Math.floor(Date.now() / 1000) + OAUTH_DONE_TTL_SECONDS,
    });
    attachOAuthCookie(res, OAUTH_DONE_COOKIE_NAME, doneToken, OAUTH_DONE_TTL_SECONDS);
    attachSessionCookie(res, auth.deviceId, result.secretHash);
    return res;
  } catch (err) {
    logEvent("error", "google_oauth_callback_error", {
      requestId,
      route: "/api/auth/google/callback",
      err,
    });
    return redirectClearingState(fallbackOrigin, "error", "server_error");
  }
}
