import "server-only";
import { logEvent } from "./logger";
import { getSupabaseAdmin } from "./supabaseAdmin";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Read-only check against PostgreSQL `rate_limits` for failed-attempt-only global
 * counters (so legitimate successful logins never consume the failure budget).
 */
export async function isRateLimited(
  key: string,
  max: number,
  windowSeconds: number,
  failClosed = true
): Promise<RateLimitResult> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("rate_limits")
      .select("count, window_start")
      .eq("key", key)
      .maybeSingle();

    if (error) {
      logEvent("error", "rate_limit_read_failed", { error: error.message, failClosed });
      return failClosed
        ? { allowed: false, remaining: 0, retryAfterSeconds: 60 }
        : { allowed: true, remaining: max, retryAfterSeconds: 0 };
    }
    if (!data) {
      return { allowed: true, remaining: max, retryAfterSeconds: 0 };
    }
    const windowStartMs = Date.parse(String(data.window_start ?? ""));
    const elapsedSec = Number.isFinite(windowStartMs)
      ? Math.max(0, Math.floor((Date.now() - windowStartMs) / 1000))
      : windowSeconds;
    if (elapsedSec >= windowSeconds) {
      return { allowed: true, remaining: max, retryAfterSeconds: 0 };
    }
    const count = Number(data.count ?? 0);
    if (count >= max) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, windowSeconds - elapsedSec),
      };
    }
    return { allowed: true, remaining: Math.max(0, max - count), retryAfterSeconds: 0 };
  } catch (err) {
    logEvent("error", "rate_limit_read_error", { err, failClosed });
    return failClosed
      ? { allowed: false, remaining: 0, retryAfterSeconds: 60 }
      : { allowed: true, remaining: max, retryAfterSeconds: 0 };
  }
}

/**
 * Enforces an atomic fixed-window rate limit backed by PostgreSQL.
 * Fails closed on sensitive endpoints when failClosed = true.
 */
export async function checkRateLimit(
  key: string,
  max: number,
  windowSeconds: number,
  failClosed = true
): Promise<RateLimitResult> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc("consume_rate_limit", {
      p_key: key,
      p_max: max,
      p_window_seconds: windowSeconds,
    });

    if (error || !data || !Array.isArray(data) || data.length === 0) {
      logEvent("error", "rate_limit_rpc_failed", {
        error: error?.message ?? "empty response",
        failClosed,
      });
      return failClosed
        ? { allowed: false, remaining: 0, retryAfterSeconds: 60 }
        : { allowed: true, remaining: 1, retryAfterSeconds: 0 };
    }

    const row = data[0] as {
      allowed: boolean;
      remaining: number;
      retry_after_seconds: number;
    };

    return {
      allowed: Boolean(row.allowed),
      remaining: Number(row.remaining ?? 0),
      retryAfterSeconds: Number(row.retry_after_seconds ?? 0),
    };
  } catch (err) {
    logEvent("error", "rate_limit_error", { err, failClosed });
    return failClosed
      ? { allowed: false, remaining: 0, retryAfterSeconds: 60 }
      : { allowed: true, remaining: 1, retryAfterSeconds: 0 };
  }
}

const MEMORY_LIMIT_MAX_KEYS = 2000;
const memoryBuckets = new Map<string, { count: number; resetAt: number; limited: boolean }>();

function evictMemoryBucketsIfFull(now: number): void {
  if (memoryBuckets.size < MEMORY_LIMIT_MAX_KEYS) return;
  for (const [k, v] of memoryBuckets.entries()) {
    if (v.resetAt <= now) memoryBuckets.delete(k);
  }
  const targetSize = Math.floor(MEMORY_LIMIT_MAX_KEYS * 0.9);
  if (memoryBuckets.size >= MEMORY_LIMIT_MAX_KEYS) {
    for (const [k, v] of memoryBuckets.entries()) {
      if (!v.limited) {
        memoryBuckets.delete(k);
        if (memoryBuckets.size <= targetSize) break;
      }
    }
  }
  if (memoryBuckets.size >= MEMORY_LIMIT_MAX_KEYS) {
    for (const k of memoryBuckets.keys()) {
      memoryBuckets.delete(k);
      if (memoryBuckets.size <= targetSize) break;
    }
  }
}

/**
 * Zero-DB-overhead fixed-window limiter for high-frequency reads and invalid header-auth probes.
 */
export function checkMemoryRateLimit(
  key: string,
  max: number,
  windowSeconds: number
): RateLimitResult {
  const now = Date.now();
  if (!memoryBuckets.has(key)) {
    evictMemoryBucketsIfFull(now);
  }

  const existing = memoryBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    memoryBuckets.set(key, { count: 1, resetAt: now + windowSeconds * 1000, limited: 1 > max });
    return { allowed: true, remaining: Math.max(0, max - 1), retryAfterSeconds: 0 };
  }

  existing.count += 1;
  if (existing.count > max) {
    existing.limited = true;
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }
  return {
    allowed: true,
    remaining: Math.max(0, max - existing.count),
    retryAfterSeconds: 0,
  };
}

export function isMemoryRateLimited(key: string, max: number): boolean {
  const existing = memoryBuckets.get(key);
  if (!existing) return false;
  if (existing.resetAt <= Date.now()) {
    memoryBuckets.delete(key);
    return false;
  }
  return existing.count >= max;
}

export function clearMemoryRateLimits(): void {
  memoryBuckets.clear();
}
