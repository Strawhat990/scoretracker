import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash, hashRecoveryPinPepperedAsync } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { saveProfileUpdate } from "@/lib/server/profileHelpers";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { adminProfilePatchSchema, readJsonBody, uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  context: { params: Promise<{ profileId: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/profiles/[profileId]" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const adminRl = checkMemoryRateLimit(`admin_mut:${admin.username}`, 120, 60);
    if (!adminRl.allowed) {
      return NextResponse.json(
        { error: "Too many admin actions. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(adminRl.retryAfterSeconds) } }
      );
    }

    const profileId = params.profileId?.trim();
    if (!uuidSchema.safeParse(profileId).success) {
      return NextResponse.json({ error: "Invalid profile ID" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = adminProfilePatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid profile payload", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const { data: existing, error: lookupErr } = await supabase
      .from("profiles")
      .select("id, reg_no")
      .eq("id", profileId)
      .maybeSingle();

    if (lookupErr) {
      console.error("Admin profile lookup error:", lookupErr.message);
      return NextResponse.json({ error: "Failed to verify profile" }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    const { name, reg_no, recoveryPin, clearRecoveryPin, clearRecoveryKey } = parsed.data;
    const now = new Date().toISOString();
    const pinHash =
      !clearRecoveryPin && recoveryPin !== undefined
        ? await hashRecoveryPinPepperedAsync(recoveryPin)
        : undefined;

    const saved = await saveProfileUpdate(supabase, {
      profileId,
      name,
      reg_no,
      knownCurrentRegNo: existing.reg_no ?? null,
      pinHash,
      clearPin: Boolean(clearRecoveryPin),
      clearRecoveryKey: Boolean(clearRecoveryKey),
      now,
    });

    if (!saved.ok) {
      if (saved.status === 409 || saved.status === 404) {
        return NextResponse.json({ error: saved.error }, { status: saved.status });
      }
      console.error("Admin profile update error:", saved.error);
      return NextResponse.json({ error: "Failed to update profile" }, { status: 500 });
    }

    await logSecurityEventBackground({
      eventType: "admin_profile_updated",
      profileId,
      ipHash: getClientIpHash(req),
      metadata: {
        admin: admin.username,
        fields: Object.keys(parsed.data),
      },
    });

    return NextResponse.json(
      { ok: true, updatedAt: now },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    logEvent("error", "admin_profile_patch_error", {
      requestId,
      route: "/api/admin/profiles/[profileId]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ profileId: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/profiles/[profileId]" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const adminRl = checkMemoryRateLimit(`admin_mut:${admin.username}`, 120, 60);
    if (!adminRl.allowed) {
      return NextResponse.json(
        { error: "Too many admin actions. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(adminRl.retryAfterSeconds) } }
      );
    }

    const profileId = params.profileId?.trim();
    if (!uuidSchema.safeParse(profileId).success) {
      return NextResponse.json({ error: "Invalid profile ID" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: existing, error: lookupErr } = await supabase
      .from("profiles")
      .select("id, name, reg_no")
      .eq("id", profileId)
      .maybeSingle();

    if (lookupErr) {
      console.error("Admin delete lookup error:", lookupErr.message);
      return NextResponse.json({ error: "Failed to verify profile" }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    const { error: delErr } = await supabase
      .from("profiles")
      .delete()
      .eq("id", profileId);

    if (delErr) {
      console.error("Admin profile delete error:", delErr.message);
      return NextResponse.json({ error: "Failed to delete profile" }, { status: 500 });
    }

    await logSecurityEventBackground({
      eventType: "admin_profile_deleted",
      ipHash: getClientIpHash(req),
      metadata: {
        admin: admin.username,
        deletedProfileId: profileId,
        hadName: Boolean(existing.name),
        hadRegNo: Boolean(existing.reg_no),
      },
    });

    return NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    logEvent("error", "admin_profile_delete_error", {
      requestId,
      route: "/api/admin/profiles/[profileId]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
