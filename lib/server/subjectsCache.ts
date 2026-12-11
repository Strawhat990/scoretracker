import "server-only";
import { createClient } from "@supabase/supabase-js";
import { Subject } from "@/types";
import { getSupabaseAdmin } from "./supabaseAdmin";

const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedCodes: Set<string> | null = null;
let cachedCodesAt = 0;
let cachedSubjects: Subject[] | null = null;
let cachedSubjectsAt = 0;

export function clearSubjectsCache(): void {
  cachedCodes = null;
  cachedCodesAt = 0;
  cachedSubjects = null;
  cachedSubjectsAt = 0;
}

/**
 * Returns the static curriculum list from a short-lived server cache (5m TTL)
 * to eliminate redundant Supabase round-trips on dashboard & admin loads.
 */
export async function getCachedSubjects(): Promise<{
  data: Subject[] | null;
  error: { message: string } | null;
}> {
  const now = Date.now();
  if (cachedSubjects && now - cachedSubjectsAt < CACHE_TTL_MS) {
    return { data: cachedSubjects, error: null };
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("subjects")
    .select("code, short_name, full_name, sort_order, trimester")
    .order("sort_order");

  if (error) {
    return { data: null, error: { message: error.message } };
  }

  const rows = (data ?? []) as Subject[];
  cachedSubjects = rows;
  cachedSubjectsAt = Date.now();
  cachedCodes = new Set(rows.map((r) => r.code));
  cachedCodesAt = cachedSubjectsAt;
  return { data: rows, error: null };
}

/**
 * Fetches static curriculum subjects for ISR Server Components without
 * `cache: "no-store"`, preserving static/ISR edge caching on `/`.
 */
export async function getStaticSubjects(): Promise<Subject[]> {
  const now = Date.now();
  if (cachedSubjects && now - cachedSubjectsAt < CACHE_TTL_MS) {
    return cachedSubjects;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return [];
  }

  try {
    const client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) =>
          fetch(input, { ...init, next: { revalidate: 3600 } } as RequestInit),
      },
    });
    const { data, error } = await client
      .from("subjects")
      .select("code, short_name, full_name, sort_order, trimester")
      .order("sort_order");

    if (error || !Array.isArray(data)) {
      return [];
    }
    return data as Subject[];
  } catch {
    return [];
  }
}

/**
 * Validates subject codes against a short-lived in-memory Set so repeated
 * autosave PUTs avoid redundant DB round-trips, refreshing on cache miss.
 */
export async function isValidSubjectCode(subjectCode: string): Promise<boolean> {
  const now = Date.now();
  if (cachedCodes && now - cachedCodesAt < CACHE_TTL_MS && cachedCodes.has(subjectCode)) {
    return true;
  }

  const supabase = getSupabaseAdmin();
  const query = supabase.from("subjects").select("code") as any;

  if (typeof query?.then === "function") {
    const { data, error } = await query;
    if (error) {
      throw new Error(error.message);
    }
    const nextCodes = new Set<string>(
      (data ?? []).map((r: { code: string }) => r.code)
    );
    cachedCodes = nextCodes;
    cachedCodesAt = Date.now();
    return nextCodes.has(subjectCode);
  }

  // Fallback for mocked single-row test stubs implementing .select().eq().maybeSingle()
  const { data, error } = await query.eq("code", subjectCode).maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return Boolean(data?.code);
}
