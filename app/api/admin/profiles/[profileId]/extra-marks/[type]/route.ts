import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import {
  EXTRA_MAX,
  adminExtraMarkPatchSchema,
  isExtraKey,
  readJsonBody,
  uuidSchema,
} from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function PUT(
  req: Request,
  context: { params: Promise<{ profileId: string; type: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/profiles/[profileId]/extra-marks/[type]" });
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

    const profileId = params.profileId?.trim();
    const type = params.type?.trim();
    if (!uuidSchema.safeParse(profileId).success) {
      return NextResponse.json({ error: "Invalid profile ID" }, { status: 400 });
    }
    if (!type || !isExtraKey(type)) {
      return NextResponse.json({ error: "Invalid extra mark type" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = adminExtraMarkPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid mark value" }, { status: 400 });
    }

    const maxAllowed = EXTRA_MAX[type];
    if (parsed.data.marks !== null && parsed.data.marks > maxAllowed) {
      return NextResponse.json(
        { error: `Marks for ${type} cannot exceed ${maxAllowed}` },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const { data: profile, error: profErr } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", profileId)
      .maybeSingle();

    if (profErr) {
      logEvent("error", "admin_extra_mark_lookup_failed", {
        requestId,
        route: "/api/admin/profiles/[profileId]/extra-marks/[type]",
        error: profErr.message,
      });
      return NextResponse.json({ error: "Failed to verify profile" }, { status: 500 });
    }
    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    const now = new Date().toISOString();
    const { error } = await supabase.from("extra_marks").upsert(
      {
        profile_id: profileId,
        type,
        marks: parsed.data.marks,
        updated_at: now,
      },
      { onConflict: "profile_id,type" }
    );

    if (error) {
      logEvent("error", "admin_extra_marks_upsert_failed", {
        requestId,
        route: "/api/admin/profiles/[profileId]/extra-marks/[type]",
        error: error.message,
      });
      return NextResponse.json({ error: "Failed to save extra marks" }, { status: 500 });
    }

    await logSecurityEventBackground({
      eventType: "admin_extra_marks_updated",
      profileId,
      ipHash: getClientIpHash(req),
      metadata: { admin: admin.username, type },
    });

    return NextResponse.json(
      { ok: true, updatedAt: now },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    logEvent("error", "admin_extra_marks_put_error", {
      requestId,
      route: "/api/admin/profiles/[profileId]/extra-marks/[type]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
