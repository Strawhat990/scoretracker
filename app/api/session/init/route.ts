import { NextResponse } from "next/server";
import crypto from "crypto";
import {
  attachSessionCookie,
  authenticateDevice,
  shouldRefreshLastSeen,
} from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { runAfterResponse } from "@/lib/server/background";
import {
  buildFreshDashboardForProfile,
  loadDashboardForAuth,
} from "@/lib/server/dashboardLoader";
import {
  generateDeviceSecret,
  getClientIpHash,
  sha256Hex,
  timingSafeEqualHex,
} from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { isMissingRelationError } from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, sessionInitSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/session/init" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`init_mem:${ipHash}`, 30, 60);
    if (!memRl.allowed) {
      return NextResponse.json(
        { error: "Too many session requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(memRl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const reqUrl = new URL(req.url);
    const wantsDashboardQuery = reqUrl.searchParams.get("includeDashboard") === "1";

    const existingAuth = await authenticateDevice(req);
    const supabase = getSupabaseAdmin();
    const now = new Date().toISOString();

    if (existingAuth) {
      const authBurst = checkMemoryRateLimit(`init_auth:${existingAuth.deviceId}`, 30, 60);
      if (!authBurst.allowed) {
        return NextResponse.json(
          { error: "Too many session requests. Please pause briefly." },
          { status: 429, headers: { "Retry-After": String(authBurst.retryAfterSeconds), ...NO_STORE_HEADERS } }
        );
      }

      let dashboard: unknown = undefined;
      if (wantsDashboardQuery) {
        const loaded = await loadDashboardForAuth(supabase, existingAuth);
        if (loaded.ok) dashboard = loaded.data;
      } else if (shouldRefreshLastSeen(existingAuth.lastSeenAt)) {
        await runAfterResponse(async () => {
          await supabase
            .from("devices")
            .update({ last_seen_at: now })
            .eq("device_id", existingAuth.deviceId);
        });
      }

      const res = NextResponse.json(
        {
          deviceId: existingAuth.deviceId,
          profileId: existingAuth.profileId,
          status: "authenticated",
          ...(dashboard ? { dashboard } : {}),
        },
        { headers: NO_STORE_HEADERS }
      );
      attachSessionCookie(res, existingAuth.deviceId, existingAuth.secretHash);
      return res;
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 8192, allowEmpty: true });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = sessionInitSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid session payload" }, { status: 400 });
    }

    const includeDashboard = wantsDashboardQuery || Boolean(parsed.data.includeDashboard);

    const [rl, globalRl] = await Promise.all([
      checkRateLimit(`init:${ipHash}`, 25, 900, true),
      checkRateLimit("init_global", 1000, 900, true),
    ]);
    if (!rl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(rl.retryAfterSeconds, globalRl.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many session requests. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const { legacyDeviceId, deviceSecret } = parsed.data;

    if (legacyDeviceId) {
      const { data: existingDevice, error: lookupErr } = await supabase
        .from("devices")
        .select("device_id, profile_id, secret_hash, revoked_at, last_seen_at")
        .eq("device_id", legacyDeviceId)
        .maybeSingle();

      if (lookupErr) {
        logEvent("error", "session_device_lookup_failed", {
          requestId,
          route: "/api/session/init",
          error: lookupErr.message,
        });
        return NextResponse.json({ error: "Failed to initialize session" }, { status: 500 });
      }

      if (existingDevice) {
        if (existingDevice.revoked_at) {
          return NextResponse.json({ error: "Device access revoked" }, { status: 403 });
        }

        // Already upgraded device: require matching backup secret
        if (existingDevice.secret_hash) {
          if (
            deviceSecret &&
            timingSafeEqualHex(sha256Hex(deviceSecret), existingDevice.secret_hash)
          ) {
            let dashboard: unknown = undefined;
            if (includeDashboard) {
              const loaded = await loadDashboardForAuth(supabase, {
                deviceId: existingDevice.device_id,
                profileId: existingDevice.profile_id,
                via: "header",
                lastSeenAt: existingDevice.last_seen_at ?? null,
                secretHash: existingDevice.secret_hash,
              });
              if (loaded.ok) dashboard = loaded.data;
            } else {
              await runAfterResponse(async () => {
                await supabase
                  .from("devices")
                  .update({ last_seen_at: now })
                  .eq("device_id", legacyDeviceId);
              });
            }

            const res = NextResponse.json(
              {
                deviceId: existingDevice.device_id,
                profileId: existingDevice.profile_id,
                status: "restored",
                ...(dashboard ? { dashboard } : {}),
              },
              { headers: NO_STORE_HEADERS }
            );
            attachSessionCookie(res, existingDevice.device_id, existingDevice.secret_hash);
            return res;
          }

          const claimFailRl = await checkRateLimit(`legacy_claim_fail:${ipHash}`, 5, 900);
          if (!claimFailRl.allowed) {
            return NextResponse.json(
              { error: "Too many invalid claim attempts. Please wait." },
              { status: 429, headers: { "Retry-After": String(claimFailRl.retryAfterSeconds) } }
            );
          }
          await logSecurityEventBackground({
            eventType: "legacy_claim_rejected",
            deviceId: legacyDeviceId,
            ipHash,
          });
          return NextResponse.json({ error: "Device already claimed" }, { status: 401 });
        }

        if (process.env.ALLOW_LEGACY_CLAIM === "false") {
          await logSecurityEventBackground({
            eventType: "legacy_claim_disabled",
            deviceId: legacyDeviceId,
            ipHash,
          });
          return NextResponse.json(
            { error: "Legacy device claim is disabled. Please restore via /recover." },
            { status: 401 }
          );
        }

        // One-time silent upgrade for existing legacy device (secret_hash IS NULL)
        const newSecret = generateDeviceSecret();
        const secretHash = sha256Hex(newSecret);

        const claimFilter = supabase
          .from("devices")
          .update({
            secret_hash: secretHash,
            claimed_at: now,
            last_seen_at: now,
          })
          .eq("device_id", legacyDeviceId)
          .is("secret_hash", null) as any;

        const scopedClaim =
          typeof claimFilter?.is === "function"
            ? claimFilter.is("revoked_at", null)
            : claimFilter;

        const { data: claimed, error: claimErr } = await scopedClaim
          .select("device_id, profile_id")
          .maybeSingle();

        if (claimErr) {
          logEvent("error", "session_legacy_claim_failed", {
            requestId,
            route: "/api/session/init",
            error: claimErr.message,
          });
          return NextResponse.json({ error: "Failed to upgrade device session" }, { status: 500 });
        }

        if (!claimed) {
          return NextResponse.json(
            { error: "Concurrent upgrade conflict, please retry" },
            { status: 409 }
          );
        }

        let dashboard: unknown = undefined;
        if (includeDashboard) {
          const loaded = await loadDashboardForAuth(supabase, {
            deviceId: claimed.device_id,
            profileId: claimed.profile_id,
            via: "header",
            lastSeenAt: now,
            secretHash,
          });
          if (loaded.ok) dashboard = loaded.data;
        }

        await logSecurityEventBackground({
          eventType: "legacy_device_claimed",
          profileId: claimed.profile_id,
          deviceId: claimed.device_id,
          ipHash,
        });

        const res = NextResponse.json(
          {
            deviceId: claimed.device_id,
            profileId: claimed.profile_id,
            deviceSecret: newSecret,
            status: "upgraded",
            ...(dashboard ? { dashboard } : {}),
          },
          { headers: NO_STORE_HEADERS }
        );
        attachSessionCookie(res, claimed.device_id, secretHash);
        return res;
      }
    }

    // Brand-new device (or unknown local UUID with no DB row): allocate atomically server-side
    const newDeviceId = crypto.randomUUID();
    let finalProfileId = crypto.randomUUID();
    const newSecret = generateDeviceSecret();
    const secretHash = sha256Hex(newSecret);

    let createdViaRpc = false;
    if (typeof supabase?.rpc === "function") {
      try {
        const { data: rpcRows, error: rpcErr } = await supabase.rpc("init_device_session", {
          p_device_id: newDeviceId,
          p_profile_id: finalProfileId,
          p_secret_hash: secretHash,
        });
        if (
          !rpcErr &&
          Array.isArray(rpcRows) &&
          rpcRows.length > 0 &&
          "created" in rpcRows[0] &&
          rpcRows[0].created
        ) {
          createdViaRpc = true;
        } else if (rpcErr && !isMissingRelationError(rpcErr)) {
          logEvent("error", "session_init_rpc_failed", { requestId, error: rpcErr.message });
          return NextResponse.json({ error: "Failed to register device" }, { status: 500 });
        }
      } catch {
        createdViaRpc = false;
      }
    }

    if (!createdViaRpc) {
      const { data: profile, error: profileErr } = await supabase
        .from("profiles")
        .insert({})
        .select("id")
        .single();

      if (profileErr || !profile) {
        logEvent("error", "session_profile_create_failed", {
          requestId,
          route: "/api/session/init",
          error: profileErr?.message,
        });
        return NextResponse.json({ error: "Failed to create profile" }, { status: 500 });
      }
      finalProfileId = profile.id;

      const { error: deviceErr } = await supabase.from("devices").insert({
        device_id: newDeviceId,
        profile_id: finalProfileId,
        secret_hash: secretHash,
        claimed_at: now,
        last_seen_at: now,
      });

      if (deviceErr) {
        logEvent("error", "session_device_insert_failed", {
          requestId,
          route: "/api/session/init",
          error: deviceErr.message,
        });
        await supabase.from("profiles").delete().eq("id", finalProfileId);
        return NextResponse.json({ error: "Failed to register device" }, { status: 500 });
      }
    }

    const freshDashboard = includeDashboard
      ? await buildFreshDashboardForProfile(newDeviceId, finalProfileId)
      : null;

    const res = NextResponse.json(
      {
        deviceId: newDeviceId,
        profileId: finalProfileId,
        deviceSecret: newSecret,
        status: "created",
        ...(freshDashboard ? { dashboard: freshDashboard } : {}),
      },
      { headers: NO_STORE_HEADERS }
    );
    attachSessionCookie(res, newDeviceId, secretHash);
    return res;
  } catch (err) {
    logEvent("error", "session_init_error", {
      requestId,
      route: "/api/session/init",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
