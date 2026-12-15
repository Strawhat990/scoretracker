import "server-only";
import crypto from "crypto";
import net from "net";
import { getServerEnv } from "./env";
import { logEvent } from "./logger";
import { canonicalizeIdentifier } from "./normalize";

const RECOVERY_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // 31 chars
const ALPHABET_LIMIT = 256 - (256 % RECOVERY_ALPHABET.length); // 248 — unbiased cutoff
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year

// Tuned low-memory scrypt (2 MiB instead of Node default 16 MiB) — 8x less RAM & ~8x faster,
// while remaining memory-hard and protected by DB-backed 5-attempt rate limits.
const DEFAULT_SCRYPT_PARAMS = { N: 2048, r: 8, p: 1, maxmem: 4 * 1024 * 1024 } as const;
const LEGACY_SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 } as const;
const PEPPERED_PIN_SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 } as const;

/** Static constant-time fallback hash (zero module-load scrypt CPU/RAM cost). */
export const DUMMY_SCRYPT_HASH =
  "scrypt:2048$8$1:00000000000000000000000000000000:0000000000000000000000000000000000000000000000000000000000000000";
export const DUMMY_PEPPERED_PIN_SCRYPT_HASH =
  "scryptp:16384$8$1:00000000000000000000000000000000:0000000000000000000000000000000000000000000000000000000000000000";

