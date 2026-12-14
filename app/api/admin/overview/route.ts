import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import {
  MARKS_SELECT_LEGACY,
  MARKS_SELECT_WITH_CUSTOM,
  ProfileSubjectDbRow,
  isMissingRelationError,
  mapProfileSubjectRow,
} from "@/lib/server/marksHelpers";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getCachedSubjects } from "@/lib/server/subjectsCache";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { Subject, SupportQueryRecord } from "@/types";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const PAGE_SIZE = 1000;
const SUPPORT_QUERY_COLUMNS =
  "id, profile_id, device_id, sender_name, sender_email, reg_no, category, subject, message, status, admin_notes, resolved_at, created_at, updated_at";

async function fetchAllPaginated<T>(
  fetchPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 0; page < 25; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) {
      throw error;
    }
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return rows;
}

async function loadAllMarksSafe(supabase: ReturnType<typeof getSupabaseAdmin>) {
  try {
    return await fetchAllPaginated<any>((from, to) =>
      supabase
        .from("marks")
        .select(`profile_id, subject_code, ${MARKS_SELECT_WITH_CUSTOM}, updated_at`)
        .order("profile_id")
        .order("subject_code")
        .range(from, to)
    );
  } catch (err) {
    if (!isMissingRelationError(err)) {
      throw err;
    }
    return fetchAllPaginated<any>((from, to) =>
      supabase
        .from("marks")
        .select(`profile_id, subject_code, ${MARKS_SELECT_LEGACY}, updated_at`)
        .order("profile_id")
        .order("subject_code")
        .range(from, to)
    );
  }
}

async function loadSupportQueriesSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>
): Promise<SupportQueryRecord[]> {
  const table = supabase.from("support_queries") as unknown as {
    select?: (...args: unknown[]) => any;
  };
  if (typeof table?.select !== "function") {
    return [];
  }

  const { data, error } = await table
    .select(SUPPORT_QUERY_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) {
    if (isMissingRelationError(error)) {
      return [];
    }
    throw error;
  }
  return (data ?? []) as SupportQueryRecord[];
}

async function loadProfileSubjectsSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>
): Promise<Record<string, Subject[]>> {
  const table = supabase.from("profile_subjects") as unknown as {
    select?: (...args: unknown[]) => any;
  };
  const selectProfileSubjects = table?.select;
  if (typeof selectProfileSubjects !== "function") {
    return {};
  }

  try {
    const rows = await fetchAllPaginated<ProfileSubjectDbRow & { profile_id: string }>(
      (from, to) =>
        selectProfileSubjects
          .call(
            table,
            "profile_id, code, short_name, full_name, trimester, sort_order, color_hex, split_up, is_archived"
          )
          .order("profile_id")
          .order("trimester")
          .order("sort_order")
          .range(from, to)
    );

    const byProfile: Record<string, Subject[]> = {};
    for (const row of rows) {
      if (!byProfile[row.profile_id]) {
        byProfile[row.profile_id] = [];
      }
      if (!row.is_archived) {
        byProfile[row.profile_id].push(mapProfileSubjectRow(row));
      }
    }
    return byProfile;
  } catch (err) {
    if (isMissingRelationError(err)) {
      return {};
    }
    throw err;
  }
}

export async function GET(req: Request) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);
  try {
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    const burstRl = checkMemoryRateLimit(`admin_overview:${admin.username}`, 60, 60);
    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many admin overview requests. Please wait briefly." },
        {
          status: 429,
          headers: {
            "Retry-After": String(burstRl.retryAfterSeconds),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    const supabase = getSupabaseAdmin();

    const [
      { data: subjects, error: subjErr },
      profiles,
      marks,
      extraMarks,
      devices,
      { data: events, error: eventsErr },
      supportQueries,
      profileSubjects,
    ] = await Promise.all([
      getCachedSubjects(),
      fetchAllPaginated<any>((from, to) =>
        supabase
          .from("profiles")
          .select("id, created_date, created_time, name, reg_no, recovery_pin_hash, recovery_key_hash, updated_at")
          .order("updated_at", { ascending: false })
          .range(from, to)
      ),
      loadAllMarksSafe(supabase),
      fetchAllPaginated<any>((from, to) =>
        supabase
          .from("extra_marks")
          .select("profile_id, type, marks, updated_at")
          .order("profile_id")
          .order("type")
          .range(from, to)
      ),
      fetchAllPaginated<any>((from, to) =>
        supabase
          .from("devices")
          .select("device_id, profile_id, first_seen_at, last_seen_at, claimed_at, revoked_at, secret_hash")
          .order("last_seen_at", { ascending: false })
          .range(from, to)
      ),
      supabase
        .from("security_events")
        .select("id, event_type, profile_id, device_id, ip_hash, metadata, created_at")
        .order("created_at", { ascending: false })
        .limit(100),
      loadSupportQueriesSafe(supabase),
      loadProfileSubjectsSafe(supabase),
    ]);

    if (subjErr || eventsErr) {
      logEvent("error", "admin_overview_load_failed", {
        requestId,
        route: "/api/admin/overview",
        error: subjErr?.message ?? eventsErr?.message,
      });
      return NextResponse.json({ error: "Failed to load admin data" }, { status: 500 });
    }

    const sanitizedProfiles = profiles.map((p) => ({
      id: p.id,
      created_date: p.created_date,
      created_time: p.created_time,
      name: p.name,
      reg_no: p.reg_no,
      updated_at: p.updated_at,
      hasRecoveryPin: Boolean(p.recovery_pin_hash),
      hasRecoveryKey: Boolean(p.recovery_key_hash),
    }));

    const sanitizedDevices = devices.map((d) => ({
      device_id: d.device_id,
      profile_id: d.profile_id,
      first_seen_at: d.first_seen_at,
      last_seen_at: d.last_seen_at,
      claimed_at: d.claimed_at,
      revoked_at: d.revoked_at,
      isClaimed: Boolean(d.secret_hash),
    }));

    const sanitizedEvents = (events ?? []).map((ev) => ({
      id: ev.id,
      event_type: ev.event_type,
      profile_id: ev.profile_id,
      device_id: ev.device_id,
      ip_tag: typeof ev.ip_hash === "string" ? ev.ip_hash.slice(0, 12) : null,
      metadata: ev.metadata,
      created_at: ev.created_at,
    }));

    const openSupportCount = supportQueries.filter((q) => q.status !== "resolved").length;

    return NextResponse.json(
      {
        admin: { username: admin.username, exp: admin.exp },
        subjects: subjects ?? [],
        profiles: sanitizedProfiles,
        marks,
        extraMarks,
        devices: sanitizedDevices,
        securityEvents: sanitizedEvents,
        supportQueries,
        openSupportCount,
        profileSubjects,
      },
      {
        headers: {
          "Cache-Control": "private, no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch (err) {
    logEvent("error", "admin_overview_error", {
      requestId,
      route: "/api/admin/overview",
      durationMs: Date.now() - startedAt,
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
