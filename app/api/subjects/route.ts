import { NextResponse } from "next/server";
import { attachSessionCookie, authenticateDevice, isExpectedProfileMismatch } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import {
  ensureProfileSubjectsInitialized,
  isMissingRelationError,
  loadProfileSubjectsOrDefaults,
  mapDefaultSubject,
  mapProfileSubjectRow,
  ProfileSubjectDbRow,
} from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getCachedSubjects } from "@/lib/server/subjectsCache";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import {
  createSubjectSchema,
  readJsonBody,
  subjectsBulkSchema,
} from "@/lib/server/validation";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const MAX_PROFILE_SUBJECTS = 100;
const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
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

    const rl = checkMemoryRateLimit(`subjects_read:${auth.deviceId}`, 120, 60);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const url = new URL(req.url);
    const includeArchivedParam = url.searchParams.get("includeArchived");
    const includeArchived = includeArchivedParam === "1" || includeArchivedParam === "true";

    const supabase = getSupabaseAdmin();
    const result = await loadProfileSubjectsOrDefaults(supabase, auth.profileId, {
      includeArchived,
    });

    if (result.error) {
      logEvent("error", "subjects_get_failed", {
        requestId,
        route: "/api/subjects",
        error: result.error.message,
      });
      return NextResponse.json({ error: "Failed to load subjects" }, { status: 500 });
    }

    const res = NextResponse.json(
      {
        subjects: result.subjects,
        customized: result.customized,
        isCustomized: result.customized,
      },
      { headers: NO_STORE_HEADERS }
    );

    if (auth.via === "header" || auth.needsCookieRefresh) {
      attachSessionCookie(res, auth.deviceId, auth.secretHash);
    }

    return res;
  } catch (err) {
    logEvent("error", "subjects_get_error", { requestId, route: "/api/subjects", err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/subjects" });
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

    const parsed = createSubjectSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid subject payload", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const ensured = await ensureProfileSubjectsInitialized(supabase, auth.profileId, requestId);
    if (!ensured.ok) {
      return NextResponse.json({ error: ensured.error }, { status: ensured.status });
    }

    if (ensured.rows.length >= MAX_PROFILE_SUBJECTS) {
      return NextResponse.json(
        { error: "Maximum number of subjects reached for this profile" },
        { status: 400 }
      );
    }

    const duplicate = ensured.rows.find(
      (r) => r.code.toLowerCase() === parsed.data.code.toLowerCase()
    );
    if (duplicate) {
      return NextResponse.json(
        {
          error: duplicate.is_archived
            ? `Subject code ${duplicate.code} is currently archived. Restore or delete it permanently before reusing this code.`
            : `Subject code ${duplicate.code} already exists.`,
        },
        { status: 409 }
      );
    }

    const nextSortOrder =
      parsed.data.sort_order ??
      ensured.rows
        .filter((r) => r.trimester === parsed.data.trimester)
        .reduce((max, r) => Math.max(max, Number(r.sort_order ?? 0)), 0) + 1;

    const now = new Date().toISOString();
    let inserted: unknown = null;
    let insErr: { code?: string; message: string } | null = null;
    let createdViaRpc = false;

    if (typeof supabase?.rpc === "function") {
      try {
        const { data: rpcRows, error: rpcErr } = await supabase.rpc("create_profile_subject", {
          p_profile_id: auth.profileId,
          p_code: parsed.data.code,
          p_short_name: parsed.data.short_name,
          p_full_name: parsed.data.full_name,
          p_trimester: parsed.data.trimester,
          p_sort_order: nextSortOrder,
          p_color_hex: parsed.data.color_hex,
          p_split_up: parsed.data.split_up,
          p_max_subjects: MAX_PROFILE_SUBJECTS,
          p_now: now,
        });
        if (
          !rpcErr &&
          Array.isArray(rpcRows) &&
          rpcRows.length > 0 &&
          "created" in rpcRows[0]
        ) {
          createdViaRpc = true;
          const row = rpcRows[0] as {
            created?: boolean;
            reason?: string;
            subject?: ProfileSubjectDbRow | null;
          };
          if (!row.created || !row.subject) {
            if (row.reason === "limit_reached") {
              return NextResponse.json(
                { error: "Maximum number of subjects reached for this profile" },
                { status: 400 }
              );
            }
            if (row.reason === "duplicate_code") {
              return NextResponse.json(
                { error: `Subject code ${parsed.data.code} already exists.` },
                { status: 409 }
              );
            }
            return NextResponse.json({ error: "Failed to create subject" }, { status: 500 });
          }
          inserted = row.subject;
        } else if (rpcErr && !isMissingRelationError(rpcErr)) {
          insErr = rpcErr;
          createdViaRpc = true;
        }
      } catch {
        createdViaRpc = false;
      }
    }

    if (!createdViaRpc) {
      const insertRes = await supabase
        .from("profile_subjects")
        .insert({
          profile_id: auth.profileId,
          code: parsed.data.code,
          short_name: parsed.data.short_name,
          full_name: parsed.data.full_name,
          trimester: parsed.data.trimester,
          sort_order: nextSortOrder,
          color_hex: parsed.data.color_hex,
          split_up: parsed.data.split_up,
          is_archived: false,
          created_at: now,
          updated_at: now,
        })
        .select("code, short_name, full_name, trimester, sort_order, color_hex, split_up, is_archived")
        .single();
      inserted = insertRes.data;
      insErr = insertRes.error;
    }

    if (insErr) {
      if (insErr.code === "23505") {
        return NextResponse.json({ error: "Subject code already exists" }, { status: 409 });
      }
      if (isMissingRelationError(insErr)) {
        logEvent("error", "subject_create_migration_missing", {
          requestId,
          route: "/api/subjects",
          code: insErr.code,
          error: insErr.message,
        });
        return NextResponse.json(
          { error: "Custom subjects require the latest database migration." },
          { status: 503 }
        );
      }
      logEvent("error", "subject_create_failed", {
        requestId,
        route: "/api/subjects",
        error: insErr.message,
      });
      return NextResponse.json({ error: "Failed to create subject" }, { status: 500 });
    }

    const reloaded = await loadProfileSubjectsOrDefaults(supabase, auth.profileId, {
      includeArchived: true,
    });
    if (reloaded.error) {
      logEvent("warn", "subject_create_reload_failed", {
        requestId,
        route: "/api/subjects",
        error: reloaded.error.message,
      });
    }

    return NextResponse.json(
      {
        ok: true,
        subject: mapProfileSubjectRow(inserted as ProfileSubjectDbRow),
        ...(reloaded.error ? {} : { subjects: reloaded.subjects }),
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logEvent("error", "subjects_post_error", { requestId, route: "/api/subjects", err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/subjects" });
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

    const rl = checkMemoryRateLimit(`subjects_write:${auth.deviceId}`, 60, 60);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many subject updates. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 16_384 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }

    const parsed = subjectsBulkSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid bulk subjects payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const bulk = parsed.data;

    if (bulk.action !== "reorder") {
      const { data: defaults, error: defErr } = await getCachedSubjects();
      if (defErr || !defaults || defaults.length === 0) {
        logEvent("error", "subjects_reset_defaults_failed", {
          requestId,
          route: "/api/subjects",
          error: defErr?.message ?? "Default subjects unavailable",
        });
        return NextResponse.json({ error: "Failed to load default subjects" }, { status: 500 });
      }

      const defaultCodes = defaults.map((d) => d.code);
      let resetHandledByRpc = false;

      if (typeof supabase?.rpc === "function") {
        try {
          const { data: resetRows, error: resetRpcErr } = await supabase.rpc(
            "reset_profile_subjects",
            {
              p_profile_id: auth.profileId,
              p_default_codes: defaultCodes,
              p_purge_marks: false,
            }
          );
          if (
            !resetRpcErr &&
            Array.isArray(resetRows) &&
            resetRows.length > 0 &&
            "reset_done" in resetRows[0] &&
            resetRows[0].reset_done
          ) {
            resetHandledByRpc = true;
          } else if (resetRpcErr && !isMissingRelationError(resetRpcErr)) {
            logEvent("error", "subjects_reset_rpc_failed", {
              requestId,
              route: "/api/subjects",
              error: resetRpcErr.message,
            });
            return NextResponse.json({ error: "Failed to reset subjects" }, { status: 500 });
          }
        } catch {
          resetHandledByRpc = false;
        }
      }

      if (!resetHandledByRpc) {
        const { error: delErr } = await supabase
          .from("profile_subjects")
          .delete()
          .eq("profile_id", auth.profileId);

        if (delErr) {
          if (isMissingRelationError(delErr)) {
            logEvent("error", "subjects_reset_migration_missing", {
              requestId,
              route: "/api/subjects",
              code: delErr.code,
              error: delErr.message,
            });
            return NextResponse.json(
              { error: "Custom subjects require the latest database migration." },
              { status: 503 }
            );
          }
          logEvent("error", "subjects_reset_failed", {
            requestId,
            route: "/api/subjects",
            error: delErr.message,
          });
          return NextResponse.json({ error: "Failed to reset subjects" }, { status: 500 });
        }

        const profTable = supabase.from("profiles") as unknown as {
          update?: (patch: Record<string, unknown>) => {
            eq: (col: string, val: string) => PromiseLike<{
              error: { code?: string; message: string } | null;
            }>;
          };
        };
        if (typeof profTable?.update === "function") {
          const { error: profResetErr } = await profTable
            .update({ has_custom_subjects: false, updated_at: new Date().toISOString() })
            .eq("id", auth.profileId);
          if (profResetErr && !isMissingRelationError(profResetErr)) {
            logEvent("error", "subjects_reset_profile_flag_failed", {
              requestId,
              route: "/api/subjects",
              error: profResetErr.message,
            });
            return NextResponse.json({ error: "Failed to reset subjects" }, { status: 500 });
          }
        }

        const defaultCodeSet = new Set(defaultCodes);
        const marksTable = supabase.from("marks") as unknown as {
          select?: (...args: unknown[]) => any;
          delete?: (...args: unknown[]) => any;
        };
        if (typeof marksTable?.select === "function" && typeof marksTable?.delete === "function") {
          const { data: markRows, error: marksListErr } = await marksTable
            .select("subject_code")
            .eq("profile_id", auth.profileId);
          if (marksListErr) {
            logEvent("error", "subjects_reset_marks_lookup_failed", {
              requestId,
              route: "/api/subjects",
              error: marksListErr.message,
            });
            return NextResponse.json({ error: "Failed to clean up custom subject marks" }, { status: 500 });
          }
          const customCodes = Array.isArray(markRows)
            ? markRows
                .map((r: { subject_code?: string }) => r.subject_code)
                .filter((c): c is string => typeof c === "string" && !defaultCodeSet.has(c))
            : [];
          if (customCodes.length > 0) {
            const delMarksQuery = marksTable.delete().eq("profile_id", auth.profileId);
            if (typeof delMarksQuery?.in === "function") {
              const { error: marksDelErr } = await delMarksQuery.in("subject_code", customCodes);
              if (marksDelErr) {
                logEvent("error", "subjects_reset_marks_delete_failed", {
                  requestId,
                  route: "/api/subjects",
                  error: marksDelErr.message,
                });
                return NextResponse.json({ error: "Failed to clean up custom subject marks" }, { status: 500 });
              }
            }
          }
        }
      }

      let ipHash: string | null = null;
      try {
        ipHash = getClientIpHash(req);
      } catch {
        ipHash = null;
      }
      await logSecurityEventBackground({
        eventType: "subjects_reset",
        profileId: auth.profileId,
        deviceId: auth.deviceId,
        ipHash,
        metadata: { action: bulk.action },
      });

      return NextResponse.json(
        {
          ok: true,
          subjects: defaults.map(mapDefaultSubject),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    const ensured = await ensureProfileSubjectsInitialized(supabase, auth.profileId, requestId);
    if (!ensured.ok) {
      return NextResponse.json({ error: ensured.error }, { status: ensured.status });
    }

    const existingCodes = new Set(ensured.rows.map((r) => r.code));
    const items =
      "items" in bulk
        ? bulk.items
        : bulk.codes.map((code, idx) => ({
            code,
            trimester: bulk.trimester,
            sort_order: idx + 1,
          }));

    const seenOrderCodes = new Set<string>();
    for (const item of items) {
      if (seenOrderCodes.has(item.code)) {
        return NextResponse.json(
          { error: `Duplicate subject code in reorder payload: ${item.code}` },
          { status: 400 }
        );
      }
      seenOrderCodes.add(item.code);
      if (!existingCodes.has(item.code)) {
        return NextResponse.json(
          { error: `Unknown subject code: ${item.code}` },
          { status: 400 }
        );
      }
    }

    const rowByCode = new Map(ensured.rows.map((r) => [r.code, r]));
    const normalizedItems = items.map((item) => ({
      code: item.code,
      trimester: item.trimester ?? rowByCode.get(item.code)?.trimester ?? 1,
      sort_order: item.sort_order,
    }));

    if (typeof supabase?.rpc === "function") {
      try {
        const { data: rpcRows, error: rpcErr } = await supabase.rpc("reorder_profile_subjects", {
          p_profile_id: auth.profileId,
          p_items: normalizedItems,
        });
        if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0 && "code" in rpcRows[0]) {
          return NextResponse.json(
            {
              ok: true,
              subjects: (rpcRows as ProfileSubjectDbRow[]).map(mapProfileSubjectRow),
            },
            { headers: NO_STORE_HEADERS }
          );
        }
        if (rpcErr && !isMissingRelationError(rpcErr)) {
          logEvent("error", "subjects_reorder_rpc_failed", {
            requestId,
            route: "/api/subjects",
            error: rpcErr.message,
          });
          return NextResponse.json({ error: "Failed to reorder subjects" }, { status: 500 });
        }
      } catch {
        /* fall back cleanly in mocks or pre-migration deploys */
      }
    }

    const now = new Date().toISOString();
    const results = await Promise.all(
      items.map((item) =>
        supabase
          .from("profile_subjects")
          .update({
            sort_order: item.sort_order,
            ...(item.trimester !== undefined ? { trimester: item.trimester } : {}),
            updated_at: now,
          })
          .eq("profile_id", auth.profileId)
          .eq("code", item.code)
      )
    );

    const failed = results.find((r) => r.error);
    if (failed?.error) {
      if (isMissingRelationError(failed.error)) {
        logEvent("error", "subjects_reorder_migration_missing", {
          requestId,
          route: "/api/subjects",
          code: failed.error.code,
          error: failed.error.message,
        });
        return NextResponse.json(
          { error: "Custom subjects require the latest database migration." },
          { status: 503 }
        );
      }
      logEvent("error", "subjects_reorder_failed", {
        requestId,
        route: "/api/subjects",
        error: failed.error.message,
      });
      return NextResponse.json({ error: "Failed to reorder subjects" }, { status: 500 });
    }

    const reloaded = await loadProfileSubjectsOrDefaults(supabase, auth.profileId, {
      includeArchived: true,
    });
    if (reloaded.error) {
      logEvent("warn", "subjects_reorder_reload_failed", {
        requestId,
        route: "/api/subjects",
        error: reloaded.error.message,
      });
    }

    return NextResponse.json(
      {
        ok: true,
        ...(reloaded.error ? {} : { subjects: reloaded.subjects }),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logEvent("error", "subjects_put_error", { requestId, route: "/api/subjects", err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
