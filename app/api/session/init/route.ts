import { NextResponse } from "next/server";
import crypto from "crypto";
import {
  attachSessionCookie,
  authenticateDevice,
  shouldRefreshLastSeen,
} from "@/lib/server/auth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import {
  generateDeviceSecret,
  getClientIpHash,
  sha256Hex,
  timingSafeEqualHex,
} from "@/lib/server/crypto";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, sessionInitSchema } from "@/lib/server/validation";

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
    const existingAuth = await authenticateDevice(req);
    const supabase = getSupabaseAdmin();
    const now = new Date().toISOString();

    if (existingAuth) {
      if (shouldRefreshLastSeen(existingAuth.lastSeenAt)) {
        await supabase
          .from("devices")
          .update({ last_seen_at: now })
          .eq("device_id", existingAuth.deviceId);
      }

      const res = NextResponse.json({
        deviceId: existingAuth.deviceId,
        profileId: existingAuth.profileId,
        status: "authenticated",
      });
      attachSessionCookie(res, existingAuth.deviceId, existingAuth.secretHash);
      return res;
    }

    const ipHash = getClientIpHash(req);
    const [rl, globalRl] = await Promise.all([
      checkRateLimit(`init:${ipHash}`, 25, 900, true),
      checkRateLimit("init_global", 120, 900, true),
    ]);
    if (!rl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(rl.retryAfterSeconds, globalRl.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many session requests. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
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

    const { legacyDeviceId, deviceSecret } = parsed.data;

    if (legacyDeviceId) {
      const { data: existingDevice, error: lookupErr } = await supabase
        .from("devices")
        .select("device_id, profile_id, secret_hash, revoked_at")
        .eq("device_id", legacyDeviceId)
        .maybeSingle();

      if (lookupErr) {
        console.error("Device lookup error:", lookupErr.message);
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
            await supabase
              .from("devices")
              .update({ last_seen_at: now })
              .eq("device_id", legacyDeviceId);

            const res = NextResponse.json({
              deviceId: existingDevice.device_id,
              profileId: existingDevice.profile_id,
              status: "restored",
            });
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
          await logSecurityEvent({
            eventType: "legacy_claim_rejected",
            deviceId: legacyDeviceId,
            ipHash,
          });
          return NextResponse.json(
            { error: "Device already claimed" },
            { status: 401 }
          );
        }

        if (process.env.ALLOW_LEGACY_CLAIM === "false") {
          await logSecurityEvent({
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

        const { data: claimed, error: claimErr } = await supabase
          .from("devices")
          .update({
            secret_hash: secretHash,
            claimed_at: now,
            last_seen_at: now,
          })
          .eq("device_id", legacyDeviceId)
          .is("secret_hash", null)
          .select("device_id, profile_id")
          .maybeSingle();

        if (claimErr) {
          console.error("Legacy claim error:", claimErr.message);
          return NextResponse.json({ error: "Failed to upgrade device session" }, { status: 500 });
        }

        if (!claimed) {
          return NextResponse.json(
            { error: "Concurrent upgrade conflict, please retry" },
            { status: 409 }
          );
        }

        await logSecurityEvent({
          eventType: "legacy_device_claimed",
          profileId: claimed.profile_id,
          deviceId: claimed.device_id,
          ipHash,
        });

        const res = NextResponse.json({
          deviceId: claimed.device_id,
          profileId: claimed.profile_id,
          deviceSecret: newSecret,
          status: "upgraded",
        });
        attachSessionCookie(res, claimed.device_id, secretHash);
        return res;
      }
    }

    // Brand-new device (or unknown local UUID with no DB row): always allocate UUID server-side
    const newDeviceId = crypto.randomUUID();
    const newSecret = generateDeviceSecret();
    const secretHash = sha256Hex(newSecret);

    const { data: profile, error: profileErr } = await supabase
      .from("profiles")
      .insert({})
      .select("id")
      .single();

    if (profileErr || !profile) {
      console.error("Profile creation failed:", profileErr?.message);
      return NextResponse.json({ error: "Failed to create profile" }, { status: 500 });
    }

    const { error: deviceErr } = await supabase.from("devices").insert({
      device_id: newDeviceId,
      profile_id: profile.id,
      secret_hash: secretHash,
      claimed_at: now,
      last_seen_at: now,
    });

    if (deviceErr) {
      console.error("Device registration failed:", deviceErr.message);
      await supabase.from("profiles").delete().eq("id", profile.id);
      return NextResponse.json({ error: "Failed to register device" }, { status: 500 });
    }

    const res = NextResponse.json({
      deviceId: newDeviceId,
      profileId: profile.id,
      deviceSecret: newSecret,
      status: "created",
    });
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
