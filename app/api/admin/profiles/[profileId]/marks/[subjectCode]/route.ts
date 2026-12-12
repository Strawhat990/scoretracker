import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { reconcileMcqPatch, saveMarksPatch } from "@/lib/server/marksHelpers";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { isValidSubjectCode } from "@/lib/server/subjectsCache";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { adminMarksPatchSchema, readJsonBody, uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function PUT(
  req: Request,
  context: { params: { profileId: string; subjectCode: string } }
) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/profiles/[profileId]/marks/[subjectCode]" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const profileId = context.params.profileId?.trim();
    const subjectCode = context.params.subjectCode?.trim();
    if (!uuidSchema.safeParse(profileId).success) {
      return NextResponse.json({ error: "Invalid profile ID" }, { status: 400 });
    }
    if (!subjectCode || subjectCode.length > 20) {
      return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = adminMarksPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid mark values", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const patch = parsed.data;
    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "Empty patch" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();

    const [
      { data: profile, error: profErr },
      subjectExists,
      { data: existing, error: existingErr },
    ] = await Promise.all([
      supabase.from("profiles").select("id").eq("id", profileId).maybeSingle(),
      isValidSubjectCode(subjectCode),
      supabase
        .from("marks")
        .select("cia1, cia2, class_participation, mcq1, mcq2, mcq3, mcq4, mcq5, cia3, end_sem")
        .eq("profile_id", profileId)
        .eq("subject_code", subjectCode)
        .maybeSingle(),
    ]);

    if (profErr || existingErr) {
      console.error("Admin marks lookup error:", profErr?.message ?? existingErr?.message);
      return NextResponse.json({ error: "Failed to verify profile or marks" }, { status: 500 });
    }
    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    if (!subjectExists) {
      return NextResponse.json({ error: "Unknown subject" }, { status: 404 });
    }

    const reconciled = reconcileMcqPatch(subjectCode, patch, existing);
    if (!reconciled.ok) {
      return NextResponse.json({ error: reconciled.error }, { status: 400 });
    }

    const now = new Date().toISOString();
    const { error: upsertErr } = await saveMarksPatch(
      supabase,
      profileId,
      subjectCode,
      reconciled.patch,
      existing,
      now
    );

    if (upsertErr) {
      console.error("Admin marks upsert error:", upsertErr.message);
      return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
    }

    await logSecurityEvent({
      eventType: "admin_marks_updated",
      profileId,
      ipHash: getClientIpHash(req),
      metadata: {
        admin: admin.username,
        subjectCode,
        fields: Object.keys(reconciled.patch),
      },
    });

    return NextResponse.json(
      { ok: true, updatedAt: now },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    logEvent("error", "admin_marks_put_error", {
      requestId,
      route: "/api/admin/profiles/[profileId]/marks/[subjectCode]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
