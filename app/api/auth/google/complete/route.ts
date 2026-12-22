import { NextResponse } from "next/server";
import { attachSessionCookie, authenticateDeviceCookieOnly } from "@/lib/server/auth";
import { generateDeviceSecret, getClientIpHash, sha256Hex } from "@/lib/server/crypto";
import { loadDashboardForAuth } from "@/lib/server/dashboardLoader";
import { getGoogleAuthEnv } from "@/lib/server/env";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

/**
 * Cookie-only post-redirect handoff that rotates the device backup secret and
 * returns fresh `{ deviceId, profileId, deviceSecret, dashboard }` so localStorage
 * never keeps stale credentials or leaks secrets through redirect query params.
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
      return NextResponse.json(
        { error: "Google sign-in is not enabled on this deployment" },
        { status: 503, headers: NO_STORE_HEADERS }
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
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    }

    const supabase = getSupabaseAdmin();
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
      return NextResponse.json(
        { error: "Could not finalize sign-in" },
        { status: updErr ? 500 : 401, headers: NO_STORE_HEADERS }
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
      return NextResponse.json(
        { error: "Signed in, but failed to load dashboard. Please reload." },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    const res = NextResponse.json(
      {
        ok: true,
        deviceId: auth.deviceId,
        profileId: updated.profile_id,
        deviceSecret: newSecret,
        dashboard: loaded.data,
      },
      { headers: NO_STORE_HEADERS }
    );
    attachSessionCookie(res, auth.deviceId, newSecretHash);
    return res;
  } catch (err) {
    logEvent("error", "google_complete_error", {
      requestId,
      route: "/api/auth/google/complete",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
