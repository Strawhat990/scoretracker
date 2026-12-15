import "server-only";
import crypto from "crypto";
import { logEvent } from "./logger";
import { getSupabaseAdmin } from "./supabaseAdmin";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_REPLAY_TTL_SECONDS = 180;

const lastAcceptedSteps = new Map<string, number>();

export function clearTotpReplayCache(): void {
  lastAcceptedSteps.clear();
}

function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

function totpStepKey(secretId: string, step: number): string {
  return `admin_totp_step:${secretId}:${step}`;
}

async function persistAcceptedTotpStepAsync(secretId: string, step: number): Promise<void> {
  if (step < 0 || !isSupabaseConfigured()) return;
  try {
    const supabase = getSupabaseAdmin();
    const table = supabase.from("rate_limits") as unknown as {
      upsert?: (
        row: Record<string, unknown>,
        opts?: Record<string, unknown>
      ) => PromiseLike<unknown>;
    };
    if (typeof table?.upsert !== "function") return;
    const now = Date.now();
    await table.upsert(
      {
        key: totpStepKey(secretId, step),
        count: 1,
        window_start: new Date(now).toISOString(),
        expires_at: new Date(now + TOTP_REPLAY_TTL_SECONDS * 1000).toISOString(),
      },
      { onConflict: "key" }
    );
  } catch {
    /* non-fatal in unit tests or unconfigured environments */
  }
}

function persistAcceptedTotpStep(secretId: string, step: number): void {
  void persistAcceptedTotpStepAsync(secretId, step);
}

export function encodeBase32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function decodeBase32(raw: string): Buffer | null {
  const cleaned = raw.replace(/[\s-]+/g, "").replace(/=+$/, "").toUpperCase();
  if (!cleaned || cleaned.length < 16) return null;

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return bytes.length >= 10 ? Buffer.from(bytes) : null;
}

function hotp(key: Buffer, counter: number): string {
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x1_0000_0000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const digest = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);

  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export function generateTotpCode(secretBase32: string, nowMs = Date.now()): string | null {
  const key = decodeBase32(secretBase32);
  if (!key) return null;
  const step = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  return hotp(key, step);
}

function matchTotpStep(
  secretBase32: string,
  code: string,
  options: { windowSteps?: number; nowMs?: number } = {}
): { secretId: string; step: number } | null {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return null;

  const key = decodeBase32(secretBase32);
  if (!key) return null;

  const windowSteps = options.windowSteps ?? 1;
  const nowMs = options.nowMs ?? Date.now();
  const currentStep = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  const actualBuf = Buffer.from(trimmed, "utf8");

  let matchedStep: number | null = null;
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep < 0) continue;
    const expected = hotp(key, candidateStep);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      matchedStep = candidateStep;
    }
  }

  if (matchedStep === null) return null;
  const secretId = crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
  return { secretId, step: matchedStep };
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code with ±1 window drift tolerance
 * and per-step replay prevention (persisting accepted steps to `rate_limits`
 * when Supabase is configured).
 */
export function verifyTotpCode(
  secretBase32: string,
  code: string,
  options: { windowSteps?: number; nowMs?: number; enforceReplay?: boolean } = {}
): boolean {
  const matched = matchTotpStep(secretBase32, code, options);
  if (!matched) return false;

  const enforceReplay = options.enforceReplay ?? true;
  if (enforceReplay) {
    const lastUsed = lastAcceptedSteps.get(matched.secretId);
    if (lastUsed !== undefined && matched.step <= lastUsed) {
      return false;
    }
    lastAcceptedSteps.set(matched.secretId, matched.step);
    persistAcceptedTotpStep(matched.secretId, matched.step);
  }

  return true;
}

/**
 * Async TOTP verification that checks and claims the matched step atomically
 * against `rate_limits` via `consume_rate_limit` when Supabase is configured,
 * falling back cleanly to in-memory replay protection in unit tests.
 */
export async function verifyTotpCodeAsync(
  secretBase32: string,
  code: string,
  options: { windowSteps?: number; nowMs?: number; enforceReplay?: boolean } = {}
): Promise<boolean> {
  const matched = matchTotpStep(secretBase32, code, options);
  if (!matched) return false;

  const enforceReplay = options.enforceReplay ?? true;
  if (!enforceReplay) return true;

  const lastUsed = lastAcceptedSteps.get(matched.secretId);
  if (lastUsed !== undefined && matched.step <= lastUsed) {
    return false;
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      if (typeof supabase?.rpc === "function") {
        const { data, error } = await supabase.rpc("consume_rate_limit", {
          p_key: totpStepKey(matched.secretId, matched.step),
          p_max: 1,
          p_window_seconds: TOTP_REPLAY_TTL_SECONDS,
        });
        if (error || !Array.isArray(data) || data.length === 0) {
          if (process.env.NODE_ENV === "production") {
            logEvent("error", "totp_replay_check_failed_prod", {
              failClosed: true,
              error: error?.message ?? "empty",
            });
            return false;
          }
        } else {
          const allowed = Boolean((data[0] as { allowed?: unknown })?.allowed);
          if (!allowed) return false;
        }
        // Burn backward drift steps atomically before returning so cross-lambda step replay is rejected
        const currentStep = Math.floor((options.nowMs ?? Date.now()) / 1000 / TOTP_STEP_SECONDS);
        const burnPromises = [persistAcceptedTotpStepAsync(matched.secretId, matched.step - 1)];
        if (matched.step > currentStep) {
          burnPromises.push(persistAcceptedTotpStepAsync(matched.secretId, matched.step - 2));
        }
        await Promise.allSettled(burnPromises);
      } else if (process.env.NODE_ENV === "production") {
        return false;
      }
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        logEvent("error", "totp_replay_check_error_prod", { failClosed: true, err });
        return false;
      }
      /* fall back to in-memory replay check when DB is unavailable in dev/test */
    }
  }

  lastAcceptedSteps.set(matched.secretId, matched.step);
  return true;
}
