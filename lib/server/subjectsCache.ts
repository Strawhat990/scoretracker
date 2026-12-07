import "server-only";
import { getSupabaseAdmin } from "./supabaseAdmin";

const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedCodes: Set<string> | null = null;
let cachedAt = 0;

export function clearSubjectsCache(): void {
  cachedCodes = null;
  cachedAt = 0;
}

/**
 * Validates subject codes against a short-lived in-memory Set so repeated
 * autosave PUTs avoid redundant DB round-trips, refreshing on cache miss.
 */
export async function isValidSubjectCode(subjectCode: string): Promise<boolean> {
  const now = Date.now();
  if (cachedCodes && now - cachedAt < CACHE_TTL_MS && cachedCodes.has(subjectCode)) {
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
    cachedAt = Date.now();
    return nextCodes.has(subjectCode);
  }

  // Fallback for mocked single-row test stubs implementing .select().eq().maybeSingle()
  const { data, error } = await query.eq("code", subjectCode).maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return Boolean(data?.code);
}
