import "server-only";
import { NextResponse } from "next/server";
import {
  getClientIpHash,
  parseCookieValues,
  sha256Hex,
  signSessionToken,
  timingSafeEqualHex,
  verifySessionTokenWithKeyStatus,
} from "./crypto";
import { logEvent } from "./logger";
import {
  checkMemoryRateLimit,
  checkRateLimit,
  isMemoryRateLimited,
} from "./rateLimit";
import { getSupabaseAdmin } from "./supabaseAdmin";
import { uuidSchema } from "./validation";

export const SESSION_COOKIE_NAME = "mba_device_session";
export const SESSION_MAX_AGE = 60 * 60 * 24 * 365;
const COOKIE_REFRESH_WINDOW_SECONDS = 60 * 60 * 24 * 30;

export interface AuthenticatedDevice {
  deviceId: string;
  profileId: string;
  via: "cookie" | "header";
  lastSeenAt?: string | null;
  secretHash?: string | null;
  needsCookieRefresh?: boolean;
}

/**
 * Checks optional `x-expected-profile-id` header against the resolved device profile
 * to reject stale cross-tab retry writes after merge/relink/sync switches.
 */
export function isExpectedProfileMismatch(req: Request, actualProfileId: string): boolean {
  const expected = req.headers.get("x-expected-profile-id")?.trim();
  if (!expected) return false;
  return expected !== actualProfileId;
}

const LAST_SEEN_REFRESH_MS = 5 * 60 * 1000;

export function shouldRefreshLastSeen(lastSeenAt?: string | null): boolean {
  if (!lastSeenAt) return true;
  const parsed = Date.parse(lastSeenAt);
  if (!Number.isFinite(parsed)) return true;
  return Date.now() - parsed >= LAST_SEEN_REFRESH_MS;
}

