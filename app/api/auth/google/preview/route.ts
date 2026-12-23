import { NextResponse } from "next/server";
import { authenticateDeviceCookieOnly } from "@/lib/server/auth";
import { getClientIpHash } from "@/lib/server/crypto";
import { isGoogleAuthEnabled } from "@/lib/server/env";
import {
  GOOGLE_PENDING_COOKIE_NAME,
  clearOAuthCookie,
  readSignedCookie,
  verifyPendingLinkToken,
} from "@/lib/server/googleAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    if (!isGoogleAuthEnabled()) {
      return NextResponse.json(
        { error: "Google sign-in is not enabled on this deployment" },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`google_preview:${ipHash}`, 25, 60);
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

    const dbRl = await checkRateLimit(`google_preview:${auth.deviceId}`, 20, 900, true);
    if (!dbRl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(dbRl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const pending = verifyPendingLinkToken(readSignedCookie(req, GOOGLE_PENDING_COOKIE_NAME));
    if (!pending || pending.did !== auth.deviceId || pending.sid !== auth.profileId) {
      const res = NextResponse.json(
        { error: "Sign-in conflict session expired. Please try signing in again." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
      clearOAuthCookie(res, GOOGLE_PENDING_COOKIE_NAME);
      return res;
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc("preview_profile_merge", {
      p_source_id: pending.sid,
      p_target_id: pending.tid,
    });

    if (error || !data || typeof data !== "object") {
      logEvent("error", "google_preview_rpc_failed", {
        requestId,
        error: error?.message ?? "empty_preview",
      });
      return NextResponse.json(
        { error: "Could not load account comparison. Please try again." },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        googleEmail: pending.email,
        googleName: pending.name,
        preview: data,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logEvent("error", "google_preview_error", {
      requestId,
      route: "/api/auth/google/preview",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
