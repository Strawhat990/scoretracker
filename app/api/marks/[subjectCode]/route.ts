import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { reconcileMcqPatch, saveMarksPatch } from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { isValidSubjectCode } from "@/lib/server/subjectsCache";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { marksPatchSchema, readJsonBody } from "@/lib/server/validation";

export async function PUT(
  req: Request,
  context: { params: { subjectCode: string } }
) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/marks/[subjectCode]" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const subjectCode = context.params.subjectCode?.trim();
    if (!subjectCode || subjectCode.length > 20) {
      return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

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

    const burstRl = checkMemoryRateLimit(`marks_write:${auth.deviceId}`, 120, 60);
    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many save requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(burstRl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();

    const [subjectExists, existingResult] = await Promise.all([
      isValidSubjectCode(subjectCode),
      supabase
        .from("marks")
        .select("cia1, cia2, class_participation, mcq1, mcq2, mcq3, mcq4, mcq5, cia3, end_sem")
        .eq("profile_id", auth.profileId)
        .eq("subject_code", subjectCode)
        .maybeSingle(),
    ]);

    if (!subjectExists) {
      return NextResponse.json({ error: "Unknown subject" }, { status: 404 });
    }

    const { data: existing, error: existingErr } = existingResult;

    if (existingErr) {
      logEvent("error", "marks_read_failed", {
        requestId,
        route: "/api/marks/[subjectCode]",
        error: existingErr.message,
      });
      return NextResponse.json({ error: "Failed to load existing marks" }, { status: 500 });
    }

    const reconciled = reconcileMcqPatch(subjectCode, patch, existing);
    if (!reconciled.ok) {
      return NextResponse.json({ error: reconciled.error }, { status: 400 });
    }

    const now = new Date().toISOString();
    const { error: upsertErr } = await saveMarksPatch(
      supabase,
      auth.profileId,
      subjectCode,
      reconciled.patch,
      existing,
      now
    );
    if (upsertErr) {
      logEvent("error", "marks_upsert_failed", {
        requestId,
        route: "/api/marks/[subjectCode]",
        error: upsertErr.message,
      });
      return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
    }

    return NextResponse.json({ ok: true, updatedAt: now });
  } catch (err) {
    logEvent("error", "marks_put_error", {
      requestId,
      route: "/api/marks/[subjectCode]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
