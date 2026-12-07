import "server-only";
import crypto from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  DUMMY_SCRYPT_HASH,
  hmacDigest,
  hmacHex,
  parseCookieHeader,
  sha256Buf,
  sha256Hex,
  timingSafeEqualHexAgainstBuf,
  verifySecretScrypt,
} from "./crypto";
import { AdminEnv, getAdminEnv } from "./env";

export const ADMIN_SESSION_COOKIE_NAME = "mba_admin_session";
const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 8; // 8 hours

export interface AdminSessionPayload {
  sub: "admin";
  u: string;
  v: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedAdmin {
  username: string;
  exp: number;
}

let cachedEnvKey = "";
let cachedUsernameBuf: Buffer | null = null;
let cachedBinding = "";

function getDerivedAdminMeta(env: AdminEnv): { usernameBuf: Buffer; binding: string } {
  const key = `${env.adminUsername}\0${env.adminPasswordHash}`;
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
  const usernameMatches = crypto.timingSafeEqual(sha256Buf(username.trim()), usernameBuf);
  const passwordMatches = verifySecretScrypt(password, env.adminPasswordHash);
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
    u: username,
    v: getDerivedAdminMeta(env).binding,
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
  if (!token) return null;
  const env = envOverride ?? getAdminEnv();
  if (!env) return null;

  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = hmacDigest(encoded, "admin_session", env.sessionSecret);
  if (!timingSafeEqualHexAgainstBuf(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as AdminSessionPayload;

    const { usernameBuf, binding } = getDerivedAdminMeta(env);
    const now = Math.floor(Date.now() / 1000);
    if (
      parsed?.sub !== "admin" ||
      typeof parsed?.u !== "string" ||
      !crypto.timingSafeEqual(sha256Buf(parsed.u), usernameBuf) ||
      parsed?.v !== binding ||
      typeof parsed?.exp !== "number" ||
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
    sameSite: "strict",
    path: "/",
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  });
}

export function clearAdminSessionCookie(res: NextResponse): void {
  res.cookies.set(ADMIN_SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

export function requireAdmin(req: Request, envOverride?: AdminEnv): AuthenticatedAdmin | null {
  const token = parseCookieHeader(req.headers.get("cookie"), ADMIN_SESSION_COOKIE_NAME);
  const payload = verifyAdminSessionToken(token, envOverride);
  if (!payload) return null;
  return { username: payload.u, exp: payload.exp };
}

export function getAdminSessionFromCookies(): AuthenticatedAdmin | null {
  try {
    const token = cookies().get(ADMIN_SESSION_COOKIE_NAME)?.value;
    const payload = verifyAdminSessionToken(token);
    if (!payload) return null;
    return { username: payload.u, exp: payload.exp };
  } catch {
    return null;
  }
}
