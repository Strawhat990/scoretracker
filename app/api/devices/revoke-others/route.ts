import { NextResponse } from "next/server";
import { authenticateDeviceCookieOnly, isExpectedProfileMismatch } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

/**
 * Revokes every other active device linked to the caller's profile while keeping
 * the current HttpOnly-cookie session alive. Cookie-only so stale fallback headers
 * cannot kick out an active browser session.
 */
export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/devices/revoke-others" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403, headers: NO_STORE_HEADERS });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415, headers: NO_STORE_HEADERS });
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`revoke_others_mem:${ipHash}`, 15, 60);
    if (!memRl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(memRl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const auth = await authenticateDeviceCookieOnly(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    }
    if (isExpectedProfileMismatch(req, auth.profileId)) {
      return NextResponse.json(
        {
          error: "Active account changed in another tab. Refreshing latest session.",
          conflict: true,
          profileChanged: true,
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const rl = await checkRateLimit(`revoke_others:${auth.profileId}`, 5, 900, true);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many device revocation requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const supabase = getSupabaseAdmin();
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("devices")
      .update({ revoked_at: now })
      .eq("profile_id", auth.profileId)
      .neq("device_id", auth.deviceId)
      .is("revoked_at", null)
      .select("device_id");

    if (error) {
      logEvent("error", "devices_revoke_others_failed", {
        requestId,
        route: "/api/devices/revoke-others",
        error: error.message,
      });
      return NextResponse.json(
        { error: "Failed to sign out other devices" },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    const revokedCount = Array.isArray(data) ? data.length : 0;

    await logSecurityEventBackground({
      eventType: "devices_revoked_others",
      profileId: auth.profileId,
      deviceId: auth.deviceId,
      ipHash,
      metadata: { revokedCount },
    });

    return NextResponse.json({ ok: true, revokedCount }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    logEvent("error", "devices_revoke_others_error", {
      requestId,
      route: "/api/devices/revoke-others",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
