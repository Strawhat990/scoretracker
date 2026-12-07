import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { verifySameOrigin } from "@/lib/server/origin";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { adminDevicePatchSchema, uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  context: { params: { deviceId: string } }
) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    const admin = requireAdmin(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const deviceId = context.params.deviceId?.trim();
    if (!uuidSchema.safeParse(deviceId).success) {
      return NextResponse.json({ error: "Invalid device ID" }, { status: 400 });
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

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
      console.error("Admin device lookup error:", lookupErr.message);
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
      console.error("Admin device update error:", updErr.message);
      return NextResponse.json({ error: "Failed to update device" }, { status: 500 });
    }

    await logSecurityEvent({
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
    console.error("PATCH /api/admin/devices/[deviceId] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
