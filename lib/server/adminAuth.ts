import "server-only";
import crypto from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  DUMMY_SCRYPT_HASH,
  hmacDigest,
  hmacHex,
  parseCookieValues,
  sha256Buf,
  sha256Hex,
  timingSafeEqualHexAgainstBuf,
  verifySecretScrypt,
  verifySecretScryptAsync,
} from "./crypto";
import { AdminEnv, getAdminEnv } from "./env";
import { logEvent } from "./logger";
import { canonicalizeIdentifier } from "./normalize";
import { getSupabaseAdmin } from "./supabaseAdmin";

export const ADMIN_SESSION_COOKIE_NAME = "mba_admin_session";
const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 8; // 8 hours
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export interface AdminSessionPayload {
  sub: "admin";
  u: string;
  v: string;
  mfa?: boolean;
  jti?: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedAdmin {
  username: string;
  jti?: string;
  exp: number;
}

const revokedJtiMemory = new Map<string, number>();

function pruneRevokedMemory(nowSec: number): void {
  if (revokedJtiMemory.size < 256) return;
  for (const [k, exp] of revokedJtiMemory.entries()) {
    if (exp < nowSec) revokedJtiMemory.delete(k);
  }
}

let cachedEnvKey = "";
let cachedUsernameBuf: Buffer | null = null;
let cachedBinding = "";

function getDerivedAdminMeta(env: AdminEnv): { usernameBuf: Buffer; binding: string } {
  const mfaTag = env.adminTotpSecret ? sha256Hex(env.adminTotpSecret).slice(0, 8) : "nomfa";
  const key = `${env.adminUsername}\0${env.adminPasswordHash}\0${mfaTag}`;
  if (key === cachedEnvKey && cachedUsernameBuf) {
    return { usernameBuf: cachedUsernameBuf, binding: cachedBinding };
  }
  cachedEnvKey = key;
  cachedUsernameBuf = sha256Buf(env.adminUsername);
  cachedBinding = sha256Hex(key).slice(0, 16);
  return { usernameBuf: cachedUsernameBuf, binding: cachedBinding };
}

export function verifyAdminCredentials(
  username: string,
  password: string,
  envOverride?: AdminEnv
): boolean {
  const env = envOverride ?? getAdminEnv();
  if (!env) {
    verifySecretScrypt(password, DUMMY_SCRYPT_HASH);
    return false;
  }

  const { usernameBuf } = getDerivedAdminMeta(env);
  const normalizedUsername = canonicalizeIdentifier(username);
  const usernameMatches = crypto.timingSafeEqual(sha256Buf(normalizedUsername), usernameBuf);
  const passwordMatches = verifySecretScrypt(password, env.adminPasswordHash);
  return usernameMatches && passwordMatches;
}

export async function verifyAdminCredentialsAsync(
  username: string,
  password: string,
  envOverride?: AdminEnv
): Promise<boolean> {
  const env = envOverride ?? getAdminEnv();
  if (!env) {
    await verifySecretScryptAsync(password, DUMMY_SCRYPT_HASH);
    return false;
  }

  const { usernameBuf } = getDerivedAdminMeta(env);
  const normalizedUsername = canonicalizeIdentifier(username);
  const usernameMatches = crypto.timingSafeEqual(sha256Buf(normalizedUsername), usernameBuf);
  const passwordMatches = await verifySecretScryptAsync(password, env.adminPasswordHash);
  return usernameMatches && passwordMatches;
}

export function signAdminSessionToken(username: string, envOverride?: AdminEnv): string {
  const env = envOverride ?? getAdminEnv();
  if (!env) {
    throw new Error("Admin authentication is not configured");
  }

  const now = Math.floor(Date.now() / 1000);
  const payload: AdminSessionPayload = {
    sub: "admin",
    u: canonicalizeIdentifier(username),
    v: getDerivedAdminMeta(env).binding,
    mfa: Boolean(env.adminTotpSecret),
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + ADMIN_SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacHex(encoded, "admin_session", env.sessionSecret);
  return `${encoded}.${sig}`;
}

export function verifyAdminSessionToken(
  token: string | undefined,
  envOverride?: AdminEnv
): AdminSessionPayload | null {
  if (!token || token.length > 512) return null;
  const env = envOverride ?? getAdminEnv();
  if (!env) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig || !SHA256_HEX_RE.test(sig)) return null;

  let sigMatches = timingSafeEqualHexAgainstBuf(sig, hmacDigest(encoded, "admin_session", env.sessionSecret));
  if (!sigMatches && Array.isArray(env.previousSessionSecrets)) {
    for (const prevSecret of env.previousSessionSecrets) {
      if (timingSafeEqualHexAgainstBuf(sig, hmacDigest(encoded, "admin_session", prevSecret))) {
        sigMatches = true;
        break;
      }
    }
  }
  if (!sigMatches) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as AdminSessionPayload;

    const { usernameBuf, binding } = getDerivedAdminMeta(env);
    const now = Math.floor(Date.now() / 1000);
    const actualV = typeof parsed?.v === "string" ? Buffer.from(parsed.v, "utf8") : null;
    const expectedV = Buffer.from(binding, "utf8");
    const bindingMatches =
      actualV !== null &&
      actualV.length === expectedV.length &&
      crypto.timingSafeEqual(actualV, expectedV);

    if (
      parsed?.sub !== "admin" ||
      typeof parsed?.u !== "string" ||
      !crypto.timingSafeEqual(sha256Buf(parsed.u), usernameBuf) ||
      !bindingMatches ||
      typeof parsed?.jti !== "string" ||
      parsed.jti.length < 16 ||
      typeof parsed?.iat !== "number" ||
      !Number.isFinite(parsed.iat) ||
      parsed.iat > now + 60 ||
      typeof parsed?.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp < now
    ) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function attachAdminSessionCookie(res: NextResponse, username: string): void {
  const token = signAdminSessionToken(username);
  res.cookies.set(ADMIN_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  });
}

export function clearAdminSessionCookie(res: NextResponse): void {
  res.cookies.set(ADMIN_SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

export async function revokeAdminToken(
  jti: string | undefined,
  exp: number
): Promise<{ ok: boolean }> {
  if (!jti) return { ok: true };
  const nowSec = Math.floor(Date.now() / 1000);
  pruneRevokedMemory(nowSec);
  revokedJtiMemory.set(jti, exp);

  try {
    const supabase = getSupabaseAdmin();
    const expiresAt = new Date(exp * 1000).toISOString();
    const { error } = await supabase
      .from("admin_revoked_tokens")
      .upsert({ jti, expires_at: expiresAt }, { onConflict: "jti" });

    if (error) {
      if (error.code === "42P01" || error.code === "PGRST205") {
        if (process.env.NODE_ENV === "production") {
          logEvent("error", "admin_revoked_tokens_missing_logout", {});
          return { ok: false };
        }
        return { ok: true };
      }
      logEvent("error", "admin_token_revocation_persist_failed", { error: error.message });
      return { ok: false };
    }

    if (Math.random() < 0.1) {
      Promise.resolve(
        supabase.from("admin_revoked_tokens").delete().lt("expires_at", new Date().toISOString())
      ).catch(() => {});
    }
    return { ok: true };
  } catch (err) {
    logEvent("error", "admin_token_revocation_error", { err });
    return { ok: process.env.NODE_ENV !== "production" };
  }
}

export async function isAdminTokenRevoked(jti: string | undefined): Promise<boolean> {
  if (!jti) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  const memExp = revokedJtiMemory.get(jti);
  if (memExp !== undefined) {
    if (memExp >= nowSec) return true;
    revokedJtiMemory.delete(jti);
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("admin_revoked_tokens")
      .select("jti")
      .eq("jti", jti)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    if (error) {
      if (error.code === "42P01" || error.code === "PGRST205") {
        if (process.env.NODE_ENV === "production") {
          logEvent("error", "admin_revoked_tokens_missing_prod", { failClosed: true });
          return true;
        }
        logEvent("warn", "admin_revoked_tokens_missing_dev", {});
        return false;
      }
      logEvent("error", "admin_token_revocation_check_failed", { error: error.message });
      return true;
    }
    return Boolean(data?.jti);
  } catch (err) {
    if (process.env.NODE_ENV === "production") {
      logEvent("error", "admin_token_revocation_check_error", { err });
      return true;
    }
    return false;
  }
}

function requireAdminSync(req: Request, envOverride?: AdminEnv): AuthenticatedAdmin | null {
  const tokens = Array.from(
    new Set(parseCookieValues(req.headers.get("cookie"), ADMIN_SESSION_COOKIE_NAME))
  ).slice(0, 3);
  for (const token of tokens) {
    const payload = verifyAdminSessionToken(token, envOverride);
    if (!payload) continue;
    if (payload.jti) {
      const memExp = revokedJtiMemory.get(payload.jti);
      if (memExp !== undefined && memExp >= Math.floor(Date.now() / 1000)) {
        continue;
      }
    }
    return { username: payload.u, jti: payload.jti, exp: payload.exp };
  }
  return null;
}

export async function requireAdminAsync(
  req: Request,
  envOverride?: AdminEnv
): Promise<AuthenticatedAdmin | null> {
  const admin = requireAdminSync(req, envOverride);
  if (!admin) return null;
  if (await isAdminTokenRevoked(admin.jti)) return null;
  return admin;
}

async function getAdminSessionFromCookies(): Promise<AuthenticatedAdmin | null> {
  try {
    const token = (await cookies()).get(ADMIN_SESSION_COOKIE_NAME)?.value;
    const payload = verifyAdminSessionToken(token);
    if (!payload) return null;
    if (payload.jti) {
      const memExp = revokedJtiMemory.get(payload.jti);
      if (memExp !== undefined && memExp >= Math.floor(Date.now() / 1000)) {
        return null;
      }
    }
    return { username: payload.u, jti: payload.jti, exp: payload.exp };
  } catch {
    return null;
  }
}

export async function getAdminSessionFromCookiesAsync(): Promise<AuthenticatedAdmin | null> {
  const admin = await getAdminSessionFromCookies();
  if (!admin) return null;
  if (await isAdminTokenRevoked(admin.jti)) return null;
  return admin;
}
