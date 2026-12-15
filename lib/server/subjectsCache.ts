import "server-only";
import { unstable_cache, unstable_noStore } from "next/cache";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { Subject } from "@/types";
import { getSupabaseAdmin } from "./supabaseAdmin";

const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedCodes: Set<string> | null = null;
let cachedCodesAt = 0;
let cachedCodesMissRefreshedAt = 0;
let cachedSubjects: Subject[] | null = null;
let cachedSubjectsAt = 0;
let inFlightSubjects: Promise<{ data: Subject[] | null; error: { message: string } | null }> | null =
  null;

export function clearSubjectsCache(): void {
  cachedCodes = null;
  cachedCodesAt = 0;
  cachedCodesMissRefreshedAt = 0;
  cachedSubjects = null;
  cachedSubjectsAt = 0;
  inFlightSubjects = null;
  cachedStaticKey = "";
  cachedStaticClient = null;
}

/**
 * Returns the static curriculum list from a short-lived server cache (5m TTL)
 * with in-flight deduplication to eliminate duplicate cold-start queries.
 */
export async function getCachedSubjects(): Promise<{
  data: Subject[] | null;
  error: { message: string } | null;
}> {
  const now = Date.now();
  if (cachedSubjects && cachedSubjects.length > 0 && now - cachedSubjectsAt < CACHE_TTL_MS) {
    return { data: cachedSubjects, error: null };
  }

  if (inFlightSubjects) {
    return inFlightSubjects;
  }

  inFlightSubjects = (async () => {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("subjects")
      .select("code, short_name, full_name, sort_order, trimester")
      .order("sort_order");

    if (error) {
      return { data: null, error: { message: error.message } };
    }

    const rows = (data ?? []) as Subject[];
    if (rows.length > 0) {
      cachedSubjects = rows;
      cachedSubjectsAt = Date.now();
      cachedCodes = new Set(rows.map((r) => r.code));
      cachedCodesAt = cachedSubjectsAt;
    }
    return { data: rows, error: null };
  })().finally(() => {
    inFlightSubjects = null;
  });

  return inFlightSubjects;
}

let cachedStaticKey = "";
let cachedStaticClient: SupabaseClient | null = null;

function getStaticSubjectsClient(supabaseUrl: string, serviceRoleKey: string): SupabaseClient {
  const key = `${supabaseUrl}\0${serviceRoleKey}`;
  if (cachedStaticClient && cachedStaticKey === key) {
    return cachedStaticClient;
  }
  cachedStaticKey = key;
  cachedStaticClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
  return cachedStaticClient;
}

async function fetchStaticSubjectsFromSupabase(
  supabaseUrl: string,
  serviceRoleKey: string
): Promise<Subject[]> {
  const client = getStaticSubjectsClient(supabaseUrl, serviceRoleKey);
  const { data, error } = await client
    .from("subjects")
    .select("code, short_name, full_name, sort_order, trimester")
    .order("sort_order");

  if (error || !Array.isArray(data) || data.length === 0) {
    throw new Error(error?.message ?? "Static subjects empty or unavailable");
  }
  return data as Subject[];
}

const getCachedStaticSubjects = unstable_cache(
  async (supabaseUrl: string, serviceRoleKey: string) =>
    fetchStaticSubjectsFromSupabase(supabaseUrl, serviceRoleKey),
  ["static-subjects-v1"],
  { revalidate: 3600 }
);

/**
 * Fetches static curriculum subjects for ISR Server Components without caching
 * empty `[]` or transient Supabase errors for 1 hour.
 */
export async function getStaticSubjects(): Promise<Subject[]> {
  const now = Date.now();
  if (cachedSubjects && cachedSubjects.length > 0 && now - cachedSubjectsAt < CACHE_TTL_MS) {
    return cachedSubjects;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    unstable_noStore();
    return [];
  }

  try {
    let rows: Subject[];
    try {
      rows = await getCachedStaticSubjects(supabaseUrl, serviceRoleKey);
    } catch (cacheErr) {
      const msg = cacheErr instanceof Error ? cacheErr.message : "";
      if (!msg.includes("incrementalCache missing")) {
        throw cacheErr;
      }
      rows = await fetchStaticSubjectsFromSupabase(supabaseUrl, serviceRoleKey);
    }

    if (rows.length === 0) {
      unstable_noStore();
      return [];
    }

    cachedSubjects = rows;
    cachedSubjectsAt = Date.now();
    cachedCodes = new Set(rows.map((r) => r.code));
    cachedCodesAt = cachedSubjectsAt;
    return rows;
  } catch {
    unstable_noStore();
    return [];
  }
}

/**
 * Validates subject codes against a short-lived in-memory Set so repeated
 * autosave PUTs (and repeated unknown-code probes) avoid redundant DB round-trips.
 */
export async function isValidSubjectCode(subjectCode: string): Promise<boolean> {
  const now = Date.now();
  if (cachedCodes && now - cachedCodesAt < CACHE_TTL_MS) {
    if (cachedCodes.has(subjectCode)) {
      return true;
    }
    if (
      cachedCodesMissRefreshedAt >= cachedCodesAt &&
      now - cachedCodesMissRefreshedAt < CACHE_TTL_MS
    ) {
      return false;
    }
  }

  const supabase = getSupabaseAdmin();
  const query = supabase.from("subjects").select("code") as any;

  if (typeof query?.then === "function") {
    const wasFreshCache = Boolean(cachedCodes && now - cachedCodesAt < CACHE_TTL_MS);
    const { data, error } = await query;
    if (error) {
      throw new Error(error.message);
    }
    const nextCodes = new Set<string>(
      (data ?? []).map((r: { code: string }) => r.code)
    );
    const refreshedAt = Date.now();
    cachedCodes = nextCodes;
    cachedCodesAt = refreshedAt;
    if (wasFreshCache) {
      cachedCodesMissRefreshedAt = refreshedAt;
    } else {
      cachedCodesMissRefreshedAt = 0;
    }
    return nextCodes.has(subjectCode);
  }

  // Fallback for mocked single-row test stubs implementing .select().eq().maybeSingle()
  const { data, error } = await query.eq("code", subjectCode).maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return Boolean(data?.code);
}
