import { NextResponse } from "next/server";
import crypto from "crypto";
import { attachSessionCookie, authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent, logSecurityEventBackground } from "@/lib/server/audit";
import { getServerEnv } from "@/lib/server/env";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import {
  DUMMY_SCRYPT_HASH,
  generateDeviceSecret,
  getClientIpHash,
  hmacHex,
  normalizeRecoveryKey,
  sha256Hex,
  verifySecretScryptAsync,
} from "@/lib/server/crypto";
import { canonicalFoldLower, escapeLikeExact } from "@/lib/server/normalize";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, recoverSchema } from "@/lib/server/validation";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/recover" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`recover_mem:${ipHash}`, 20, 60);
    if (!memRl.allowed) {
      return NextResponse.json(
        { error: "Too many recovery attempts. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(memRl.retryAfterSeconds) } }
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

    const [rl, globalRl] = await Promise.all([
      checkRateLimit(`recover:${ipHash}`, 5, 900, true),
      checkRateLimit("recover_global", 30, 900, true),
    ]);
    if (!rl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(rl.retryAfterSeconds, globalRl.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many recovery attempts. Please wait 15 minutes." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const supabase = getSupabaseAdmin();
    let matchedProfileId: string | null = null;
    let matchedProfileName: string | null = null;

    if (parsed.data.mode === "key") {
      const normalized = normalizeRecoveryKey(parsed.data.recoveryKey);
      const { recoveryKeyPepper, legacyRecoveryKeySecret } = getServerEnv();
      const keyHash = hmacHex(normalized, "recovery_key", recoveryKeyPepper);
      const { data: profile, error: keyErr } = await supabase
        .from("profiles")
        .select("id, name")
        .eq("recovery_key_hash", keyHash)
        .maybeSingle();

      if (keyErr) {
        logEvent("error", "recovery_key_lookup_failed", { requestId, route: "/api/recover", error: keyErr.message });
        return NextResponse.json({ error: "Failed to verify recovery key" }, { status: 500 });
      }

      if (profile) {
        matchedProfileId = profile.id;
        matchedProfileName = profile.name;
      } else if (legacyRecoveryKeySecret) {
        const legacyHash = hmacHex(normalized, "recovery_key", legacyRecoveryKeySecret);
        const { data: legacyProfile, error: legacyErr } = await supabase
          .from("profiles")
          .select("id, name")
          .eq("recovery_key_hash", legacyHash)
          .maybeSingle();
        if (legacyErr) {
          logEvent("error", "recovery_key_legacy_lookup_failed", { requestId, route: "/api/recover", error: legacyErr.message });
          return NextResponse.json({ error: "Failed to verify recovery key" }, { status: 500 });
        }
        if (legacyProfile) {
          matchedProfileId = legacyProfile.id;
          matchedProfileName = legacyProfile.name;
        }
      }
    } else {
      const regNo = parsed.data.regNo.trim();
      const regFolded = canonicalFoldLower(regNo);
      const regKeyHash = hmacHex(regFolded, "reg");
      const [regRl, regDailyRl] = await Promise.all([
        checkRateLimit(`recover_reg:${regKeyHash}`, 5, 1800, true),
        checkRateLimit(`recover_reg_daily:${regKeyHash}`, 12, 86400, true),
      ]);
      if (!regRl.allowed || !regDailyRl.allowed) {
        const retryAfter = Math.max(regRl.retryAfterSeconds, regDailyRl.retryAfterSeconds);
        return NextResponse.json(
          { error: "Too many attempts for this registration number. Try again later." },
          { status: 429, headers: { "Retry-After": String(retryAfter) } }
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
        const { data: fallbackCandidates, error: fallbackErr } = await supabase
          .from("profiles")
          .select("id, name, reg_no, recovery_pin_hash")
          .not("recovery_pin_hash", "is", null)
          .ilike("reg_no", escapeLikeExact(regNo))
          .limit(20);
        if (fallbackErr) {
          logEvent("error", "recovery_pin_lookup_failed", { requestId, route: "/api/recover", error: fallbackErr.message });
          return NextResponse.json({ error: "Failed to verify recovery PIN" }, { status: 500 });
        }
        candidates = fallbackCandidates ?? [];
      }

      const exactRows = candidates.filter(
        (p) =>
          p.reg_no &&
          canonicalFoldLower(p.reg_no) === regFolded &&
          Boolean(p.recovery_pin_hash)
      );

      if (exactRows.length === 0) {
        await verifySecretScryptAsync(parsed.data.pin, DUMMY_SCRYPT_HASH);
      } else {
        const pinMatched: { id: string; name: string | null }[] = [];
        for (const row of exactRows) {
          if (row.recovery_pin_hash && (await verifySecretScryptAsync(parsed.data.pin, row.recovery_pin_hash))) {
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
      await logSecurityEventBackground({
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

    if (existingAuth && existingAuth.profileId === matchedProfileId) {
      targetDeviceId = existingAuth.deviceId;
      const { error: updErr } = await supabase
        .from("devices")
        .update({
          profile_id: matchedProfileId,
          secret_hash: secretHash,
          claimed_at: now,
          last_seen_at: now,
        })
        .eq("device_id", targetDeviceId)
        .is("revoked_at", null);

      if (updErr) {
        logEvent("error", "recover_device_link_failed", { requestId, route: "/api/recover", error: updErr.message });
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
        logEvent("error", "recover_device_insert_failed", { requestId, route: "/api/recover", error: insErr.message });
        return NextResponse.json({ error: "Failed to register device" }, { status: 500 });
      }
    }

    await logSecurityEventBackground({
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
    logEvent("error", "recover_error", {
      requestId,
      route: "/api/recover",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
