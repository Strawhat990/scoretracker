import { NextResponse } from "next/server";
import crypto from "crypto";
import { attachSessionCookie, authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent } from "@/lib/server/audit";
import {
  generateDeviceSecret,
  getClientIpHash,
  hashSecretScrypt,
  hmacHex,
  normalizeRecoveryKey,
  sha256Hex,
  verifySecretScrypt,
} from "@/lib/server/crypto";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { recoverSchema } from "@/lib/server/validation";

// Precomputed dummy scrypt hash used to keep response timing uniform on failed lookups
const DUMMY_SCRYPT_HASH = hashSecretScrypt("dummy-constant-time-check");

function escapeLikeExact(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function POST(req: Request) {
  try {
    const ipHash = getClientIpHash(req);
    const rl = await checkRateLimit(`recover:${ipHash}`, 5, 900);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many recovery attempts. Please wait 15 minutes." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = recoverSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid recovery input" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    let matchedProfileId: string | null = null;
    let matchedProfileName: string | null = null;

    if (parsed.data.mode === "key") {
      const normalized = normalizeRecoveryKey(parsed.data.recoveryKey);
      const keyHash = hmacHex(normalized, "recovery_key");
      const { data: profile } = await supabase
        .from("profiles")
        .select("id, name")
        .eq("recovery_key_hash", keyHash)
        .maybeSingle();

      if (profile) {
        matchedProfileId = profile.id;
        matchedProfileName = profile.name;
      }
    } else {
      const regNo = parsed.data.regNo.trim();
      const regRl = await checkRateLimit(
        `recover_reg:${hmacHex(regNo.toLowerCase(), "reg")}`,
        5,
        1800
      );
      if (!regRl.allowed) {
        return NextResponse.json(
          { error: "Too many attempts for this registration number. Try again later." },
          { status: 429, headers: { "Retry-After": String(regRl.retryAfterSeconds) } }
        );
      }

      const { data: candidates } = await supabase
        .from("profiles")
        .select("id, name, reg_no, recovery_pin_hash")
        .not("recovery_pin_hash", "is", null)
        .ilike("reg_no", escapeLikeExact(regNo))
        .limit(5);

      const exact = (candidates ?? []).find(
        (p) => p.reg_no?.trim().toLowerCase() === regNo.toLowerCase()
      );

      if (exact?.recovery_pin_hash) {
        const ok = verifySecretScrypt(parsed.data.pin, exact.recovery_pin_hash);
        if (ok) {
          matchedProfileId = exact.id;
          matchedProfileName = exact.name;
        }
      } else {
        verifySecretScrypt(parsed.data.pin, DUMMY_SCRYPT_HASH);
      }
    }

    if (!matchedProfileId) {
      await logSecurityEvent({
        eventType: "recovery_failed",
        ipHash,
        metadata: { mode: parsed.data.mode },
      });
      return NextResponse.json(
        { error: "Invalid recovery credentials" },
        { status: 401 }
      );
    }

    const existingAuth = await authenticateDevice(req);
    const now = new Date().toISOString();

    let targetDeviceId: string;
    let issuedSecret: string | undefined;

    if (existingAuth) {
      targetDeviceId = existingAuth.deviceId;
      const hasBackupHeader = Boolean(req.headers.get("x-device-secret")?.trim());
      const updateFields: Record<string, string> = {
        profile_id: matchedProfileId,
        last_seen_at: now,
      };
      if (!hasBackupHeader) {
        issuedSecret = generateDeviceSecret();
        updateFields.secret_hash = sha256Hex(issuedSecret);
        updateFields.claimed_at = now;
      }

      const { error: updErr } = await supabase
        .from("devices")
        .update(updateFields)
        .eq("device_id", targetDeviceId);

      if (updErr) {
        console.error("Recover link error:", updErr.message);
        return NextResponse.json({ error: "Failed to link device" }, { status: 500 });
      }
    } else {
      targetDeviceId = crypto.randomUUID();
      issuedSecret = generateDeviceSecret();
      const { error: insErr } = await supabase.from("devices").insert({
        device_id: targetDeviceId,
        profile_id: matchedProfileId,
        secret_hash: sha256Hex(issuedSecret),
        claimed_at: now,
        last_seen_at: now,
      });
      if (insErr) {
        console.error("Recover device creation error:", insErr.message);
        return NextResponse.json({ error: "Failed to register device" }, { status: 500 });
      }
    }

    await logSecurityEvent({
      eventType: "recovery_succeeded",
      profileId: matchedProfileId,
      deviceId: targetDeviceId,
      ipHash,
      metadata: { mode: parsed.data.mode },
    });

    const res = NextResponse.json({
      ok: true,
      deviceId: targetDeviceId,
      profileId: matchedProfileId,
      profileName: matchedProfileName,
      ...(issuedSecret ? { deviceSecret: issuedSecret } : {}),
    });
    attachSessionCookie(res, targetDeviceId);
    return res;
  } catch (err) {
    console.error("POST /api/recover error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
