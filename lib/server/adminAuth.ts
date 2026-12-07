import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  hashSecretScrypt,
  hmacHex,
  sha256Hex,
  timingSafeEqualHex,
  verifySecretScrypt,
} from "./crypto";
import { AdminEnv, getAdminEnv } from "./env";

export const ADMIN_SESSION_COOKIE_NAME = "mba_admin_session";
const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 8; // 8 hours
const DUMMY_ADMIN_SCRYPT_HASH = hashSecretScrypt("dummy-admin-timing-check");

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

function parseCookieHeader(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}

function getCredentialBinding(env: AdminEnv): string {
  return sha256Hex(`${env.adminUsername}:${env.adminPasswordHash}`).slice(0, 16);
}

export function verifyAdminCredentials(
  username: string,
  password: string,
  envOverride?: AdminEnv
): boolean {
  const env = envOverride ?? getAdminEnv();
  if (!env) {
    verifySecretScrypt(password, DUMMY_ADMIN_SCRYPT_HASH);
    return false;
  }

  const usernameMatches = timingSafeEqualHex(
    sha256Hex(username.trim()),
    sha256Hex(env.adminUsername)
  );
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
    v: getCredentialBinding(env),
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

  const expectedSig = hmacHex(encoded, "admin_session", env.sessionSecret);
  if (!timingSafeEqualHex(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as AdminSessionPayload;

    const now = Math.floor(Date.now() / 1000);
    if (
      parsed?.sub !== "admin" ||
      typeof parsed?.u !== "string" ||
      !timingSafeEqualHex(sha256Hex(parsed.u), sha256Hex(env.adminUsername)) ||
      parsed?.v !== getCredentialBinding(env) ||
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
