import { NextResponse } from "next/server";
import crypto from "crypto";
import { attachSessionCookie, authenticateDevice } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { isMissingRelationError } from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { generateDeviceSecret, getClientIpHash, hmacHex, sha256Hex } from "@/lib/server/crypto";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, syncRedeemSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/sync/redeem" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`sync_redeem_mem:${ipHash}`, 20, 60);
    if (!memRl.allowed) {
      return NextResponse.json(
        { error: "Too many sync attempts. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(memRl.retryAfterSeconds) } }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 4096 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = syncRedeemSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Enter a valid 6-digit code" }, { status: 400 });
    }

    const [ipRl, ipHourRl, devRl, globalRl] = await Promise.all([
      checkRateLimit(`sync_redeem:${ipHash}`, 5, 900, true),
      checkRateLimit(`sync_redeem_ip_hr:${ipHash}`, 12, 3600, true),
      checkRateLimit(`sync_redeem_dev:${auth.deviceId}`, 5, 900, true),
      checkRateLimit("sync_redeem_global", 300, 900, true),
    ]);
    if (!ipRl.allowed || !ipHourRl.allowed || !devRl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(
        ipRl.retryAfterSeconds,
        ipHourRl.retryAfterSeconds,
        devRl.retryAfterSeconds,
        globalRl.retryAfterSeconds
      );
      return NextResponse.json(
        { error: "Too many sync attempts. Wait 15 minutes." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const codeHash = hmacHex(parsed.data.code, "sync_code");
    const now = new Date().toISOString();
    const supabase = getSupabaseAdmin();
    const rotatedSecret = generateDeviceSecret();
    const secretHash = sha256Hex(rotatedSecret);
    const targetDeviceId = crypto.randomUUID();

    if (typeof supabase?.rpc === "function") {
      try {
        const { data: rpcRows, error: rpcErr } = await supabase.rpc("redeem_sync_code", {
          p_code_hash: codeHash,
          p_current_device_id: auth.deviceId,
          p_target_device_id: targetDeviceId,
          p_secret_hash: secretHash,
          p_now: now,
        });

        if (
          !rpcErr &&
          Array.isArray(rpcRows) &&
          rpcRows.length > 0 &&
          "redeemed" in rpcRows[0]
        ) {
          const row = rpcRows[0] as {
            redeemed?: boolean;
            reason?: string;
            profile_id?: string | null;
            device_id?: string | null;
          };
          if (!row.redeemed || !row.profile_id || !row.device_id) {
            if (row.reason === "device_revoked") {
              return NextResponse.json({ error: "Device access revoked" }, { status: 403 });
            }
            await logSecurityEventBackground({
              eventType: "sync_code_failed",
              deviceId: auth.deviceId,
              ipHash,
            });
            return NextResponse.json(
              { error: "That code is invalid or has expired." },
              { status: 400 }
            );
          }

          await logSecurityEventBackground({
            eventType: "sync_code_redeemed",
            profileId: row.profile_id,
            deviceId: row.device_id,
            ipHash,
          });

          const res = NextResponse.json(
            {
              ok: true,
              deviceId: row.device_id,
              profileId: row.profile_id,
              deviceSecret: rotatedSecret,
            },
            { headers: { "Cache-Control": "private, no-store, no-cache, must-revalidate" } }
          );
          attachSessionCookie(res, row.device_id, secretHash);
          return res;
        }
        if (rpcErr && !isMissingRelationError(rpcErr)) {
          logEvent("error", "sync_redeem_rpc_failed", { requestId, error: rpcErr.message });
          return NextResponse.json({ error: "Sync failed" }, { status: 500 });
        }
      } catch {
        /* fall back cleanly to query path in unit tests or pre-migration deploys */
      }
    }

    // Fallback atomic query path (unit tests & pre-migration deploys)
    const { data: redeemed, error: redeemErr } = await supabase
      .from("sync_codes")
      .update({ used_at: now })
      .eq("code_hash", codeHash)
      .is("used_at", null)
      .gt("expires_at", now)
      .select("code, profile_id")
      .maybeSingle();

    if (redeemErr) {
      logEvent("error", "sync_redeem_query_failed", {
        requestId,
        route: "/api/sync/redeem",
        error: redeemErr.message,
      });
      return NextResponse.json({ error: "Sync failed" }, { status: 500 });
    }

    if (!redeemed) {
      await logSecurityEventBackground({
        eventType: "sync_code_failed",
        deviceId: auth.deviceId,
        ipHash,
      });
      return NextResponse.json(
        { error: "That code is invalid or has expired." },
        { status: 400 }
      );
    }

    const updateDeviceQuery = supabase
      .from("devices")
      .update({
        profile_id: redeemed.profile_id,
        secret_hash: secretHash,
        claimed_at: now,
        last_seen_at: now,
      })
      .eq("device_id", auth.deviceId)
      .is("revoked_at", null) as unknown as {
      select?: (cols: string) => {
        maybeSingle: () => PromiseLike<{
          data?: { device_id?: string } | null;
          error?: { message: string } | null;
        }>;
      };
    } & PromiseLike<{ error?: { message: string } | null }>;

    let updateErr: { message: string } | null | undefined;
    let updatedDeviceRow: { device_id?: string } | null | undefined = { device_id: auth.deviceId };
    if (typeof updateDeviceQuery?.select === "function") {
      const res = await updateDeviceQuery.select("device_id").maybeSingle();
      updateErr = res.error;
      updatedDeviceRow = res.data;
    } else {
      const res = await updateDeviceQuery;
      updateErr = res.error;
    }

    if (updateErr || !updatedDeviceRow?.device_id) {
      if (updateErr) {
        logEvent("error", "sync_device_link_failed", {
          requestId,
          route: "/api/sync/redeem",
          error: updateErr.message,
        });
      }
      const rb = await supabase
        .from("sync_codes")
        .update({ used_at: null })
        .eq("code_hash", codeHash)
        .eq("used_at", now);
      if (rb?.error) {
        logEvent("error", "sync_code_rollback_failed", { requestId, error: rb.error.message });
      }
      if (!updateErr && !updatedDeviceRow?.device_id) {
        return NextResponse.json({ error: "Device access revoked" }, { status: 403 });
      }
      return NextResponse.json({ error: "Failed to link device" }, { status: 500 });
    }

    await logSecurityEventBackground({
      eventType: "sync_code_redeemed",
      profileId: redeemed.profile_id,
      deviceId: auth.deviceId,
      ipHash,
    });

    const res = NextResponse.json(
      {
        ok: true,
        deviceId: auth.deviceId,
        profileId: redeemed.profile_id,
        deviceSecret: rotatedSecret,
      },
      { headers: { "Cache-Control": "private, no-store, no-cache, must-revalidate" } }
    );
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
