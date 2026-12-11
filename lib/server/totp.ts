import "server-only";
import crypto from "crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

const lastAcceptedSteps = new Map<string, number>();

export function clearTotpReplayCache(): void {
  lastAcceptedSteps.clear();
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

/**
 * Verifies a 6-digit RFC 6238 TOTP code with ±1 window drift tolerance
 * and per-step replay prevention.
 */
export function verifyTotpCode(
  secretBase32: string,
  code: string,
  options: { windowSteps?: number; nowMs?: number; enforceReplay?: boolean } = {}
): boolean {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return false;

  const key = decodeBase32(secretBase32);
  if (!key) return false;

  const windowSteps = options.windowSteps ?? 1;
  const nowMs = options.nowMs ?? Date.now();
  const enforceReplay = options.enforceReplay ?? true;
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

  if (matchedStep === null) return false;

  if (enforceReplay) {
    const secretId = crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
    const lastUsed = lastAcceptedSteps.get(secretId);
    if (lastUsed !== undefined && matchedStep <= lastUsed) {
      return false;
    }
    lastAcceptedSteps.set(secretId, matchedStep);
  }

  return true;
}
