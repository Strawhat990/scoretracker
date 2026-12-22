import { NextResponse } from "next/server";
import { authenticateDevice, isExpectedProfileMismatch } from "@/lib/server/auth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { isMissingRelationError } from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import {
  EXTRA_MAX,
  extractBaseUpdatedAt,
  extraMarkPatchSchema,
  isExtraKey,
  readJsonBody,
} from "@/lib/server/validation";

export async function PUT(
  req: Request,
  context: { params: Promise<{ type: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/extra-marks/[type]" });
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

    const type = params.type?.trim();
    if (!type || !isExtraKey(type)) {
      return NextResponse.json({ error: "Invalid extra mark type" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;
    const extracted = extractBaseUpdatedAt(rawBody);
    if (extracted.invalid) {
      return NextResponse.json({ error: "Invalid baseUpdatedAt timestamp" }, { status: 400 });
    }
    const { baseUpdatedAt, cleanedBody } = extracted;

    const parsed = extraMarkPatchSchema.safeParse(cleanedBody);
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

    const burstRl = checkMemoryRateLimit(`extra_write:${auth.deviceId}`, 60, 60);
    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many save requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(burstRl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();
    const now = new Date().toISOString();

    if (typeof supabase?.rpc === "function") {
      try {
        const rpcArgs: Record<string, unknown> = {
          p_profile_id: auth.profileId,
          p_type: type,
          p_marks: parsed.data.marks,
          p_now: now,
          ...(baseUpdatedAt ? { p_expected_updated_at: baseUpdatedAt } : {}),
        };
        const { data: rpcRows, error: rpcErr } = await supabase.rpc(
          "save_device_extra_mark",
          rpcArgs
        );
        if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0 && "conflict" in rpcRows[0]) {
          const row = rpcRows[0] as {
            conflict?: boolean;
            marks?: number | null;
            updated_at?: string | null;
          };
          if (row.conflict) {
            return NextResponse.json(
              {
                error: "These marks were updated on another device. Refreshed latest version.",
                conflict: true,
                marks: row.marks ?? null,
                updatedAt: row.updated_at ?? now,
              },
              { status: 409 }
            );
          }
          return NextResponse.json({
            ok: true,
            updatedAt: typeof row.updated_at === "string" ? row.updated_at : now,
            marks: row.marks ?? parsed.data.marks,
          });
        }
        if (rpcErr && !isMissingRelationError(rpcErr)) {
          logEvent("error", "extra_marks_rpc_failed", {
            requestId,
            route: "/api/extra-marks/[type]",
            code: (rpcErr as { code?: string }).code,
            error: rpcErr.message,
          });
          if ((rpcErr as { code?: string }).code === "23503") {
            return NextResponse.json(
              { error: "Account merge in progress — retrying save." },
              { status: 503 }
            );
          }
          return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
        }
      } catch {
        /* fall back cleanly in isolated unit tests or pre-migration deploys */
      }
    }

    if (baseUpdatedAt) {
      const { data: existingExtra, error: readErr } = await supabase
        .from("extra_marks")
        .select("marks, updated_at")
        .eq("profile_id", auth.profileId)
        .eq("type", type)
        .maybeSingle();
      if (readErr) {
        logEvent("error", "extra_marks_read_failed", {
          requestId,
          route: "/api/extra-marks/[type]",
          error: readErr.message,
        });
        return NextResponse.json({ error: "Failed to check latest marks" }, { status: 500 });
      }
      if (existingExtra?.updated_at) {
        const existingMs = Date.parse(existingExtra.updated_at);
        const expectedMs = Date.parse(baseUpdatedAt);
        if (Number.isFinite(existingMs) && Number.isFinite(expectedMs) && existingMs > expectedMs) {
          return NextResponse.json(
            {
              error: "These marks were updated on another device. Refreshed latest version.",
              conflict: true,
              marks: existingExtra.marks ?? null,
              updatedAt: existingExtra.updated_at,
            },
            { status: 409 }
          );
        }
      }
    }

    const upsertQuery = supabase.from("extra_marks").upsert(
      {
        profile_id: auth.profileId,
        type,
        marks: parsed.data.marks,
        updated_at: now,
      },
      { onConflict: "profile_id,type" }
    );
    const { data: savedRow, error } =
      typeof (upsertQuery as { select?: unknown })?.select === "function"
        ? await upsertQuery.select("marks, updated_at").single()
        : { data: null, error: (await upsertQuery).error };

    if (error) {
      logEvent("error", "extra_marks_upsert_failed", {
        requestId,
        route: "/api/extra-marks/[type]",
        code: (error as { code?: string }).code,
        error: error.message,
      });
      if ((error as { code?: string }).code === "23503") {
        return NextResponse.json(
          { error: "Account merge in progress — retrying save." },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
    }

    const persistedUpdatedAt =
      savedRow && typeof (savedRow as { updated_at?: unknown }).updated_at === "string"
        ? ((savedRow as { updated_at: string }).updated_at)
        : now;
    return NextResponse.json({ ok: true, updatedAt: persistedUpdatedAt });
  } catch (err) {
    logEvent("error", "extra_marks_put_error", {
      requestId,
      route: "/api/extra-marks/[type]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
