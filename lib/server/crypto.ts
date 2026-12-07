import "server-only";
import crypto from "crypto";
import { getServerEnv } from "./env";

const RECOVERY_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacHex(value: string, domain: string, secret?: string): string {
  const key = secret ?? getServerEnv().sessionSecret;
  return crypto.createHmac("sha256", key).update(`${domain}:${value}`, "utf8").digest("hex");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function generateDeviceSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function generateSixDigitCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

export function generateRecoveryKey(): string {
  const bytes = crypto.randomBytes(16);
  let chars = "";
  for (let i = 0; i < 16; i++) {
    chars += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `MBA-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

export function normalizeRecoveryKey(raw: string): string {
  return raw.trim().toUpperCase();
}

export function hashSecretScrypt(value: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(value, salt, 32).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifySecretScrypt(value: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length !== 64) return false;
  try {
    const actualHex = crypto.scryptSync(value, salt, 32).toString("hex");
    return timingSafeEqualHex(actualHex, expectedHex);
  } catch {
    return false;
  }
}

export interface SessionPayload {
  deviceId: string;
  exp: number;
}

export function signSessionToken(deviceId: string, secret?: string): string {
  const payload: SessionPayload = {
    deviceId,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacHex(encoded, "session", secret);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined, secret?: string): SessionPayload | null {
  if (!token) return null;
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = hmacHex(encoded, "session", secret);
  if (!timingSafeEqualHex(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    if (
      typeof parsed?.deviceId !== "string" ||
      typeof parsed?.exp !== "number" ||
      parsed.exp < Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getClientIpHash(req: Request, secret?: string): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  const realIp = req.headers.get("x-real-ip")?.trim();
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const rawIp = vercelIp || realIp || forwarded || "unknown";
  return hmacHex(rawIp, "ip", secret);
}
