import { NextResponse } from "next/server";
import crypto from "crypto";
import { attachSessionCookie, authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent, logSecurityEventBackground } from "@/lib/server/audit";
import { getServerEnv } from "@/lib/server/env";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import {
  DUMMY_PEPPERED_PIN_SCRYPT_HASH,
  generateDeviceSecret,
  getClientIpHash,
  hashRecoveryPinPepperedAsync,
  hmacHex,
  isPepperedPinHash,
  normalizeRecoveryKey,
  sha256Hex,
  verifyRecoveryPinAsync,
} from "@/lib/server/crypto";
import { isMissingRelationError } from "@/lib/server/marksHelpers";
import { canonicalFoldLower, escapeLikeExact } from "@/lib/server/normalize";
import { checkMemoryRateLimit, checkRateLimit, isRateLimited } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, recoverSchema } from "@/lib/server/validation";

const MAX_CUMULATIVE_PIN_FAILURES = 25;
const MAX_PIN_CANDIDATES_PER_REQUEST = 5;
const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

interface RecoveryCandidateRow {
  id: string;
  name: string | null;
  reg_no: string | null;
  recovery_pin_hash: string | null;
  recovery_pin_failed_attempts?: number | null;
  recovery_pin_locked_at?: string | null;
}

function isCandidatePinLocked(row: RecoveryCandidateRow): boolean {
  if (row.recovery_pin_locked_at) return true;
  return (
    typeof row.recovery_pin_failed_attempts === "number" &&
    row.recovery_pin_failed_attempts >= MAX_CUMULATIVE_PIN_FAILURES
  );
}

async function recordPinFailureBudget(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  profileIds: string[]
): Promise<void> {
  if (profileIds.length === 0 || typeof supabase?.rpc !== "function") return;
  try {
    await supabase.rpc("record_recovery_pin_failure", {
      p_profile_ids: profileIds,
      p_max_attempts: MAX_CUMULATIVE_PIN_FAILURES,
    });
  } catch {
    /* fail gracefully in isolated tests or pre-migration deploys */
  }
}

