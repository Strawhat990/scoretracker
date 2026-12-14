import { NextResponse } from "next/server";
import {
  attachSessionCookie,
  authenticateDevice,
  shouldRefreshLastSeen,
} from "@/lib/server/auth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import {
  MARKS_SELECT_LEGACY,
  MARKS_SELECT_WITH_CUSTOM,
  isMissingRelationError,
  loadProfileSubjectsOrDefaults,
} from "@/lib/server/marksHelpers";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

async function loadDashboardMarks(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  profileId: string
) {
  const withCustom = await supabase
    .from("marks")
    .select(`subject_code, ${MARKS_SELECT_WITH_CUSTOM}, updated_at`)
    .eq("profile_id", profileId);

  if (!withCustom.error || !isMissingRelationError(withCustom.error)) {
    return withCustom;
  }

  return supabase
    .from("marks")
    .select(`subject_code, ${MARKS_SELECT_LEGACY}, updated_at`)
    .eq("profile_id", profileId);
}

export async function GET(req: Request) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);
  try {
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const burstRl = checkMemoryRateLimit(`dashboard_read:${auth.deviceId}`, 120, 60);
    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many refresh requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(burstRl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();
    const refreshLastSeen = shouldRefreshLastSeen(auth.lastSeenAt);

    const [
      subjectsResult,
      { data: marks, error: marksErr },
      { data: profile, error: profErr },
      { data: extraMarks, error: extraErr },
    ] = await Promise.all([
      loadProfileSubjectsOrDefaults(supabase, auth.profileId, { includeArchived: false }),
      loadDashboardMarks(supabase, auth.profileId),
      supabase
        .from("profiles")
        .select("name, reg_no, recovery_pin_hash, recovery_key_hash")
        .eq("id", auth.profileId)
        .single(),
      supabase
        .from("extra_marks")
        .select("type, marks, updated_at")
        .eq("profile_id", auth.profileId),
      ...(refreshLastSeen
        ? [
            supabase
              .from("devices")
              .update({ last_seen_at: new Date().toISOString() })
              .eq("device_id", auth.deviceId),
          ]
        : []),
    ]);

    if (subjectsResult.error || marksErr || profErr || extraErr) {
      logEvent("error", "dashboard_load_failed", {
        requestId,
        route: "/api/dashboard",
        durationMs: Date.now() - startedAt,
        subjErr: subjectsResult.error?.message,
        marksErr: marksErr?.message,
        profErr: profErr?.message,
        extraErr: extraErr?.message,
      });
      return NextResponse.json({ error: "Failed to load grade data" }, { status: 500 });
    }

    const res = NextResponse.json(
      {
        deviceId: auth.deviceId,
        profileId: auth.profileId,
        subjects: subjectsResult.subjects,
        marks: marks ?? [],
        extraMarks: extraMarks ?? [],
        profile: {
          name: profile?.name ?? null,
          reg_no: profile?.reg_no ?? null,
          hasRecoveryPin: Boolean(profile?.recovery_pin_hash),
          hasRecoveryKey: Boolean(profile?.recovery_key_hash),
        },
      },
      {
        headers: {
          "Cache-Control": "private, no-store, no-cache, must-revalidate",
        },
      }
    );

    if (auth.via === "header" || auth.needsCookieRefresh) {
      attachSessionCookie(res, auth.deviceId, auth.secretHash);
    }

    return res;
  } catch (err) {
    logEvent("error", "dashboard_error", {
      requestId,
      route: "/api/dashboard",
      durationMs: Date.now() - startedAt,
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
