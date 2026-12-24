import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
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
  ) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>,
  onTruncated?: () => void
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
    if (page === 24 && data.length >= PAGE_SIZE) {
      onTruncated?.();
    }
  }
  return rows;
}

async function loadAllMarksSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  onTruncated?: () => void
) {
  try {
    return await fetchAllPaginated<any>(
      (from, to) =>
        supabase
          .from("marks")
          .select(`profile_id, subject_code, ${MARKS_SELECT_WITH_CUSTOM}, updated_at`)
          .order("profile_id")
          .order("subject_code")
          .range(from, to),
      onTruncated
    );
  } catch (err) {
    if (!isMissingRelationError(err)) {
      throw err;
    }
    return fetchAllPaginated<any>(
      (from, to) =>
        supabase
          .from("marks")
          .select(`profile_id, subject_code, ${MARKS_SELECT_LEGACY}, updated_at`)
          .order("profile_id")
          .order("subject_code")
          .range(from, to),
      onTruncated
    );
  }
}

interface SupportOverviewResult {
  supportQueries: SupportQueryRecord[];
  openSupportCount: number;
  supportStats: {
    open: number;
    in_progress: number;
    resolved: number;
    total: number;
    truncated: boolean;
  };
}

async function resolveExactCount(
  maybeQuery: unknown,
  fallback: number
): Promise<number> {
  if (!maybeQuery || typeof (maybeQuery as PromiseLike<unknown>).then !== "function") {
    return fallback;
  }
  try {
    const res = (await (maybeQuery as PromiseLike<{
      count?: number | null;
      error?: { code?: string; message: string } | null;
    }>)) ?? {};
    if (res.error) {
      if (isMissingRelationError(res.error)) return 0;
      return fallback;
    }
    return typeof res.count === "number" ? res.count : fallback;
  } catch {
    return fallback;
  }
}

async function loadOverviewStatsRpc(
  supabase: ReturnType<typeof getSupabaseAdmin>
): Promise<{
  supportOpen: number;
  supportInProgress: number;
  supportResolved: number;
  supportTotal: number;
  securityEventsTotal: number;
} | null> {
  if (typeof supabase?.rpc !== "function") return null;
  try {
    const { data, error } = await supabase.rpc("get_admin_overview_stats");
    if (error || !Array.isArray(data) || data.length === 0) return null;
    const row = data[0] as Record<string, unknown>;
    if (!("support_total" in row) || !("security_events_total" in row)) return null;
    return {
      supportOpen: Number(row.support_open ?? 0),
      supportInProgress: Number(row.support_in_progress ?? 0),
      supportResolved: Number(row.support_resolved ?? 0),
      supportTotal: Number(row.support_total ?? 0),
      securityEventsTotal: Number(row.security_events_total ?? 0),
    };
  } catch {
    return null;
  }
}

async function loadSupportQueriesListSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>
): Promise<{ supportQueries: SupportQueryRecord[]; missing: boolean }> {
  const table = supabase.from("support_queries") as unknown as {
    select?: (...args: unknown[]) => any;
  };
  if (typeof table?.select !== "function") {
    return { supportQueries: [], missing: true };
  }

  const { data, error } = await table
    .select(SUPPORT_QUERY_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) {
    if (isMissingRelationError(error)) {
      return { supportQueries: [], missing: true };
    }
    throw error;
  }

  return { supportQueries: (data ?? []) as SupportQueryRecord[], missing: false };
}

async function loadSupportExactCountsSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  supportQueries: SupportQueryRecord[]
): Promise<SupportOverviewResult> {
  const table = supabase.from("support_queries") as unknown as {
    select?: (...args: unknown[]) => any;
  };
  const listOpen = supportQueries.filter((q) => q.status === "open").length;
  const listInProgress = supportQueries.filter((q) => q.status === "in_progress").length;
  const listResolved = supportQueries.filter((q) => q.status === "resolved").length;
  const listOpenTotal = listOpen + listInProgress;

  if (typeof table?.select !== "function") {
    return {
      supportQueries,
      openSupportCount: listOpenTotal,
      supportStats: {
        open: listOpen,
        in_progress: listInProgress,
        resolved: listResolved,
        total: supportQueries.length,
        truncated: false,
      },
    };
  }

  const headTotalQuery = table.select("id", { count: "exact", head: true });
  const headOpenInProgressQuery = table.select("id", { count: "exact", head: true });
  const headOpenQuery = table.select("id", { count: "exact", head: true });
  const headInProgressQuery = table.select("id", { count: "exact", head: true });
  const headResolvedQuery = table.select("id", { count: "exact", head: true });

  const [total, openSupportCount, open, in_progress, resolved] = await Promise.all([
    resolveExactCount(headTotalQuery, supportQueries.length),
    resolveExactCount(
      typeof headOpenInProgressQuery?.in === "function"
        ? headOpenInProgressQuery.in("status", ["open", "in_progress"])
        : null,
      listOpenTotal
    ),
    resolveExactCount(
      typeof headOpenQuery?.eq === "function" ? headOpenQuery.eq("status", "open") : null,
      listOpen
    ),
    resolveExactCount(
      typeof headInProgressQuery?.eq === "function"
        ? headInProgressQuery.eq("status", "in_progress")
        : null,
      listInProgress
    ),
    resolveExactCount(
      typeof headResolvedQuery?.eq === "function"
        ? headResolvedQuery.eq("status", "resolved")
        : null,
      listResolved
    ),
  ]);

  return {
    supportQueries,
    openSupportCount,
    supportStats: {
      open,
      in_progress,
      resolved,
      total,
      truncated: total > supportQueries.length,
    },
  };
}

async function loadSecurityEventsTotalSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  fallbackCount: number
): Promise<number> {
  const table = supabase.from("security_events") as unknown as {
    select?: (...args: unknown[]) => any;
  };
  if (typeof table?.select !== "function") {
    return fallbackCount;
  }
  return resolveExactCount(table.select("id", { count: "exact", head: true }), fallbackCount);
}

async function loadGoogleLinksSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>
): Promise<Map<string, { email: string | null; lastLoginAt: string | null }>> {
  const map = new Map<string, { email: string | null; lastLoginAt: string | null }>();
  const table = supabase.from("auth_identities") as unknown as {
    select?: (...args: unknown[]) => any;
  };
  if (typeof table?.select !== "function") {
    return map;
  }
  try {
    const rows = await fetchAllPaginated<{
      profile_id: string;
      provider: string;
      email: string | null;
      last_login_at?: string | null;
    }>((from, to) =>
      table
        .select!("profile_id, provider, email, last_login_at")
        .eq("provider", "google")
        .order("profile_id")
        .range(from, to)
    );
    for (const row of rows) {
      if (row.profile_id) {
        map.set(row.profile_id, {
          email: row.email ?? null,
          lastLoginAt: row.last_login_at ?? null,
        });
      }
    }
  } catch (err) {
    if (!isMissingRelationError(err)) {
      logEvent("warn", "admin_google_links_load_failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return map;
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
      byProfile[row.profile_id].push(mapProfileSubjectRow(row));
    }
    return byProfile;
  } catch (err) {
    if (isMissingRelationError(err)) {
      return {};
    }
    throw err;
  }
}

async function loadAllProfilesSafe(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  onTruncated?: () => void
) {
  try {
    return await fetchAllPaginated<any>(
      (from, to) =>
        supabase
          .from("profiles")
          .select(
            "id, created_date, created_time, name, reg_no, recovery_pin_hash, recovery_key_hash, recovery_pin_locked_at, recovery_pin_failed_attempts, updated_at"
          )
          .order("updated_at", { ascending: false })
          .range(from, to),
      onTruncated
    );
  } catch (err) {
    if (!isMissingRelationError(err)) {
      throw err;
    }
    return fetchAllPaginated<any>(
      (from, to) =>
        supabase
          .from("profiles")
          .select("id, created_date, created_time, name, reg_no, recovery_pin_hash, recovery_key_hash, updated_at")
          .order("updated_at", { ascending: false })
          .range(from, to),
      onTruncated
    );
  }
}

export async function GET(req: Request) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);
  try {
    const admin = await requireAdminAsync(req);
    if (!admin) {
      logEvent("warn", "admin_unauthorized_access", {
        requestId,
        route: "/api/admin/overview",
      });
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
    const truncatedCollections: string[] = [];

    const [
      { data: subjects, error: subjErr },
      profiles,
      marks,
      extraMarks,
      devices,
      { data: events, error: eventsErr },
      supportListRes,
      profileSubjects,
      rpcStats,
      googleLinks,
    ] = await Promise.all([
      getCachedSubjects(),
      loadAllProfilesSafe(supabase, () => truncatedCollections.push("profiles")),
      loadAllMarksSafe(supabase, () => truncatedCollections.push("marks")),
      fetchAllPaginated<any>(
        (from, to) =>
          supabase
            .from("extra_marks")
            .select("profile_id, type, marks, updated_at")
            .order("profile_id")
            .order("type")
            .range(from, to),
        () => truncatedCollections.push("extra_marks")
      ),
      fetchAllPaginated<any>(
        (from, to) =>
          supabase
            .from("devices")
            .select("device_id, profile_id, first_seen_at, last_seen_at, claimed_at, revoked_at, secret_hash")
            .order("last_seen_at", { ascending: false })
            .range(from, to),
        () => truncatedCollections.push("devices")
      ),
      supabase
        .from("security_events")
        .select("id, event_type, profile_id, device_id, ip_hash, metadata, created_at")
        .order("created_at", { ascending: false })
        .limit(100),
      loadSupportQueriesListSafe(supabase),
      loadProfileSubjectsSafe(supabase),
      loadOverviewStatsRpc(supabase),
      loadGoogleLinksSafe(supabase),
    ]);

    if (subjErr || eventsErr) {
      logEvent("error", "admin_overview_load_failed", {
        requestId,
        route: "/api/admin/overview",
        error: subjErr?.message ?? eventsErr?.message,
      });
      return NextResponse.json({ error: "Failed to load admin data" }, { status: 500 });
    }

    const sanitizedProfiles = profiles.map((p) => {
      const gLink = googleLinks.get(p.id);
      return {
        id: p.id,
        created_date: p.created_date,
        created_time: p.created_time,
        name: p.name,
        reg_no: p.reg_no,
        updated_at: p.updated_at,
        hasRecoveryPin: Boolean(p.recovery_pin_hash),
        hasRecoveryKey: Boolean(p.recovery_key_hash),
        hasPinLocked: Boolean(
          p.recovery_pin_locked_at ||
            (typeof p.recovery_pin_failed_attempts === "number" &&
              p.recovery_pin_failed_attempts >= 25)
        ),
        hasGoogleLink: Boolean(gLink),
        googleEmail: gLink?.email ?? null,
        googleLastLoginAt: gLink?.lastLoginAt ?? null,
      };
    });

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

    let supportOverview: SupportOverviewResult;
    let securityEventsTotal: number;
    if (rpcStats) {
      supportOverview = {
        supportQueries: supportListRes.supportQueries,
        openSupportCount: rpcStats.supportOpen + rpcStats.supportInProgress,
        supportStats: {
          open: rpcStats.supportOpen,
          in_progress: rpcStats.supportInProgress,
          resolved: rpcStats.supportResolved,
          total: rpcStats.supportTotal,
          truncated: rpcStats.supportTotal > supportListRes.supportQueries.length,
        },
      };
      securityEventsTotal = rpcStats.securityEventsTotal;
    } else {
      const [fallbackSupport, fallbackEventsTotal] = await Promise.all([
        supportListRes.missing
          ? Promise.resolve<SupportOverviewResult>({
              supportQueries: [],
              openSupportCount: 0,
              supportStats: { open: 0, in_progress: 0, resolved: 0, total: 0, truncated: false },
            })
          : loadSupportExactCountsSafe(supabase, supportListRes.supportQueries),
        loadSecurityEventsTotalSafe(supabase, sanitizedEvents.length),
      ]);
      supportOverview = fallbackSupport;
      securityEventsTotal = fallbackEventsTotal;
    }

    logEvent("info", "admin_overview_viewed", {
      requestId,
      route: "/api/admin/overview",
      username: admin.username,
      profilesCount: sanitizedProfiles.length,
      truncated: truncatedCollections.length > 0,
      durationMs: Date.now() - startedAt,
    });
    if (checkMemoryRateLimit(`admin_overview_audit:${admin.username}`, 1, 900).allowed) {
      let ipHash: string | null = null;
      try {
        ipHash = getClientIpHash(req);
      } catch {
        ipHash = null;
      }
      await logSecurityEventBackground({
        eventType: "admin_overview_viewed",
        ipHash,
        metadata: { username: admin.username, profilesCount: sanitizedProfiles.length },
      });
    }

    return NextResponse.json(
      {
        admin: { username: admin.username, exp: admin.exp },
        subjects: subjects ?? [],
        profiles: sanitizedProfiles,
        marks,
        extraMarks,
        devices: sanitizedDevices,
        securityEvents: sanitizedEvents,
        securityEventsTotal,
        supportQueries: supportOverview.supportQueries,
        openSupportCount: supportOverview.openSupportCount,
        supportStats: supportOverview.supportStats,
        pinLockedCount: sanitizedProfiles.filter((p) => p.hasPinLocked).length,
        profileSubjects,
        truncated: truncatedCollections.length > 0,
        truncatedCollections,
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