export function attachSessionCookie(
  res: NextResponse,
  deviceId: string,
  secretHash?: string | null
): void {
  const token = signSessionToken(deviceId, undefined, secretHash);
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export interface DeviceAuthRecord {
  device_id: string;
  profile_id: string;
  secret_hash?: string | null;
  revoked_at?: string | null;
  claimed_at?: string | null;
  last_seen_at?: string | null;
}

export function verifyCookiePayloadAgainstDevice(
  cookiePayload: { deviceId: string; exp: number; sv?: string },
  device: DeviceAuthRecord
): AuthenticatedDevice | null {
  if (device.revoked_at) return null;

  const requireCookieSv = process.env.REQUIRE_COOKIE_SV === "1";
  const secretMatches =
    !device.secret_hash ||
    (Boolean(cookiePayload.sv) &&
      timingSafeEqualHex(cookiePayload.sv as string, device.secret_hash.slice(0, 16)));
  const svValid = requireCookieSv ? secretMatches : !cookiePayload.sv || secretMatches;
  if (!svValid) return null;

  // Invalidate any pre-sv cookie issued before a device's secret rotated
  if (!cookiePayload.sv && device.claimed_at) {
    const claimedSec = Math.floor(Date.parse(device.claimed_at) / 1000);
    const issuedSec = cookiePayload.exp - SESSION_MAX_AGE;
    if (Number.isFinite(claimedSec) && issuedSec < claimedSec - 10) {
      return null;
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const needsCookieRefresh =
    (!cookiePayload.sv && Boolean(device.secret_hash)) ||
    cookiePayload.exp - nowSec < COOKIE_REFRESH_WINDOW_SECONDS;

  return {
    deviceId: device.device_id,
    profileId: device.profile_id,
    via: "cookie",
    lastSeenAt: device.last_seen_at ?? null,
    secretHash: device.secret_hash ?? null,
    needsCookieRefresh,
  };
}

/**
 * Verifies caller identity strictly from the HttpOnly signed cookie (ignoring
 * x-device-id / x-device-secret fallback headers). Used on OAuth handoff routes
 * so stale localStorage credentials can never hijack a newly linked session.
 */
export async function authenticateDeviceCookieOnly(
  req: Request
): Promise<AuthenticatedDevice | null> {
  const supabase = getSupabaseAdmin();
  const cookieTokens = Array.from(
    new Set(parseCookieValues(req.headers.get("cookie"), SESSION_COOKIE_NAME))
  ).slice(0, 3);

  for (const cookieToken of cookieTokens) {
    const tokenRes = verifySessionTokenWithKeyStatus(cookieToken);
    const cookiePayload = tokenRes?.payload;
    if (!cookiePayload || !uuidSchema.safeParse(cookiePayload.deviceId).success) continue;

    const { data: device } = await supabase
      .from("devices")
      .select("device_id, profile_id, secret_hash, revoked_at, claimed_at, last_seen_at")
      .eq("device_id", cookiePayload.deviceId)
      .maybeSingle();

    if (!device) continue;
    if ((device as DeviceAuthRecord).revoked_at) {
      logEvent("warn", "device_auth_rejected", {
        reason: "revoked_cookie",
        deviceId: cookiePayload.deviceId,
      });
      continue;
    }
    const verified = verifyCookiePayloadAgainstDevice(
      cookiePayload,
      device as DeviceAuthRecord
    );
    if (verified) {
      if (tokenRes?.rotated) verified.needsCookieRefresh = true;
      return verified;
    }
  }

  return null;
}

/**
 * Verifies caller identity via HttpOnly signed cookie or backup device-secret headers.
 * Always resolves profile_id server-side from `devices` to eliminate IDOR.
 */
export async function authenticateDevice(req: Request): Promise<AuthenticatedDevice | null> {
  const cookieAuth = await authenticateDeviceCookieOnly(req);
  if (cookieAuth) return cookieAuth;

  const supabase = getSupabaseAdmin();

  // Fallback when browser cleared cookies while retaining localStorage backup secret
  const headerDeviceId = req.headers.get("x-device-id")?.trim();
  const headerSecret = req.headers.get("x-device-secret")?.trim();

  if (
    headerDeviceId &&
    headerSecret &&
    headerSecret.length <= 256 &&
    uuidSchema.safeParse(headerDeviceId).success
  ) {
    let failKey = "header_auth_fail:unknown";
    let ipHash = "unknown";
    try {
      ipHash = getClientIpHash(req);
      failKey = `header_auth_fail:${ipHash}`;
    } catch {
      /* ignore missing secret in isolated unit tests */
    }
    if (isMemoryRateLimited(failKey, 30)) {
      return null;
    }

    const { data: device } = await supabase
      .from("devices")
      .select("device_id, profile_id, secret_hash, revoked_at, claimed_at, last_seen_at")
      .eq("device_id", headerDeviceId)
      .maybeSingle();

    if (
      device &&
      !device.revoked_at &&
      device.secret_hash &&
      timingSafeEqualHex(sha256Hex(headerSecret), device.secret_hash)
    ) {
      return {
        deviceId: device.device_id,
        profileId: device.profile_id,
        via: "header",
        lastSeenAt: device.last_seen_at ?? null,
        secretHash: device.secret_hash,
        needsCookieRefresh: true,
      };
    }

    logEvent("warn", "device_auth_rejected", {
      reason: device?.revoked_at ? "revoked_header" : "invalid_header_secret",
      ipTag: ipHash === "unknown" ? "unknown" : ipHash.slice(0, 12),
    });

    checkMemoryRateLimit(failKey, 30, 900);
    if (typeof supabase?.rpc === "function") {
      const dbRl = await checkRateLimit(failKey, 30, 900, true);
      if (!dbRl.allowed) {
        for (let i = 0; i < 30; i++) {
          if (isMemoryRateLimited(failKey, 30)) break;
          checkMemoryRateLimit(failKey, 30, 900);
        }
      }
    }
  }

  return null;
}
