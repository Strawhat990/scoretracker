import { NextResponse } from "next/server";
import { attachSessionCookie, authenticateDeviceCookieOnly } from "@/lib/server/auth";
import { generateDeviceSecret, getClientIpHash, sha256Hex } from "@/lib/server/crypto";
import { loadDashboardForAuth } from "@/lib/server/dashboardLoader";
import { getGoogleAuthEnv } from "@/lib/server/env";
import {
  OAUTH_DONE_COOKIE_NAME,
  clearOAuthCookie,
  consumeOAuthNonce,
  readSignedCookie,
  verifyOAuthDoneToken,
} from "@/lib/server/googleAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

function jsonClearingDone(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>
) {
  const res = NextResponse.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...(extraHeaders ?? {}) },
  });
  clearOAuthCookie(res, OAUTH_DONE_COOKIE_NAME);
  return res;
}

/**
 * Cookie-only post-redirect handoff that verifies and consumes the single-use
 * `mba_oauth_done` cookie minted by `/callback`, rotates the device backup secret,
 * and returns fresh `{ deviceId, profileId, deviceSecret, dashboard }`.
 * Prevents spoofed `/?auth=linked` phishing links from rotating secrets or
 * showing false backup confirmation banners.
 */
export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    if (!getGoogleAuthEnv()) {
      return jsonClearingDone(
        { error: "Google sign-in is not enabled on this deployment" },
        503
      );
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`google_complete:${ipHash}`, 25, 60);
    if (!memRl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(memRl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    // Strictly ignore x-device-id / x-device-secret headers so stale localStorage cannot override cookie
    const auth = await authenticateDeviceCookieOnly(req);
    if (!auth) {
      return jsonClearingDone({ error: "Unauthorized" }, 401);
    }

    const dbRl = await checkRateLimit(`google_complete:${ipHash}`, 20, 900, true);
    if (!dbRl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(dbRl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const donePayload = verifyOAuthDoneToken(readSignedCookie(req, OAUTH_DONE_COOKIE_NAME));
    if (!donePayload || donePayload.did !== auth.deviceId || donePayload.pid !== auth.profileId) {
      return jsonClearingDone(
        { error: "Sign-in verification expired or was not completed. Your marks are unchanged." },
        400
      );
    }

    const supabase = getSupabaseAdmin();
    const consumed = await consumeOAuthNonce(supabase, donePayload.jti, donePayload.exp);
    if (!consumed) {
      return jsonClearingDone(
        { error: "Sign-in verification was already completed." },
        409
      );
    }

    const newSecret = generateDeviceSecret();
    const newSecretHash = sha256Hex(newSecret);
    const now = new Date().toISOString();

    const { data: updated, error: updErr } = await supabase
      .from("devices")
      .update({
        secret_hash: newSecretHash,
        claimed_at: now,
        last_seen_at: now,
      })
      .eq("device_id", auth.deviceId)
      .is("revoked_at", null)
      .select("device_id, profile_id")
      .maybeSingle();

    if (updErr || !updated) {
      logEvent("error", "google_complete_rotate_failed", {
        requestId,
        error: updErr?.message ?? "device_missing_or_revoked",
      });
      return jsonClearingDone(
        { error: "Could not finalize sign-in" },
        updErr ? 500 : 401
      );
    }

    const loaded = await loadDashboardForAuth(supabase, {
      ...auth,
      profileId: updated.profile_id,
      lastSeenAt: now,
      secretHash: newSecretHash,
    });

    if (!loaded.ok) {
      logEvent("error", "google_complete_dashboard_failed", {
        requestId,
        error: loaded.error,
      });
      return jsonClearingDone(
        { error: "Signed in, but failed to load dashboard. Please reload." },
        500
      );
    }

    const res = jsonClearingDone(
      {
        ok: true,
        outcome: donePayload.outcome,
        deviceId: auth.deviceId,
        profileId: updated.profile_id,
        deviceSecret: newSecret,
        dashboard: loaded.data,
      },
      200
    );
    attachSessionCookie(res, auth.deviceId, newSecretHash);
    return res;
  } catch (err) {
    logEvent("error", "google_complete_error", {
      requestId,
      route: "/api/auth/google/complete",
      err,
    });
    return jsonClearingDone({ error: "Internal server error" }, 500);
  }
}
