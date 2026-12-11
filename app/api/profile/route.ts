import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash, hashSecretScrypt } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { canonicalFoldLower, escapeLikeExact } from "@/lib/server/normalize";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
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
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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

    const updatePayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (name !== undefined) {
      updatePayload.name = name || null;
    }
    if (reg_no !== undefined) {
      updatePayload.reg_no = reg_no || null;
    }
    if (recoveryPin !== undefined) {
      updatePayload.recovery_pin_hash = hashSecretScrypt(recoveryPin);
    }

    const supabase = getSupabaseAdmin();

    if (reg_no) {
      const targetFolded = canonicalFoldLower(reg_no);
      const [{ data: currentProfile, error: curErr }, { data: otherMatches, error: dupErr }] =
        await Promise.all([
          supabase
            .from("profiles")
            .select("reg_no")
            .eq("id", auth.profileId)
            .maybeSingle(),
          supabase
            .from("profiles")
            .select("id, reg_no")
            .neq("id", auth.profileId)
            .ilike("reg_no", escapeLikeExact(reg_no))
            .limit(10),
        ]);

      if (curErr || dupErr) {
        console.error("Profile reg_no check error:", curErr?.message ?? dupErr?.message);
        return NextResponse.json({ error: "Failed to verify registration number" }, { status: 500 });
      }

      const currentFolded = currentProfile?.reg_no
        ? canonicalFoldLower(currentProfile.reg_no)
        : null;
      const hasOtherOwner = (otherMatches ?? []).some(
        (row) => row.reg_no && canonicalFoldLower(row.reg_no) === targetFolded
      );
      if (hasOtherOwner && currentFolded !== targetFolded) {
        return NextResponse.json(
          { error: "That registration number is already linked to another profile." },
          { status: 409 }
        );
      }
    }

    const { error } = await supabase
      .from("profiles")
      .update(updatePayload)
      .eq("id", auth.profileId);

    if (error) {
      logEvent("error", "profile_update_failed", {
        requestId,
        route: "/api/profile",
        error: error.message,
      });
      return NextResponse.json({ error: "Failed to save profile" }, { status: 500 });
    }

    if (recoveryPin !== undefined) {
      await logSecurityEvent({
        eventType: "recovery_pin_set",
        profileId: auth.profileId,
        deviceId: auth.deviceId,
        ipHash: getClientIpHash(req),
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