export function sha256Buf(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

export function sha256Hex(value: string): string {
  return sha256Buf(value).toString("hex");
}

export function hmacDigest(value: string, domain: string, secret?: string): Buffer {
  const key = secret ?? getServerEnv().sessionSecret;
  return crypto.createHmac("sha256", key).update(`${domain}:${value}`, "utf8").digest();
}

export function hmacHex(value: string, domain: string, secret?: string): string {
  return hmacDigest(value, domain, secret).toString("hex");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0 || (a.length & 1) === 1) return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  const expectedLen = a.length >>> 1;
  if (bufA.length !== expectedLen || bufB.length !== expectedLen) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function timingSafeEqualHexAgainstBuf(hexStr: string, expectedBuf: Buffer): boolean {
  if (hexStr.length !== expectedBuf.length * 2) return false;
  const actualBuf = Buffer.from(hexStr, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function generateDeviceSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function generateSixDigitCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

export function generateRecoveryKey(): string {
  const out = new Array<string>(19);
  out[4] = "-";
  out[9] = "-";
  out[14] = "-";

  let filled = 0;
  let batch = crypto.randomBytes(24);
  let idx = 0;

  while (filled < 16) {
    if (idx >= batch.length) {
      batch = crypto.randomBytes(16);
      idx = 0;
    }
    const byte = batch[idx++];
    if (byte >= ALPHABET_LIMIT) continue;
    const slot = filled + Math.floor(filled / 4);
    out[slot] = RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    filled++;
  }

  return `MBA-${out.join("")}`;
}

export function normalizeRecoveryKey(raw: string): string {
  return canonicalizeIdentifier(raw).toUpperCase();
}

export function hashSecretScrypt(
  value: string,
  options: { N?: number; r?: number; p?: number } = {}
): string {
  const N = options.N ?? DEFAULT_SCRYPT_PARAMS.N;
  const r = options.r ?? DEFAULT_SCRYPT_PARAMS.r;
  const p = options.p ?? DEFAULT_SCRYPT_PARAMS.p;
  const requiredMem = 128 * N * r * p;
  const maxmem = Math.max(DEFAULT_SCRYPT_PARAMS.maxmem, requiredMem * 2);
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .scryptSync(value, salt, 32, { N, r, p, maxmem })
    .toString("hex");
  return `scrypt:${N}$${r}$${p}:${salt}:${derived}`;
}

function parseScryptParams(spec: string): { N: number; r: number; p: number; maxmem: number } | null {
  const parts = spec.split("$");
  if (parts.length !== 3) return null;
  const N = Number(parts[0]);
  const r = Number(parts[1]);
  const p = Number(parts[2]);
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 32768 ||
    (N & (N - 1)) !== 0 ||
    r < 1 ||
    r > 16 ||
    p < 1 ||
    p > 4
  ) {
    return null;
  }
  const requiredMem = 128 * N * r * p;
  if (requiredMem > 32 * 1024 * 1024) return null;
  return { N, r, p, maxmem: Math.max(2 * 1024 * 1024, requiredMem * 2) };
}

function decodeScryptSpec(
  stored: string,
  expectedPrefix: "scrypt" | "scryptp" = "scrypt"
): {
  salt: string;
  expectedBuf: Buffer;
  params: { N: number; r: number; p: number; maxmem: number };
} | null {
  const parts = stored.split(":");
  if (parts[0] !== expectedPrefix) return null;

  let salt: string;
  let expectedHex: string;
  let params: { N: number; r: number; p: number; maxmem: number };

  if (parts.length === 3 && expectedPrefix === "scrypt") {
    [, salt, expectedHex] = parts;
    params = LEGACY_SCRYPT_PARAMS;
  } else if (parts.length === 4) {
    const parsed = parseScryptParams(parts[1]);
    if (!parsed) return null;
    params = parsed;
    salt = parts[2];
    expectedHex = parts[3];
  } else {
    return null;
  }

  if (!salt || expectedHex.length !== 64) return null;
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (expectedBuf.length !== 32) return null;
  return { salt, expectedBuf, params };
}

function scryptVerifyAsync(
  value: string,
  decoded: {
    salt: string;
    expectedBuf: Buffer;
    params: { N: number; r: number; p: number; maxmem: number };
  }
): Promise<boolean> {
  return new Promise((resolve) => {
    crypto.scrypt(value, decoded.salt, 32, decoded.params, (err, actualBuf) => {
      if (err || !actualBuf || actualBuf.length !== decoded.expectedBuf.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(actualBuf, decoded.expectedBuf));
    });
  });
}

export function verifySecretScrypt(value: string, stored: string): boolean {
  const decoded = decodeScryptSpec(stored, "scrypt");
  if (!decoded) return false;

  try {
    const actualBuf = crypto.scryptSync(value, decoded.salt, 32, decoded.params);
    return crypto.timingSafeEqual(actualBuf, decoded.expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Non-blocking async scrypt verifier for high-cost hashes or multi-candidate loops
 * so verification does not stall the Node.js event loop.
 */
export async function verifySecretScryptAsync(value: string, stored: string): Promise<boolean> {
  const decoded = decodeScryptSpec(stored, "scrypt");
  if (!decoded) return false;
  return scryptVerifyAsync(value, decoded);
}

function getPinHashPeppers(pepperOverride?: string | string[]): string[] {
  if (typeof pepperOverride === "string") return [pepperOverride];
  if (Array.isArray(pepperOverride) && pepperOverride.length > 0) return pepperOverride;
  const env = getServerEnv();
  return [env.pinHashPepper, ...env.legacyPinHashSecrets];
}

export function isPepperedPinHash(stored: string | null | undefined): boolean {
  return typeof stored === "string" && stored.startsWith("scryptp:");
}

export function hashRecoveryPinPeppered(pin: string, pepper?: string): string {
  const activePepper = pepper ?? getServerEnv().pinHashPepper;
  const pepperedInput = hmacHex(pin, "recovery_pin_pepper", activePepper);
  const { N, r, p, maxmem } = PEPPERED_PIN_SCRYPT_PARAMS;
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(pepperedInput, salt, 32, { N, r, p, maxmem }).toString("hex");
  return `scryptp:${N}$${r}$${p}:${salt}:${derived}`;
}

export async function hashRecoveryPinPepperedAsync(pin: string, pepper?: string): Promise<string> {
  const activePepper = pepper ?? getServerEnv().pinHashPepper;
  const pepperedInput = hmacHex(pin, "recovery_pin_pepper", activePepper);
  const { N, r, p, maxmem } = PEPPERED_PIN_SCRYPT_PARAMS;
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(pepperedInput, salt, 32, { N, r, p, maxmem }, (err, buf) => {
      if (err || !buf) reject(err ?? new Error("scrypt failed"));
      else resolve(buf);
    });
  });
  return `scryptp:${N}$${r}$${p}:${salt}:${derived.toString("hex")}`;
}

/**
 * Verifies a user recovery PIN against either server-peppered `scryptp:...`
 * or legacy unpeppered `scrypt:...` verifiers so existing PINs continue working seamlessly.
 */
export async function verifyRecoveryPinAsync(
  pin: string,
  stored: string,
  peppersOverride?: string | string[]
): Promise<boolean> {
  if (isPepperedPinHash(stored)) {
    const decoded = decodeScryptSpec(stored, "scryptp");
    if (!decoded) return false;
    const peppers = getPinHashPeppers(peppersOverride);
    for (const pepper of peppers) {
      const pepperedInput = hmacHex(pin, "recovery_pin_pepper", pepper);
      if (await scryptVerifyAsync(pepperedInput, decoded)) {
        return true;
      }
    }
    return false;
  }
  return verifySecretScryptAsync(pin, stored);
}

/** Extracts all cookie values matching `name` to tolerate shadowed duplicate cookies safely. */
export function parseCookieValues(cookieHeader: string | null, name: string): string[] {
  if (!cookieHeader) return [];
  const matches: string[] = [];
  let start = 0;
  const len = cookieHeader.length;
  while (start < len) {
    const semi = cookieHeader.indexOf(";", start);
    const end = semi === -1 ? len : semi;
    const eq = cookieHeader.indexOf("=", start);
    if (eq !== -1 && eq < end) {
      const key = cookieHeader.slice(start, eq).trim();
      if (key === name) {
        const rawVal = cookieHeader.slice(eq + 1, end).trim();
        if (rawVal) {
          try {
            matches.push(decodeURIComponent(rawVal));
          } catch {
            matches.push(rawVal);
          }
        }
      }
    }
    start = end + 1;
  }
  return matches;
}

/** Zero-array-allocation cookie lookup using index scan. */
export function parseCookieHeader(cookieHeader: string | null, name: string): string | undefined {
  return parseCookieValues(cookieHeader, name)[0];
}

export interface SessionPayload {
  deviceId: string;
  exp: number;
  sv?: string;
}

export function signSessionToken(
  deviceId: string,
  secret?: string,
  secretHash?: string | null
): string {
  const payload: SessionPayload = {
    deviceId,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
    ...(secretHash ? { sv: secretHash.slice(0, 16) } : {}),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacHex(encoded, "session", secret);
  return `${encoded}.${sig}`;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function verifySessionTokenWithKeyStatus(
  token: string | undefined,
  secret?: string
): { payload: SessionPayload; rotated: boolean } | null {
  if (!token || token.length > 512) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig || !SHA256_HEX_RE.test(sig)) return null;

  let sigValid = false;
  let rotated = false;

  if (secret !== undefined) {
    const expectedSig = hmacDigest(encoded, "session", secret);
    sigValid = timingSafeEqualHexAgainstBuf(sig, expectedSig);
  } else {
    const env = getServerEnv();
    const expectedActive = hmacDigest(encoded, "session", env.sessionSecret);
    if (timingSafeEqualHexAgainstBuf(sig, expectedActive)) {
      sigValid = true;
    } else {
      for (const prevSecret of env.previousSessionSecrets) {
        const expectedPrev = hmacDigest(encoded, "session", prevSecret);
        if (timingSafeEqualHexAgainstBuf(sig, expectedPrev)) {
          sigValid = true;
          rotated = true;
          break;
        }
      }
    }
  }

  if (!sigValid) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    if (
      typeof parsed?.deviceId !== "string" ||
      typeof parsed?.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp < Math.floor(Date.now() / 1000) ||
      (parsed.sv !== undefined && typeof parsed.sv !== "string")
    ) {
      return null;
    }
    return { payload: parsed, rotated };
  } catch {
    return null;
  }
}

export function verifySessionToken(token: string | undefined, secret?: string): SessionPayload | null {
  return verifySessionTokenWithKeyStatus(token, secret)?.payload ?? null;
}

function parseValidatedIp(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  return net.isIP(trimmed) !== 0 ? trimmed : null;
}

let warnedUnproxiedProd = false;

export function getClientIpHash(req: Request, secret?: string): string {
  const isVercel = Boolean(process.env.VERCEL);
  const vercelRaw = isVercel ? req.headers.get("x-vercel-forwarded-for") : null;
  const vercelIp = vercelRaw
    ? parseValidatedIp(vercelRaw.split(",")[0])
    : null;

  let resolvedIp = vercelIp;

  const trustProxyHeaders = process.env.TRUST_PROXY_HEADERS === "1";
  if (!resolvedIp && (isVercel || trustProxyHeaders)) {
    const forwarded = req.headers.get("x-forwarded-for");
    if (forwarded) {
      const bounded = forwarded.length > 1024 ? forwarded.slice(-1024) : forwarded;
      const parts = bounded.split(",");
      for (let i = parts.length - 1; i >= 0; i--) {
        const candidate = parseValidatedIp(parts[i]);
        if (candidate) {
          resolvedIp = candidate;
          break;
        }
      }
    }
    if (!resolvedIp && trustProxyHeaders) {
      resolvedIp = parseValidatedIp(req.headers.get("x-real-ip"));
    }
  }

  if (!resolvedIp && process.env.NODE_ENV === "production" && !isVercel && !trustProxyHeaders && !warnedUnproxiedProd) {
    warnedUnproxiedProd = true;
    logEvent("warn", "unproxied_production_rate_limit", {
      message: "VERCEL and TRUST_PROXY_HEADERS are unset in production; rate limits share unproxied IP bucket.",
    });
  }

  const fallbackKey =
    process.env.NODE_ENV !== "production" ? "no-ip:local" : "no-ip:unproxied";
  const bucketKey = resolvedIp ?? fallbackKey;
  return hmacHex(bucketKey, "ip", secret);
}
