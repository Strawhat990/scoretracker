import { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/server/env";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  let ipHash = "unknown";
  try {
    ipHash = getClientIpHash(req);
  } catch {
    /* ignore in degraded env */
  }

  const rl = checkMemoryRateLimit(`health:${ipHash}`, 120, 60);
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, status: "rate_limited" },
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
    getServerEnv();
    const supabase = getSupabaseAdmin();
    const { error } = await supabase
      .from("subjects")
      .select("code", { head: true, count: "exact" })
      .limit(1);

    const latencyMs = Date.now() - startedAt;
    if (error) {
      logEvent("error", "health_check_failed", {
        requestId,
        route: "/api/health",
        latencyMs,
        dbError: error.message,
      });
      return NextResponse.json(
        { ok: false, status: "degraded", ts: new Date().toISOString() },
        {
          status: 503,
          headers: {
            "Cache-Control": "private, no-store, no-cache, must-revalidate",
            "x-request-id": requestId,
          },
        }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        status: "healthy",
        latencyMs,
        ts: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "private, no-store, no-cache, must-revalidate",
          "x-request-id": requestId,
        },
      }
    );
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    logEvent("error", "health_check_error", {
      requestId,
      route: "/api/health",
      latencyMs,
      err,
    });
    return NextResponse.json(
      { ok: false, status: "degraded", ts: new Date().toISOString() },
      {
        status: 503,
        headers: {
          "Cache-Control": "private, no-store, no-cache, must-revalidate",
          "x-request-id": requestId,
        },
      }
    );
  }
}
