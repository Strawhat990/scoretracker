import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getServerEnv } from "@/lib/server/env";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import {
  generateRecoveryKey,
  getClientIpHash,
  hmacHex,
  normalizeRecoveryKey,
} from "@/lib/server/crypto";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/session/recovery-key" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rl = await checkRateLimit(`rec_key:${auth.profileId}`, 5, 3600);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many recovery key requests. Try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const recoveryKey = generateRecoveryKey();
    const { recoveryKeyPepper } = getServerEnv();
    const recoveryKeyHash = hmacHex(
      normalizeRecoveryKey(recoveryKey),
      "recovery_key",
      recoveryKeyPepper
    );

    const supabase = getSupabaseAdmin();
    const { error } = await supabase
      .from("profiles")
      .update({
        recovery_key_hash: recoveryKeyHash,
        updated_at: new Date().toISOString(),
      })
      .eq("id", auth.profileId);

    if (error) {
      logEvent("error", "recovery_key_generation_failed", {
        requestId,
        route: "/api/session/recovery-key",
        error: error.message,
      });
      return NextResponse.json({ error: "Failed to generate recovery key" }, { status: 500 });
    }

    await logSecurityEventBackground({
      eventType: "recovery_key_generated",
      profileId: auth.profileId,
      deviceId: auth.deviceId,
      ipHash: getClientIpHash(req),
    });

    return NextResponse.json(
      { recoveryKey },
      { headers: { "Cache-Control": "private, no-store, no-cache, must-revalidate" } }
    );
  } catch (err) {
    logEvent("error", "recovery_key_error", {
      requestId,
      route: "/api/session/recovery-key",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
