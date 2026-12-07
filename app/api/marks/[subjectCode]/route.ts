import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { verifySameOrigin } from "@/lib/server/origin";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { isValidSubjectCode } from "@/lib/server/subjectsCache";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { marksPatchSchema } from "@/lib/server/validation";

export async function PUT(
  req: Request,
  context: { params: { subjectCode: string } }
) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const subjectCode = context.params.subjectCode?.trim();
    if (!subjectCode || subjectCode.length > 20) {
      return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = marksPatchSchema.safeParse(rawBody);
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

    const [burstRl, subjectExists, existingResult] = await Promise.all([
      checkRateLimit(`marks_write:${auth.deviceId}`, 120, 60, false),
      isValidSubjectCode(subjectCode),
      supabase
        .from("marks")
        .select("cia1, cia2, class_participation, mcq1, mcq2, mcq3, mcq4, mcq5, cia3, end_sem")
        .eq("profile_id", auth.profileId)
        .eq("subject_code", subjectCode)
        .maybeSingle(),
    ]);

    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many save requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(burstRl.retryAfterSeconds) } }
      );
    }

    if (!subjectExists) {
      return NextResponse.json({ error: "Unknown subject" }, { status: 404 });
    }

    const { data: existing, error: existingErr } = existingResult;

    if (existingErr) {
      console.error("Marks read error:", existingErr.message);
      return NextResponse.json({ error: "Failed to load existing marks" }, { status: 500 });
    }

    const now = new Date().toISOString();
    const merged = {
      profile_id: auth.profileId,
      subject_code: subjectCode,
      cia1: "cia1" in patch ? patch.cia1 ?? null : existing?.cia1 ?? null,
      cia2: "cia2" in patch ? patch.cia2 ?? null : existing?.cia2 ?? null,
      class_participation:
        "class_participation" in patch
          ? patch.class_participation ?? null
          : existing?.class_participation ?? null,
      mcq1: "mcq1" in patch ? patch.mcq1 ?? null : existing?.mcq1 ?? null,
      mcq2: "mcq2" in patch ? patch.mcq2 ?? null : existing?.mcq2 ?? null,
      mcq3: "mcq3" in patch ? patch.mcq3 ?? null : existing?.mcq3 ?? null,
      mcq4: "mcq4" in patch ? patch.mcq4 ?? null : existing?.mcq4 ?? null,
      mcq5: "mcq5" in patch ? patch.mcq5 ?? null : existing?.mcq5 ?? null,
      cia3: "cia3" in patch ? patch.cia3 ?? null : existing?.cia3 ?? null,
      end_sem: "end_sem" in patch ? patch.end_sem ?? null : existing?.end_sem ?? null,
      updated_at: now,
    };

    const { error: upsertErr } = await supabase
      .from("marks")
      .upsert(merged, { onConflict: "profile_id,subject_code" });
    if (upsertErr) {
      console.error("Marks upsert error:", upsertErr.message);
      return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
    }

    return NextResponse.json({ ok: true, updatedAt: now });
  } catch (err) {
    console.error("PUT /api/marks/[subjectCode] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
