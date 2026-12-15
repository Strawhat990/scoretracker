import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { allocateSyncCode } from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/sync/create" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rl = await checkRateLimit(`sync_create:${auth.profileId}`, 10, 900);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many sync codes generated. Please wait a few minutes." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();
    const allocated = await allocateSyncCode(supabase, auth.profileId);
    if (!allocated.ok) {
      return NextResponse.json({ error: allocated.error }, { status: 500 });
    }
    const code = allocated.code;

    await logSecurityEventBackground({
      eventType: "sync_code_created",
      profileId: auth.profileId,
      deviceId: auth.deviceId,
      ipHash: getClientIpHash(req),
    });

    return NextResponse.json(
      { code, expiresInSeconds: 600 },
      { headers: { "Cache-Control": "private, no-store, no-cache, must-revalidate" } }
    );
  } catch (err) {
    logEvent("error", "sync_create_error", {
      requestId,
      route: "/api/sync/create",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
