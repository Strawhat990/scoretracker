import { NextResponse } from "next/server";
import { authenticateDeviceCookieOnly } from "@/lib/server/auth";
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
 * Removes the Google link from the authenticated profile. The profile and all
 * marks stay completely intact and continue working anonymously.
 * Intentionally stays live even if GOOGLE_AUTH_ENABLED=0 for privacy control.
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

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`google_unlink_mem:${ipHash}`, 15, 60);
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

    const rl = await checkRateLimit(`google_unlink:${auth.profileId}`, 10, 900, true);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many unlink requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const supabase = getSupabaseAdmin();
    const { error } = await supabase
      .from("auth_identities")
      .delete()
      .eq("profile_id", auth.profileId)
      .eq("provider", "google");

    if (error) {
      logEvent("error", "google_unlink_failed", {
        requestId,
        error: error.message,
      });
      return NextResponse.json(
        { error: "Failed to unlink Google account" },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    await logSecurityEventBackground({
      eventType: "google_unlink",
      profileId: auth.profileId,
      deviceId: auth.deviceId,
      ipHash,
      metadata: { provider: "google" },
    });

    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    logEvent("error", "google_unlink_error", {
      requestId,
      route: "/api/auth/google/unlink",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
