import { NextResponse } from "next/server";
import { attachSessionCookie, authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent } from "@/lib/server/audit";
import {
  generateDeviceSecret,
  getClientIpHash,
  hmacHex,
  sha256Hex,
} from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, syncRedeemSchema } from "@/lib/server/validation";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/sync/redeem" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ipHash = getClientIpHash(req);
    const [ipRl, ipHourRl, devRl, globalRl] = await Promise.all([
      checkRateLimit(`sync_redeem_ip:${ipHash}`, 5, 900, true),
      checkRateLimit(`sync_redeem_ip_hour:${ipHash}`, 10, 3600, true),
      checkRateLimit(`sync_redeem_dev:${auth.deviceId}`, 5, 900, true),
      checkRateLimit("sync_redeem_global", 40, 900, true),
    ]);

    if (!ipRl.allowed || !ipHourRl.allowed || !devRl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(
        ipRl.retryAfterSeconds,
        ipHourRl.retryAfterSeconds,
        devRl.retryAfterSeconds,
        globalRl.retryAfterSeconds
      );
      return NextResponse.json(
        { error: "Too many invalid attempts. Wait 15 minutes before trying again." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 8192 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = syncRedeemSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Enter a valid 6-digit code" }, { status: 400 });
    }

    const codeHash = hmacHex(parsed.data.code, "sync_code");
    const now = new Date().toISOString();
    const supabase = getSupabaseAdmin();

    // Atomic single-use redemption matching hashed code
    const { data: redeemed, error: redeemErr } = await supabase
      .from("sync_codes")
      .update({ used_at: now })
      .eq("code_hash", codeHash)
      .is("used_at", null)
      .gt("expires_at", now)
      .select("profile_id")
      .maybeSingle();

    if (redeemErr) {
      console.error("Sync redeem error:", redeemErr.message);
      return NextResponse.json({ error: "Sync failed" }, { status: 500 });
    }

    if (!redeemed) {
      await logSecurityEvent({
        eventType: "sync_code_failed",
        deviceId: auth.deviceId,
        ipHash,
      });
      return NextResponse.json(
        { error: "That code is invalid or has expired." },
        { status: 400 }
      );
    }

    const rotatedSecret = generateDeviceSecret();
    const secretHash = sha256Hex(rotatedSecret);
    const { error: updateErr } = await supabase
      .from("devices")
      .update({
        profile_id: redeemed.profile_id,
        secret_hash: secretHash,
        claimed_at: now,
        last_seen_at: now,
      })
      .eq("device_id", auth.deviceId);

    if (updateErr) {
      console.error("Device link error:", updateErr.message);
      await supabase
        .from("sync_codes")
        .update({ used_at: null })
        .eq("code_hash", codeHash)
        .eq("used_at", now);
      return NextResponse.json({ error: "Failed to link device" }, { status: 500 });
    }

    await logSecurityEvent({
      eventType: "sync_code_redeemed",
      profileId: redeemed.profile_id,
      deviceId: auth.deviceId,
      ipHash,
    });

    const res = NextResponse.json({
      ok: true,
      profileId: redeemed.profile_id,
      deviceSecret: rotatedSecret,
    });
    attachSessionCookie(res, auth.deviceId, secretHash);
    return res;
  } catch (err) {
    logEvent("error", "sync_redeem_error", {
      requestId,
      route: "/api/sync/redeem",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
