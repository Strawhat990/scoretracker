import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { adminDevicePatchSchema, readJsonBody, uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  context: { params: Promise<{ deviceId: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/devices/[deviceId]" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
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

    const deviceId = params.deviceId?.trim();
    if (!uuidSchema.safeParse(deviceId).success) {
      return NextResponse.json({ error: "Invalid device ID" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = adminDevicePatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid device payload" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: existing, error: lookupErr } = await supabase
      .from("devices")
      .select("device_id, profile_id")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (lookupErr) {
      logEvent("error", "admin_device_lookup_failed", {
        requestId,
        route: "/api/admin/devices/[deviceId]",
        error: lookupErr.message,
      });
      return NextResponse.json({ error: "Failed to verify device" }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: "Device not found" }, { status: 404 });
    }

    const revokedAt = parsed.data.revoked ? new Date().toISOString() : null;
    const { error: updErr } = await supabase
      .from("devices")
      .update({ revoked_at: revokedAt })
      .eq("device_id", deviceId);

    if (updErr) {
      logEvent("error", "admin_device_update_failed", {
        requestId,
        route: "/api/admin/devices/[deviceId]",
        error: updErr.message,
      });
      return NextResponse.json({ error: "Failed to update device" }, { status: 500 });
    }

    await logSecurityEventBackground({
      eventType: parsed.data.revoked ? "admin_device_revoked" : "admin_device_restored",
      profileId: existing.profile_id,
      deviceId,
      ipHash: getClientIpHash(req),
      metadata: { admin: admin.username },
    });

    return NextResponse.json(
      { ok: true, revoked_at: revokedAt },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    logEvent("error", "admin_device_patch_error", {
      requestId,
      route: "/api/admin/devices/[deviceId]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
