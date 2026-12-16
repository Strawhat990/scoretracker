import "server-only";
import { unstable_cache, unstable_noStore } from "next/cache";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { Subject } from "@/types";
import { runAfterResponse } from "./background";
import { getSupabaseAdmin } from "./supabaseAdmin";

const CACHE_TTL_MS = 5 * 60 * 1000;
const STATIC_SSR_TIMEOUT_MS = 350;

/**
 * Bundled curriculum seed fallback matching `supabase/schema.sql` so SSR HTML
 * never blocks TTFB on a cold Supabase wake-up. Live DB rows still warm in the
 * background and override on `/api/dashboard` and `/api/session/init`.
 */
const DEFAULT_CURRICULUM_SUBJECTS: Subject[] = [
  { code: "MBA131", short_name: "A/C", full_name: "Financial Accounting for Managers", sort_order: 1, trimester: 1 },
  { code: "MBA132", short_name: "ME", full_name: "Managerial Economics", sort_order: 2, trimester: 1 },
  { code: "MBA133", short_name: "MM", full_name: "Marketing Management", sort_order: 3, trimester: 1 },
  { code: "MBA134", short_name: "SFB", full_name: "Statistics for Business", sort_order: 4, trimester: 1 },
  { code: "MBA135", short_name: "OB", full_name: "Organizational Behaviour", sort_order: 5, trimester: 1 },
  { code: "MBA136", short_name: "MDBS", full_name: "Management of Digital Business Systems", sort_order: 6, trimester: 1 },
  { code: "MBA231", short_name: "AMM", full_name: "Advanced Marketing Management", sort_order: 1, trimester: 2 },
  { code: "MBA232", short_name: "MHR", full_name: "Management of Human Resources", sort_order: 2, trimester: 2 },
  { code: "MBA234", short_name: "FM", full_name: "Financial Management", sort_order: 3, trimester: 2 },
  { code: "MBA235", short_name: "OM", full_name: "Operations Management", sort_order: 4, trimester: 2 },
  { code: "MBA236", short_name: "BA&AI", full_name: "Business Analytics and Artificial Intelligence", sort_order: 5, trimester: 2 },
  { code: "MBA238", short_name: "MS", full_name: "Management Science", sort_order: 6, trimester: 2 },
];

let cachedCodes: Set<string> | null = null;
let cachedCodesAt = 0;
let cachedCodesMissRefreshedAt = 0;
let cachedSubjects: Subject[] | null = null;
let cachedSubjectsAt = 0;
let inFlightSubjects: Promise<{ data: Subject[] | null; error: { message: string } | null }> | null =
  null;
let cachedStaticKey = "";
let cachedStaticClient: SupabaseClient | null = null;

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

function populateMemoryCaches(rows: Subject[]): void {
  if (rows.length === 0) return;
  cachedSubjects = rows;
  cachedSubjectsAt = Date.now();
  cachedCodes = new Set(rows.map((r) => r.code));
  cachedCodesAt = cachedSubjectsAt;
}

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

async function fetchSubjectsDirectFromAdmin(): Promise<{
  data: Subject[] | null;
  error: { message: string } | null;
}> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("subjects")
    .select("code, short_name, full_name, sort_order, trimester")
    .order("sort_order");

  if (error) {
    return { data: null, error: { message: error.message } };
  }

  const rows = (data ?? []) as Subject[];
  populateMemoryCaches(rows);
  return { data: rows, error: null };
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

async function resolveStaticSubjectsWithCache(
  supabaseUrl: string,
  serviceRoleKey: string
): Promise<Subject[]> {
  try {
    return await getCachedStaticSubjects(supabaseUrl, serviceRoleKey);
  } catch (cacheErr) {
    const msg = cacheErr instanceof Error ? cacheErr.message : "";
    if (!msg.includes("incrementalCache missing")) {
      throw cacheErr;
    }
    return fetchStaticSubjectsFromSupabase(supabaseUrl, serviceRoleKey);
  }
}

/**
 * Returns the static curriculum list from a short-lived server cache (5m memory +
 * 1h Next.js Data Cache in production) with in-flight deduplication to eliminate
 * duplicate cold-start queries across serverless isolates.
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
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (process.env.NODE_ENV !== "test" && supabaseUrl && serviceRoleKey) {
      try {
        const rows = await resolveStaticSubjectsWithCache(supabaseUrl, serviceRoleKey);
        populateMemoryCaches(rows);
        return { data: rows, error: null };
      } catch {
        // Fall through to direct admin query so real errors surface identically
      }
    }
    return fetchSubjectsDirectFromAdmin();
  })().finally(() => {
    inFlightSubjects = null;
  });

  return inFlightSubjects;
}

/**
 * Fetches static curriculum subjects for Server Components with a bounded
 * cold-start timeout in production so SSR HTML never stalls on a sleeping DB.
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

  const loadPromise = resolveStaticSubjectsWithCache(supabaseUrl, serviceRoleKey).then((rows) => {
    populateMemoryCaches(rows);
    return rows;
  });

  if (process.env.NODE_ENV === "test") {
    try {
      const rows = await loadPromise;
      if (rows.length === 0) {
        unstable_noStore();
        return [];
      }
      return rows;
    } catch {
      unstable_noStore();
      return [];
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), STATIC_SSR_TIMEOUT_MS);
    });
    const outcome = await Promise.race([loadPromise, timeoutPromise]);

    if (outcome === "timeout") {
      void runAfterResponse(() => loadPromise.catch(() => []));
      return DEFAULT_CURRICULUM_SUBJECTS;
    }

    if (outcome.length === 0) {
      unstable_noStore();
      return [];
    }

    return outcome;
  } catch {
    unstable_noStore();
    return DEFAULT_CURRICULUM_SUBJECTS;
  } finally {
    if (timer) clearTimeout(timer);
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
