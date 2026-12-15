import { NextResponse } from "next/server";
import { attachSessionCookie } from "@/lib/server/auth";
import { getClientIpHash } from "@/lib/server/crypto";
import { authenticateAndLoadDashboard } from "@/lib/server/dashboardLoader";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);
  try {
    let ipHash = "unknown";
    try {
      ipHash = getClientIpHash(req);
    } catch {
      /* ignore missing secret in isolated unit tests */
    }
    const ipBurstRl = checkMemoryRateLimit(`dashboard_ip:${ipHash}`, 240, 60);
    if (!ipBurstRl.allowed) {
      return NextResponse.json(
        { error: "Too many refresh requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(ipBurstRl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();
    const result = await authenticateAndLoadDashboard(supabase, req);

    if (!result.authenticated) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const burstRl = checkMemoryRateLimit(`dashboard_read:${result.auth.deviceId}`, 120, 60);
    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many refresh requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(burstRl.retryAfterSeconds) } }
      );
    }

    if (result.loadError || !result.data) {
      logEvent("error", "dashboard_load_failed", {
        requestId,
        route: "/api/dashboard",
        durationMs: Date.now() - startedAt,
        subjErr: result.loadError?.subjErr,
        marksErr: result.loadError?.marksErr,
        profErr: result.loadError?.profErr,
        extraErr: result.loadError?.extraErr,
      });
      return NextResponse.json({ error: "Failed to load grade data" }, { status: 500 });
    }

    const res = NextResponse.json(result.data, {
      headers: {
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
      },
    });

    if (result.auth.via === "header" || result.auth.needsCookieRefresh) {
      attachSessionCookie(res, result.auth.deviceId, result.auth.secretHash);
    }

    return res;
  } catch (err) {
    logEvent("error", "dashboard_error", {
      requestId,
      route: "/api/dashboard",
      durationMs: Date.now() - startedAt,
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
