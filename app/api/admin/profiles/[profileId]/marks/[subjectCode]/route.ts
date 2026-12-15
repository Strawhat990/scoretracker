import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import {
  buildResponseMarksRow,
  isMissingRelationError,
  loadExistingMarksRow,
  matchesDefaultSplitUp,
  reconcileDynamicMarksPatch,
  reconcileMcqPatch,
  resolveProfileSubject,
  saveMarksPatchAtomic,
} from "@/lib/server/marksHelpers";
import { canonicalizeIdentifier } from "@/lib/server/normalize";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import {
  adminMarksPatchSchema,
  isBoundedMarkPatchObject,
  readJsonBody,
  uuidSchema,
  validateDynamicMarksPatch,
} from "@/lib/server/validation";

export const dynamic = "force-dynamic";

const SUBJECT_CODE_PARAM_RE = /^[A-Za-z0-9_-]{1,20}$/;

export async function PUT(
  req: Request,
  context: { params: Promise<{ profileId: string; subjectCode: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", {
        requestId,
        route: "/api/admin/profiles/[profileId]/marks/[subjectCode]",
      });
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
    const subjectCode = canonicalizeIdentifier(params.subjectCode ?? "");
    if (!uuidSchema.safeParse(profileId).success) {
      return NextResponse.json({ error: "Invalid profile ID" }, { status: 400 });
    }
    if (!subjectCode || !SUBJECT_CODE_PARAM_RE.test(subjectCode)) {
      return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;
    if (!isBoundedMarkPatchObject(rawBody)) {
      return NextResponse.json({ error: "Invalid or oversized mark patch" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();

    const [
      { data: profile, error: profErr },
      resolvedSubject,
      { data: existing, error: existingErr },
    ] = await Promise.all([
      supabase.from("profiles").select("id").eq("id", profileId).maybeSingle(),
      resolveProfileSubject(supabase, profileId, subjectCode),
      loadExistingMarksRow(supabase, profileId, subjectCode),
    ]);

    if (profErr || existingErr) {
      logEvent("error", "admin_marks_lookup_failed", {
        requestId,
        route: "/api/admin/profiles/[profileId]/marks/[subjectCode]",
        error: profErr?.message ?? existingErr?.message,
      });
      return NextResponse.json({ error: "Failed to verify profile or marks" }, { status: 500 });
    }
    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    if (!resolvedSubject) {
      return NextResponse.json({ error: "Unknown subject" }, { status: 404 });
    }

    let finalPatch: Record<string, number | null>;
    const hasCustomMarksProp = Object.prototype.hasOwnProperty.call(rawBody, "custom_marks");

    if (matchesDefaultSplitUp(subjectCode, resolvedSubject.splitUp) && !hasCustomMarksProp) {
      const parsed = adminMarksPatchSchema.safeParse(rawBody);
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid mark values", details: parsed.error.flatten().fieldErrors },
          { status: 400 }
        );
      }
      if (Object.keys(parsed.data).length === 0) {
        return NextResponse.json({ error: "Empty patch" }, { status: 400 });
      }
      const reconciled = reconcileMcqPatch(subjectCode, parsed.data, existing);
      if (!reconciled.ok) {
        return NextResponse.json({ error: reconciled.error }, { status: 400 });
      }
      finalPatch = reconciled.patch as Record<string, number | null>;
    } else {
      const validated = validateDynamicMarksPatch(rawBody, resolvedSubject.splitUp);
      if (!validated.ok) {
        return NextResponse.json({ error: validated.error }, { status: 400 });
      }
      const reconciled = reconcileDynamicMarksPatch(
        resolvedSubject.splitUp,
        validated.patch,
        existing
      );
      if (!reconciled.ok) {
        return NextResponse.json({ error: reconciled.error }, { status: 400 });
      }
      finalPatch = reconciled.patch;
    }

    const now = new Date().toISOString();
    const { error: upsertErr, row: savedRow } = await saveMarksPatchAtomic(
      supabase,
      profileId,
      subjectCode,
      resolvedSubject.splitUp,
      finalPatch,
      existing,
      now
    );

    if (upsertErr) {
      logEvent("error", "admin_marks_upsert_failed", {
        requestId,
        route: "/api/admin/profiles/[profileId]/marks/[subjectCode]",
        error: upsertErr.message,
      });
      if (isMissingRelationError(upsertErr)) {
        return NextResponse.json(
          { error: "Database migration required for custom mark fields" },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
    }

    await logSecurityEventBackground({
      eventType: "admin_marks_updated",
      profileId,
      ipHash: getClientIpHash(req),
      metadata: {
        admin: admin.username,
        subjectCode,
        fields: Object.keys(finalPatch),
      },
    });

    const marks =
      savedRow ?? buildResponseMarksRow(profileId, subjectCode, finalPatch, existing, now);
    return NextResponse.json(
      { ok: true, updatedAt: now, marks },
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