async function syncMatchedPinSecurityState(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  profileId: string,
  plainPin: string,
  storedHash: string,
  hadPriorFailures: boolean
): Promise<void> {
  const needsUpgrade = !isPepperedPinHash(storedHash);
  if (!needsUpgrade && !hadPriorFailures) return;

  if (!needsUpgrade && hadPriorFailures && typeof supabase?.rpc === "function") {
    try {
      const { error } = await supabase.rpc("reset_recovery_pin_failures", {
        p_profile_id: profileId,
      });
      if (!error) return;
    } catch {
      /* fall through to table update fallback */
    }
  }

  const profTable = supabase.from("profiles") as unknown as {
    update?: (patch: Record<string, unknown>) => {
      eq: (col: string, val: string) => PromiseLike<{ error?: { code?: string; message: string } | null }>;
    };
  };
  if (typeof profTable?.update !== "function") return;

  try {
    const nextHash = needsUpgrade ? await hashRecoveryPinPepperedAsync(plainPin) : undefined;
    const patch: Record<string, unknown> = {
      recovery_pin_failed_attempts: 0,
      recovery_pin_locked_at: null,
      ...(nextHash ? { recovery_pin_hash: nextHash } : {}),
    };
    const res = await profTable.update(patch).eq("id", profileId);
    if (res?.error && isMissingRelationError(res.error) && nextHash) {
      await profTable.update({ recovery_pin_hash: nextHash }).eq("id", profileId);
    }
  } catch {
    /* non-fatal background hygiene upgrade */
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/recover" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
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

    const [rl, globalFailRl, globalRl] = await Promise.all([
      checkRateLimit(`recover:${ipHash}`, 5, 900, true),
      isRateLimited("recover_fail_global", 200, 900, false),
      checkRateLimit("recover_global", 400, 900, true),
    ]);
    if (!rl.allowed || !globalFailRl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(
        rl.retryAfterSeconds,
        globalFailRl.retryAfterSeconds,
        globalRl.retryAfterSeconds
      );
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

      let candidates: RecoveryCandidateRow[] = [];
      let matchedPinPlain: string | null = null;
      let matchedPinHash: string | null = null;
      let matchedHadFailures = false;

      const { data: rpcCandidates, error: rpcErr } = await supabase.rpc(
        "find_recovery_pin_candidates",
        { p_reg_no: regNo }
      );
      if (
        !rpcErr &&
        Array.isArray(rpcCandidates) &&
        (rpcCandidates.length === 0 || "recovery_pin_hash" in rpcCandidates[0])
      ) {
        candidates = rpcCandidates as RecoveryCandidateRow[];
      } else {
        let fallbackCandidates: unknown[] | null = null;
        let fallbackErr: { message: string; code?: string } | null = null;
        ({ data: fallbackCandidates, error: fallbackErr } = await supabase
          .from("profiles")
          .select("id, name, reg_no, recovery_pin_hash, recovery_pin_failed_attempts, recovery_pin_locked_at")
          .not("recovery_pin_hash", "is", null)
          .ilike("reg_no", escapeLikeExact(regNo))
          .limit(20));
        if (fallbackErr && isMissingRelationError(fallbackErr)) {
          ({ data: fallbackCandidates, error: fallbackErr } = await supabase
            .from("profiles")
            .select("id, name, reg_no, recovery_pin_hash")
            .not("recovery_pin_hash", "is", null)
            .ilike("reg_no", escapeLikeExact(regNo))
            .limit(20));
        }
        if (fallbackErr) {
          logEvent("error", "recovery_pin_lookup_failed", { requestId, route: "/api/recover", error: fallbackErr.message });
          return NextResponse.json({ error: "Failed to verify recovery PIN" }, { status: 500 });
        }
        candidates = (fallbackCandidates ?? []) as RecoveryCandidateRow[];
      }

      const exactRows = candidates.filter(
        (p) =>
          p.reg_no &&
          canonicalFoldLower(p.reg_no) === regFolded &&
          Boolean(p.recovery_pin_hash)
      );

      if (exactRows.length > MAX_PIN_CANDIDATES_PER_REQUEST) {
        await checkRateLimit("recover_fail_global", 200, 900, false);
        await logSecurityEvent({
          eventType: "recovery_ambiguous_reg_no",
          ipHash,
        });
        return NextResponse.json(
          { error: "Unable to restore with PIN. Use your Backup Recovery Key or contact admin." },
          { status: 409 }
        );
      }

      const eligibleRows = exactRows.filter((row) => !isCandidatePinLocked(row));

      if (eligibleRows.length === 0) {
        await verifyRecoveryPinAsync(parsed.data.pin, DUMMY_PEPPERED_PIN_SCRYPT_HASH);
        if (exactRows.length > 0) {
          await logSecurityEventBackground({
            eventType: "recovery_pin_budget_exhausted",
            ipHash,
            metadata: { candidateCount: exactRows.length },
          });
        }
      } else {
        const pinMatched: {
          id: string;
          name: string | null;
          hash: string;
          hadFailures: boolean;
        }[] = [];
        for (const row of eligibleRows) {
          if (
            row.recovery_pin_hash &&
            (await verifyRecoveryPinAsync(parsed.data.pin, row.recovery_pin_hash))
          ) {
            pinMatched.push({
              id: row.id,
              name: row.name,
              hash: row.recovery_pin_hash,
              hadFailures: Boolean(
                row.recovery_pin_locked_at || (row.recovery_pin_failed_attempts ?? 0) > 0
              ),
            });
          }
        }
        if (pinMatched.length > 1) {
          await checkRateLimit("recover_fail_global", 200, 900, false);
          await logSecurityEvent({
            eventType: "recovery_ambiguous_reg_no",
            ipHash,
          });
          return NextResponse.json(
            { error: "Unable to restore with PIN. Use your Backup Recovery Key or contact admin." },
            { status: 409 }
          );
        }
        if (pinMatched.length === 1) {
          matchedProfileId = pinMatched[0].id;
          matchedProfileName = pinMatched[0].name;
          matchedPinPlain = parsed.data.pin;
          matchedPinHash = pinMatched[0].hash;
          matchedHadFailures = pinMatched[0].hadFailures;
        } else {
          await recordPinFailureBudget(
            supabase,
            eligibleRows.map((r) => r.id)
          );
        }
      }

      if (matchedProfileId && matchedPinPlain && matchedPinHash) {
        await syncMatchedPinSecurityState(
          supabase,
          matchedProfileId,
          matchedPinPlain,
          matchedPinHash,
          matchedHadFailures
        );
      }
    }

    if (!matchedProfileId) {
      await checkRateLimit("recover_fail_global", 200, 900, false);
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

    let targetDeviceId = "";
    let linkedExisting = false;
    const issuedSecret = generateDeviceSecret();
    const secretHash = sha256Hex(issuedSecret);

    if (existingAuth && existingAuth.profileId === matchedProfileId) {
      const updQuery = supabase
        .from("devices")
        .update({
          profile_id: matchedProfileId,
          secret_hash: secretHash,
          claimed_at: now,
          last_seen_at: now,
        })
        .eq("device_id", existingAuth.deviceId)
        .is("revoked_at", null) as unknown as {
        select?: (cols: string) => {
          maybeSingle: () => PromiseLike<{
            data?: { device_id?: string } | null;
            error?: { message: string } | null;
          }>;
        };
      } & PromiseLike<{ error?: { message: string } | null }>;

      if (typeof updQuery?.select === "function") {
        const { data: updatedDev, error: updErr } = await updQuery.select("device_id").maybeSingle();
        if (updErr) {
          logEvent("error", "recover_device_link_failed", { requestId, route: "/api/recover", error: updErr.message });
          return NextResponse.json({ error: "Failed to link device" }, { status: 500 });
        }
        if (updatedDev?.device_id) {
          targetDeviceId = updatedDev.device_id;
          linkedExisting = true;
        }
      } else {
        const { error: updErr } = await updQuery;
        if (updErr) {
          logEvent("error", "recover_device_link_failed", { requestId, route: "/api/recover", error: updErr.message });
          return NextResponse.json({ error: "Failed to link device" }, { status: 500 });
        }
        targetDeviceId = existingAuth.deviceId;
        linkedExisting = true;
      }
    }

    if (!linkedExisting) {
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

    const res = NextResponse.json(
      {
        ok: true,
        deviceId: targetDeviceId,
        profileId: matchedProfileId,
        profileName: matchedProfileName,
        deviceSecret: issuedSecret,
      },
      { headers: NO_STORE_HEADERS }
    );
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
