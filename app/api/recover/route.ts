import { NextResponse } from "next/server";
import crypto from "crypto";
import { attachSessionCookie, authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent } from "@/lib/server/audit";
import { verifySameOrigin } from "@/lib/server/origin";
import {
  DUMMY_SCRYPT_HASH,
  generateDeviceSecret,
  getClientIpHash,
  hmacHex,
  normalizeRecoveryKey,
  sha256Hex,
  verifySecretScrypt,
} from "@/lib/server/crypto";
import { canonicalFoldLower } from "@/lib/server/normalize";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, recoverSchema } from "@/lib/server/validation";

function escapeLikeExact(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function POST(req: Request) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    const ipHash = getClientIpHash(req);
    const rl = await checkRateLimit(`recover:${ipHash}`, 5, 900);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many recovery attempts. Please wait 15 minutes." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 8192 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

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
      const regFolded = canonicalFoldLower(regNo);
      const regRl = await checkRateLimit(
        `recover_reg:${hmacHex(regFolded, "reg")}`,
        5,
        1800
      );
      if (!regRl.allowed) {
        return NextResponse.json(
          { error: "Too many attempts for this registration number. Try again later." },
          { status: 429, headers: { "Retry-After": String(regRl.retryAfterSeconds) } }
        );
      }

      let candidates: {
        id: string;
        name: string | null;
        reg_no: string | null;
        recovery_pin_hash: string | null;
      }[] = [];

      const { data: rpcCandidates, error: rpcErr } = await supabase.rpc(
        "find_recovery_pin_candidates",
        { p_reg_no: regNo }
      );
      if (
        !rpcErr &&
        Array.isArray(rpcCandidates) &&
        (rpcCandidates.length === 0 || "recovery_pin_hash" in rpcCandidates[0])
      ) {
        candidates = rpcCandidates;
      } else {
        const { data: fallbackCandidates } = await supabase
          .from("profiles")
          .select("id, name, reg_no, recovery_pin_hash")
          .not("recovery_pin_hash", "is", null)
          .ilike("reg_no", escapeLikeExact(regNo))
          .limit(20);
        candidates = fallbackCandidates ?? [];
      }

      const exactRows = candidates.filter(
        (p) =>
          p.reg_no &&
          canonicalFoldLower(p.reg_no) === regFolded &&
          Boolean(p.recovery_pin_hash)
      );

      if (exactRows.length === 0) {
        verifySecretScrypt(parsed.data.pin, DUMMY_SCRYPT_HASH);
      } else {
        const pinMatched: { id: string; name: string | null }[] = [];
        for (const row of exactRows) {
          if (row.recovery_pin_hash && verifySecretScrypt(parsed.data.pin, row.recovery_pin_hash)) {
            pinMatched.push({ id: row.id, name: row.name });
          }
        }
        if (pinMatched.length > 1) {
          await logSecurityEvent({
            eventType: "recovery_ambiguous_reg_no",
            ipHash,
          });
          return NextResponse.json(
            { error: "Multiple profiles matched. Use your Backup Recovery Key or contact admin." },
            { status: 409 }
          );
        }
        if (pinMatched.length === 1) {
          matchedProfileId = pinMatched[0].id;
          matchedProfileName = pinMatched[0].name;
        }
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
    const issuedSecret = generateDeviceSecret();
    const secretHash = sha256Hex(issuedSecret);

    if (existingAuth) {
      targetDeviceId = existingAuth.deviceId;
      const { error: updErr } = await supabase
        .from("devices")
        .update({
          profile_id: matchedProfileId,
          secret_hash: secretHash,
          claimed_at: now,
          last_seen_at: now,
        })
        .eq("device_id", targetDeviceId);

      if (updErr) {
        console.error("Recover link error:", updErr.message);
        return NextResponse.json({ error: "Failed to link device" }, { status: 500 });
      }
    } else {
      targetDeviceId = crypto.randomUUID();
      const { error: insErr } = await supabase.from("devices").insert({
        device_id: targetDeviceId,
        profile_id: matchedProfileId,
        secret_hash: secretHash,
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
      deviceSecret: issuedSecret,
    });
    attachSessionCookie(res, targetDeviceId, secretHash);
    return res;
  } catch (err) {
    console.error("POST /api/recover error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
