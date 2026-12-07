import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { buildMergedMarksRow } from "@/lib/server/marksHelpers";
import { verifySameOrigin } from "@/lib/server/origin";
import { isValidSubjectCode } from "@/lib/server/subjectsCache";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { adminMarksPatchSchema, uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function PUT(
  req: Request,
  context: { params: { profileId: string; subjectCode: string } }
) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    const admin = requireAdmin(req);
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

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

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

    const now = new Date().toISOString();
    const merged = buildMergedMarksRow(profileId, subjectCode, patch, existing, now);

    const { error: upsertErr } = await supabase
      .from("marks")
      .upsert(merged, { onConflict: "profile_id,subject_code" });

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
        fields: Object.keys(patch),
      },
    });

    return NextResponse.json(
      { ok: true, updatedAt: now },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("PUT /api/admin/profiles/[profileId]/marks/[subjectCode] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
