import { NextResponse } from "next/server";
import { attachSessionCookie, authenticateDeviceCookieOnly } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { generateDeviceSecret, getClientIpHash, sha256Hex } from "@/lib/server/crypto";
import { loadDashboardForAuth } from "@/lib/server/dashboardLoader";
import { getFirebaseAuthEnv } from "@/lib/server/env";
import {
  GOOGLE_PENDING_COOKIE_NAME,
  attachOAuthCookie,
  consumeOAuthNonce,
  reconcileGoogleIdentityForDevice,
  verifyFirebaseGoogleIdToken,
} from "@/lib/server/googleAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { firebaseGoogleAuthSchema, readJsonBody } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
  "Referrer-Policy": "no-referrer",
};

function jsonNoStore(body: Record<string, unknown>, status = 200, extraHeaders?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...(extraHeaders ?? {}) },
  });
}

function mapReconcileErrorMessage(reason: string): string {
  switch (reason) {
    case "already_linked_other":
      return "This profile is already linked to another Google account. Unlink it first.";
    case "expired":
      return "Sign-in state changed in another tab. Please try again.";
    case "provider_error":
      return "Google couldn't complete sign-in right now. Your browser data is unchanged.";
    default:
      return "Could not complete Google sign-in. Your current marks are unchanged.";
  }
}

/**
 * Cookie-only Firebase Auth ID token exchange. Verifies Google identity via
 * Firebase securetoken JWKS, consumes a single-use token digest replay guard,
 * runs the shared Cases 1-5 reconciliation RPCs, and issues the rotated
 * `mba_device_session` HttpOnly cookie so Firebase never becomes a second session.
 */
export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      return jsonNoStore({ error: "Forbidden origin" }, 403);
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return jsonNoStore({ error: "Unsupported content type" }, 415);
    }

    const fbEnv = getFirebaseAuthEnv();
    if (!fbEnv) {
      return jsonNoStore(
        { error: "Firebase Google sign-in is not enabled on this deployment" },
        503
      );
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`google_fb_mem:${ipHash}`, 20, 60);
    if (!memRl.allowed) {
      return jsonNoStore(
        { ok: false, outcome: "error", reason: "rate_limited", error: "Too many sign-in attempts. Please wait a few minutes." },
        429,
        { "Retry-After": String(memRl.retryAfterSeconds) }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 12_288 });
    if (!bodyResult.ok) {
      return jsonNoStore({ error: bodyResult.error }, bodyResult.status);
    }
    const parsed = firebaseGoogleAuthSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return jsonNoStore(
        { ok: false, outcome: "error", reason: "token_invalid", error: "Invalid sign-in token" },
        400
      );
    }

    const [ipRl, globalRl] = await Promise.all([
      checkRateLimit(`google_fb:${ipHash}`, 15, 900, true),
      checkRateLimit("google_fb_global", 400, 900, true),
    ]);
    if (!ipRl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(ipRl.retryAfterSeconds, globalRl.retryAfterSeconds);
      return jsonNoStore(
        { ok: false, outcome: "error", reason: "rate_limited", error: "Too many sign-in attempts. Please wait a few minutes." },
        429,
        { "Retry-After": String(retryAfter) }
      );
    }

    // Strictly ignore x-device-id / x-device-secret headers so stale localStorage cannot hijack linking
    const auth = await authenticateDeviceCookieOnly(req);
    if (!auth) {
      return jsonNoStore(
        { ok: false, outcome: "error", reason: "no_session", error: "Browser session wasn't ready yet. Wait a moment and try again." },
        401
      );
    }

    const verified = await verifyFirebaseGoogleIdToken(parsed.data.idToken, fbEnv.projectId);
    if (!verified.ok) {
      logEvent("warn", "firebase_google_token_rejected", {
        requestId,
        reason: verified.error,
      });
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        deviceId: auth.deviceId,
        profileId: auth.profileId,
        ipHash,
        metadata: { provider: "firebase_google", reason: verified.error },
      });
      return jsonNoStore(
        {
          ok: false,
          outcome: "error",
          reason: "token_invalid",
          error: "Could not verify your Google account. Make sure your email is verified and try again.",
        },
        401
      );
    }

    const supabase = getSupabaseAdmin();
    // Replay-protect verified ID tokens until expiration (only after signature/claims pass)
    const tokenNonce = sha256Hex(`fb_id_token:${parsed.data.idToken}`);
    const consumed = await consumeOAuthNonce(supabase, tokenNonce, verified.claims.exp);
    if (!consumed) {
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        deviceId: auth.deviceId,
        profileId: auth.profileId,
        ipHash,
        metadata: { provider: "firebase_google", reason: "token_replayed" },
      });
      return jsonNoStore(
        {
          ok: false,
          outcome: "error",
          reason: "expired",
          error: "Sign-in token was already used or expired. Please try again.",
        },
        409
      );
    }

    const result = await reconcileGoogleIdentityForDevice({
      supabase,
      auth,
      claims: verified.claims,
      ipHash,
      requestId,
      route: "/api/auth/google/firebase",
    });

    if (result.kind === "error") {
      return jsonNoStore(
        {
          ok: false,
          outcome: "error",
          reason: result.reason,
          error: mapReconcileErrorMessage(result.reason),
        },
        result.status
      );
    }

    if (result.kind === "conflict") {
      const res = jsonNoStore({ ok: true, outcome: "conflict" }, 200);
      attachOAuthCookie(res, GOOGLE_PENDING_COOKIE_NAME, result.pendingToken);
      return res;
    }

    // Rotate device backup secret once for Cases 1-2 (Case 3 already rotated atomically in SQL)
    let activeSecret = result.newSecret;
    let activeSecretHash = result.secretHash;
    const now = new Date().toISOString();

    if (!result.rotatedInDb) {
      activeSecret = generateDeviceSecret();
      activeSecretHash = sha256Hex(activeSecret);
      const { data: updated, error: updErr } = await supabase
        .from("devices")
        .update({
          secret_hash: activeSecretHash,
          claimed_at: now,
          last_seen_at: now,
        })
        .eq("device_id", auth.deviceId)
        .is("revoked_at", null)
        .select("device_id, profile_id")
        .maybeSingle();

      if (updErr || !updated) {
        logEvent("error", "firebase_google_rotate_failed", {
          requestId,
          error: updErr?.message ?? "device_missing_or_revoked",
        });
        return jsonNoStore(
          {
            ok: false,
            outcome: "error",
            reason: "server_error",
            error: "Could not finalize sign-in",
          },
          updErr ? 500 : 401
        );
      }
    }

    const loaded = await loadDashboardForAuth(supabase, {
      ...auth,
      profileId: result.profileId,
      lastSeenAt: now,
      secretHash: activeSecretHash,
    });

    const res = jsonNoStore(
      {
        ok: true,
        outcome: result.kind,
        deviceId: auth.deviceId,
        profileId: result.profileId,
        ...(activeSecret ? { deviceSecret: activeSecret } : {}),
        ...(loaded.ok ? { dashboard: loaded.data } : {}),
      },
      200
    );
    attachSessionCookie(res, auth.deviceId, activeSecretHash);
    return res;
  } catch (err) {
    logEvent("error", "firebase_google_auth_error", {
      requestId,
      route: "/api/auth/google/firebase",
      err,
    });
    return jsonNoStore(
      { ok: false, outcome: "error", reason: "server_error", error: "Internal server error" },
      500
    );
  }
}
