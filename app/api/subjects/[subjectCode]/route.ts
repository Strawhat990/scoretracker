import { NextResponse } from "next/server";
import { authenticateDevice, isExpectedProfileMismatch } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import {
  ensureProfileSubjectsInitialized,
  isMissingRelationError,
  loadProfileSubjectsOrDefaults,
  normalizeSplitUp,
} from "@/lib/server/marksHelpers";
import { canonicalizeIdentifier } from "@/lib/server/normalize";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, updateSubjectSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const SUBJECT_CODE_PARAM_RE = /^[A-Za-z0-9_-]{2,16}$/;
const LEGACY_SUBJECT_CODE_PARAM_RE = /^[A-Za-z0-9_-]{1,20}$/;
const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

export async function PATCH(
  req: Request,
  context: { params: Promise<{ subjectCode: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", {
        requestId,
        route: "/api/subjects/[subjectCode]",
      });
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
          error: "Active account changed in another tab. Refreshing latest subjects.",
          conflict: true,
          profileChanged: true,
        },
        { status: 409 }
      );
    }

    const subjectCode = canonicalizeIdentifier(params.subjectCode ?? "");
    if (!subjectCode || !LEGACY_SUBJECT_CODE_PARAM_RE.test(subjectCode)) {
      return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
    }

    const rl = checkMemoryRateLimit(`subjects_write:${auth.deviceId}`, 60, 60);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many subject updates. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 32_768 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }

    const parsed = updateSubjectSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid subject update payload", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const ensured = await ensureProfileSubjectsInitialized(supabase, auth.profileId, requestId);
    if (!ensured.ok) {
      return NextResponse.json({ error: ensured.error }, { status: ensured.status });
    }

    const existing = ensured.rows.find((r) => r.code === subjectCode);
    if (!existing) {
      if (!SUBJECT_CODE_PARAM_RE.test(subjectCode)) {
        return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
      }
      return NextResponse.json({ error: "Subject not found" }, { status: 404 });
    }

    const nextCode = parsed.data.code ?? existing.code;
    const nextShortName = parsed.data.short_name ?? existing.short_name;
    const nextFullName = parsed.data.full_name ?? existing.full_name;
    const nextTrimester = parsed.data.trimester ?? existing.trimester;
    const nextColorHex =
      parsed.data.color_hex !== undefined ? parsed.data.color_hex : existing.color_hex;
    const nextSplitUp =
      parsed.data.split_up ?? normalizeSplitUp(existing.split_up, existing.code);
    const nextSortOrder =
      parsed.data.sort_order !== undefined ? parsed.data.sort_order : existing.sort_order;
    const nextIsArchived =
      parsed.data.is_archived !== undefined ? parsed.data.is_archived : existing.is_archived;

    const renamed = nextCode !== subjectCode;
    const now = new Date().toISOString();

    if (renamed) {
      const collision = ensured.rows.find(
        (r) => r.code !== subjectCode && r.code.toLowerCase() === nextCode.toLowerCase()
      );
      if (collision) {
        return NextResponse.json(
          { error: `Subject code ${collision.code} already exists.` },
          { status: 409 }
        );
      }

      const { error: renameErr } = await supabase.rpc("rename_profile_subject", {
        p_profile_id: auth.profileId,
        p_old_code: subjectCode,
        p_new_code: nextCode,
        p_short_name: nextShortName,
        p_full_name: nextFullName,
        p_trimester: nextTrimester,
        p_color_hex: nextColorHex,
        p_split_up: nextSplitUp,
        p_sort_order: nextSortOrder,
        p_is_archived: nextIsArchived,
      });

      if (renameErr) {
        if (renameErr.code === "23505") {
          const isMarksConflict = (renameErr as { details?: string }).details === "marks_conflict";
          return NextResponse.json(
            {
              error: isMarksConflict
                ? "Target subject code already has saved marks. Move or clear those marks before renaming."
                : "Subject code already exists",
            },
            { status: 409 }
          );
        }
        if (isMissingRelationError(renameErr)) {
          logEvent("error", "subject_rename_migration_missing", {
            requestId,
            route: "/api/subjects/[subjectCode]",
            code: renameErr.code,
            error: renameErr.message,
          });
          return NextResponse.json(
            { error: "Custom subjects require the latest database migration." },
            { status: 503 }
          );
        }
        logEvent("error", "subject_rename_failed", {
          requestId,
          route: "/api/subjects/[subjectCode]",
          error: renameErr.message,
        });
        return NextResponse.json({ error: "Failed to update subject" }, { status: 500 });
      }
    } else {
      const { error: updErr } = await supabase
        .from("profile_subjects")
        .update({
          short_name: nextShortName,
          full_name: nextFullName,
          trimester: nextTrimester,
          color_hex: nextColorHex,
          split_up: nextSplitUp,
          sort_order: nextSortOrder,
          is_archived: nextIsArchived,
          updated_at: now,
        })
        .eq("profile_id", auth.profileId)
        .eq("code", subjectCode);

      if (updErr) {
        if (isMissingRelationError(updErr)) {
          logEvent("error", "subject_update_migration_missing", {
            requestId,
            route: "/api/subjects/[subjectCode]",
            code: updErr.code,
            error: updErr.message,
          });
          return NextResponse.json(
            { error: "Custom subjects require the latest database migration." },
            { status: 503 }
          );
        }
        logEvent("error", "subject_update_failed", {
          requestId,
          route: "/api/subjects/[subjectCode]",
          error: updErr.message,
        });
        return NextResponse.json({ error: "Failed to update subject" }, { status: 500 });
      }
    }

    const reloaded = await loadProfileSubjectsOrDefaults(supabase, auth.profileId, {
      includeArchived: true,
    });
    if (reloaded.error) {
      logEvent("warn", "subject_patch_reload_failed", {
        requestId,
        route: "/api/subjects/[subjectCode]",
        error: reloaded.error.message,
      });
    }
    const updatedSubject = reloaded.error
      ? undefined
      : reloaded.subjects.find((s) => s.code === nextCode);

    return NextResponse.json(
      {
        ok: true,
        ...(updatedSubject ? { subject: updatedSubject } : {}),
        ...(reloaded.error ? {} : { subjects: reloaded.subjects }),
        ...(renamed ? { renamedFrom: subjectCode, renamedTo: nextCode } : {}),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logEvent("error", "subjects_patch_error", {
      requestId,
      route: "/api/subjects/[subjectCode]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ subjectCode: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", {
        requestId,
        route: "/api/subjects/[subjectCode]",
      });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }

    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (isExpectedProfileMismatch(req, auth.profileId)) {
      return NextResponse.json(
        {
          error: "Active account changed in another tab. Refreshing latest subjects.",
          conflict: true,
          profileChanged: true,
        },
        { status: 409 }
      );
    }

    const subjectCode = canonicalizeIdentifier(params.subjectCode ?? "");
    if (!subjectCode || !LEGACY_SUBJECT_CODE_PARAM_RE.test(subjectCode)) {
      return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
    }

    const rl = checkMemoryRateLimit(`subjects_write:${auth.deviceId}`, 60, 60);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many subject updates. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const url = new URL(req.url);
    const purgeParam = url.searchParams.get("purgeMarks") ?? url.searchParams.get("purge");
    const purgeMarks = purgeParam === "1" || purgeParam === "true";

    const supabase = getSupabaseAdmin();
    const ensured = await ensureProfileSubjectsInitialized(supabase, auth.profileId, requestId);
    if (!ensured.ok) {
      return NextResponse.json({ error: ensured.error }, { status: ensured.status });
    }

    const existing = ensured.rows.find((r) => r.code === subjectCode);
    if (!existing) {
      if (!SUBJECT_CODE_PARAM_RE.test(subjectCode)) {
        return NextResponse.json({ error: "Invalid subject code" }, { status: 400 });
      }
      return NextResponse.json({ error: "Subject not found" }, { status: 404 });
    }

    if (purgeMarks) {
      let deletedByRpc = false;
      if (typeof supabase?.rpc === "function") {
        try {
          const { data: rpcRows, error: rpcErr } = await supabase.rpc("delete_profile_subject", {
            p_profile_id: auth.profileId,
            p_code: subjectCode,
            p_purge_marks: true,
          });
          if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0 && "deleted" in rpcRows[0]) {
            if (!rpcRows[0].deleted) {
              return NextResponse.json({ error: "Subject not found" }, { status: 404 });
            }
            deletedByRpc = true;
          } else if (rpcErr && !isMissingRelationError(rpcErr)) {
            logEvent("error", "subject_delete_rpc_failed", {
              requestId,
              route: "/api/subjects/[subjectCode]",
              error: rpcErr.message,
            });
            return NextResponse.json({ error: "Failed to delete subject" }, { status: 500 });
          }
        } catch {
          deletedByRpc = false;
        }
      }

      if (!deletedByRpc) {
        const { error: subjDelErr } = await supabase
          .from("profile_subjects")
          .delete()
          .eq("profile_id", auth.profileId)
          .eq("code", subjectCode);

        if (subjDelErr) {
          if (isMissingRelationError(subjDelErr)) {
            logEvent("error", "subject_delete_migration_missing", {
              requestId,
              route: "/api/subjects/[subjectCode]",
              code: subjDelErr.code,
              error: subjDelErr.message,
            });
            return NextResponse.json(
              { error: "Custom subjects require the latest database migration." },
              { status: 503 }
            );
          }
          logEvent("error", "subject_delete_failed", {
            requestId,
            route: "/api/subjects/[subjectCode]",
            error: subjDelErr.message,
          });
          return NextResponse.json({ error: "Failed to delete subject" }, { status: 500 });
        }

        const { error: marksDelErr } = await supabase
          .from("marks")
          .delete()
          .eq("profile_id", auth.profileId)
          .eq("subject_code", subjectCode);

        if (marksDelErr) {
          logEvent("error", "subject_purge_marks_failed", {
            requestId,
            route: "/api/subjects/[subjectCode]",
            error: marksDelErr.message,
          });
          return NextResponse.json({ error: "Failed to purge subject marks" }, { status: 500 });
        }
      }

      const reloaded = await loadProfileSubjectsOrDefaults(supabase, auth.profileId, {
        includeArchived: true,
      });
      if (reloaded.error) {
        logEvent("warn", "subject_delete_reload_failed", {
          requestId,
          route: "/api/subjects/[subjectCode]",
          error: reloaded.error.message,
        });
      }

      let ipHash: string | null = null;
      try {
        ipHash = getClientIpHash(req);
      } catch {
        ipHash = null;
      }
      await logSecurityEventBackground({
        eventType: "subject_purged",
        profileId: auth.profileId,
        deviceId: auth.deviceId,
        ipHash,
        metadata: { code: subjectCode },
      });

      return NextResponse.json(
        {
          ok: true,
          deleted: true,
          ...(reloaded.error ? {} : { subjects: reloaded.subjects }),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    const { error: archErr } = await supabase
      .from("profile_subjects")
      .update({ is_archived: true, updated_at: new Date().toISOString() })
      .eq("profile_id", auth.profileId)
      .eq("code", subjectCode);

    if (archErr) {
      if (isMissingRelationError(archErr)) {
        logEvent("error", "subject_archive_migration_missing", {
          requestId,
          route: "/api/subjects/[subjectCode]",
          code: archErr.code,
          error: archErr.message,
        });
        return NextResponse.json(
          { error: "Custom subjects require the latest database migration." },
          { status: 503 }
        );
      }
      logEvent("error", "subject_archive_failed", {
        requestId,
        route: "/api/subjects/[subjectCode]",
        error: archErr.message,
      });
      return NextResponse.json({ error: "Failed to archive subject" }, { status: 500 });
    }

    const reloaded = await loadProfileSubjectsOrDefaults(supabase, auth.profileId, {
      includeArchived: true,
    });
    if (reloaded.error) {
      logEvent("warn", "subject_archive_reload_failed", {
        requestId,
        route: "/api/subjects/[subjectCode]",
        error: reloaded.error.message,
      });
    }

    return NextResponse.json(
      {
        ok: true,
        archived: true,
        ...(reloaded.error ? {} : { subjects: reloaded.subjects }),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logEvent("error", "subjects_delete_error", {
      requestId,
      route: "/api/subjects/[subjectCode]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
