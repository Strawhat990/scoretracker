import { NextResponse } from "next/server";
import { authenticateDevice, isExpectedProfileMismatch } from "@/lib/server/auth";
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
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import {
  extractBaseUpdatedAt,
  isBoundedMarkPatchObject,
  marksPatchSchema,
  readJsonBody,
  validateDynamicMarksPatch,
} from "@/lib/server/validation";

const SUBJECT_CODE_PARAM_RE = /^[A-Za-z0-9_-]{1,20}$/;

export const dynamic = "force-dynamic";

export async function PUT(
  req: Request,
  context: { params: Promise<{ subjectCode: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/marks/[subjectCode]" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (isExpectedProfileMismatch(req, auth.profileId)) {
      return NextResponse.json(
        {
          error: "Active account changed in another tab. Refreshing latest marks.",
          conflict: true,
          profileChanged: true,
        },
        { status: 409 }
      );
    }

    const subjectCode = canonicalizeIdentifier(params.subjectCode ?? "");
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

    const burstRl = checkMemoryRateLimit(`marks_write:${auth.deviceId}`, 120, 60);
    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many save requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(burstRl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();

    const [resolvedSubject, existingResult] = await Promise.all([
      resolveProfileSubject(supabase, auth.profileId, subjectCode),
      loadExistingMarksRow(supabase, auth.profileId, subjectCode),
    ]);

    if (!resolvedSubject) {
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

    const extracted = extractBaseUpdatedAt(rawBody);
    if (extracted.invalid) {
      return NextResponse.json({ error: "Invalid baseUpdatedAt timestamp" }, { status: 400 });
    }
    const { baseUpdatedAt, cleanedBody } = extracted;

    let finalPatch: Record<string, number | null>;
    const hasCustomMarksProp = Object.prototype.hasOwnProperty.call(cleanedBody, "custom_marks");

    if (matchesDefaultSplitUp(subjectCode, resolvedSubject.splitUp) && !hasCustomMarksProp) {
      const parsed = marksPatchSchema.safeParse(cleanedBody);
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
      const validated = validateDynamicMarksPatch(cleanedBody, resolvedSubject.splitUp);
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
    const { error: upsertErr, row: savedRow, conflict } = await saveMarksPatchAtomic(
      supabase,
      auth.profileId,
      subjectCode,
      resolvedSubject.splitUp,
      finalPatch,
      existing,
      now,
      baseUpdatedAt
    );
    if (upsertErr) {
      logEvent("error", "marks_upsert_failed", {
        requestId,
        route: "/api/marks/[subjectCode]",
        code: upsertErr.code,
        error: upsertErr.message,
      });
      if (upsertErr.code === "23503") {
        return NextResponse.json(
          { error: "Account merge in progress — retrying save." },
          { status: 503 }
        );
      }
      if (isMissingRelationError(upsertErr)) {
        return NextResponse.json(
          { error: "Database migration required for custom mark fields" },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
    }

    if (conflict) {
      const serverUpdatedAt =
        typeof savedRow?.updated_at === "string" ? savedRow.updated_at : now;
      return NextResponse.json(
        {
          error: "These marks were updated on another device. Refreshed latest version.",
          conflict: true,
          updatedAt: serverUpdatedAt,
          marks: savedRow ?? existing,
        },
        { status: 409 }
      );
    }

    const marks =
      savedRow ??
      buildResponseMarksRow(auth.profileId, subjectCode, finalPatch, existing, now);
    const effectiveUpdatedAt =
      typeof marks?.updated_at === "string" ? marks.updated_at : now;
    return NextResponse.json({ ok: true, updatedAt: effectiveUpdatedAt, marks });
  } catch (err) {
    logEvent("error", "marks_put_error", {
      requestId,
      route: "/api/marks/[subjectCode]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
