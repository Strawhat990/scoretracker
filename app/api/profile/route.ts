import { NextResponse } from "next/server";
import { authenticateDevice, isExpectedProfileMismatch } from "@/lib/server/auth";
import { logSecurityEvent, logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash, hashRecoveryPinPepperedAsync } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { saveProfileUpdate } from "@/lib/server/profileHelpers";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { profileUpdateSchema, readJsonBody } from "@/lib/server/validation";

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/profile" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (isExpectedProfileMismatch(req, auth.profileId)) {
      return NextResponse.json(
        {
          error: "Active account changed in another tab. Refreshing latest profile.",
          conflict: true,
          profileChanged: true,
        },
        { status: 409 }
      );
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = profileUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid profile fields", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { name, reg_no, recoveryPin } = parsed.data;
    if (recoveryPin !== undefined) {
      const pinRl = await checkRateLimit(`profile_pin:${auth.profileId}`, 10, 900, true);
      if (!pinRl.allowed) {
        return NextResponse.json(
          { error: "Too many PIN changes. Please wait 15 minutes." },
          { status: 429, headers: { "Retry-After": String(pinRl.retryAfterSeconds) } }
        );
      }
    } else {
      const metaRl = checkMemoryRateLimit(`profile_meta:${auth.profileId}`, 30, 60);
      if (!metaRl.allowed) {
        return NextResponse.json(
          { error: "Too many profile updates. Please pause briefly." },
          { status: 429, headers: { "Retry-After": String(metaRl.retryAfterSeconds) } }
        );
      }
    }

    const now = new Date().toISOString();
    const pinHash =
      recoveryPin !== undefined ? await hashRecoveryPinPepperedAsync(recoveryPin) : undefined;

    const supabase = getSupabaseAdmin();
    const saved = await saveProfileUpdate(supabase, {
      profileId: auth.profileId,
      name,
      reg_no,
      pinHash,
      now,
    });

    if (!saved.ok) {
      if (saved.status === 409) {
        return NextResponse.json({ error: saved.error }, { status: 409 });
      }
      logEvent("error", "profile_update_failed", {
        requestId,
        route: "/api/profile",
        error: saved.error,
      });
      return NextResponse.json(
        { error: saved.status === 404 ? "Profile not found" : "Failed to save profile" },
        { status: saved.status === 404 ? 404 : 500 }
      );
    }

    if (recoveryPin !== undefined) {
      await logSecurityEvent({
        eventType: "recovery_pin_set",
        profileId: auth.profileId,
        deviceId: auth.deviceId,
        ipHash: getClientIpHash(req),
      });
    } else if (name !== undefined || reg_no !== undefined) {
      await logSecurityEventBackground({
        eventType: "profile_updated",
        profileId: auth.profileId,
        deviceId: auth.deviceId,
        ipHash: getClientIpHash(req),
        metadata: {
          updatedName: name !== undefined,
          updatedRegNo: reg_no !== undefined,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      hasRecoveryPin: recoveryPin !== undefined ? true : undefined,
    });
  } catch (err) {
    logEvent("error", "profile_patch_error", {
      requestId,
      route: "/api/profile",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
