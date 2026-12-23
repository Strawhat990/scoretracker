import { NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, authenticateDevice } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { clearAllOAuthCookies } from "@/lib/server/googleAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

/**
 * Expires the HttpOnly device session cookie (and revokes the caller's device row
 * on server when authenticated) so reload starts cleanly on a fresh profile.
 */
export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!verifySameOrigin(req)) {
    logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/session/reset" });
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }
  if (!verifyJsonContentType(req)) {
    return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
  }

  let ipHash = "unknown";
  try {
    ipHash = getClientIpHash(req);
  } catch {
    /* ignore missing secret in isolated unit tests */
  }
  const rl = checkMemoryRateLimit(`session_reset:${ipHash}`, 20, 60);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many reset requests. Please pause briefly." },
      {
        status: 429,
        headers: {
          "Retry-After": String(rl.retryAfterSeconds),
          "Cache-Control": "private, no-store, no-cache, must-revalidate",
          "x-request-id": requestId,
        },
      }
    );
  }

  try {
    const auth = await authenticateDevice(req).catch(() => null);
    if (auth) {
      const dbRl = await checkRateLimit(`session_reset:${auth.deviceId}`, 10, 900, false);
      if (!dbRl.allowed) {
        return NextResponse.json(
          { error: "Too many reset requests. Please pause briefly." },
          {
            status: 429,
            headers: {
              "Retry-After": String(dbRl.retryAfterSeconds),
              "Cache-Control": "private, no-store, no-cache, must-revalidate",
              "x-request-id": requestId,
            },
          }
        );
      }
      const supabase = getSupabaseAdmin();
      const devTable = supabase.from("devices") as unknown as {
        update?: (patch: Record<string, unknown>) => {
          eq: (col: string, val: string) => PromiseLike<{ error?: { message: string } | null }>;
        };
      };
      if (typeof devTable?.update === "function") {
        const res = await devTable
          .update({ revoked_at: new Date().toISOString() })
          .eq("device_id", auth.deviceId);
        if (res?.error) {
          logEvent("warn", "session_reset_device_revoke_failed", {
            requestId,
            error: res.error.message,
          });
        }
      }
      await logSecurityEventBackground({
        eventType: "session_reset",
        profileId: auth.profileId,
        deviceId: auth.deviceId,
        ipHash: ipHash === "unknown" ? null : ipHash,
      });
    }
  } catch {
    /* always clear local cookie even if DB revocation unavailable */
  }

  const res = NextResponse.json(
    { ok: true },
    {
      headers: {
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "x-request-id": requestId,
      },
    }
  );
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  clearAllOAuthCookies(res);
  return res;
}
