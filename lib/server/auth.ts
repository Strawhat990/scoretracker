import "server-only";
import { NextResponse } from "next/server";
import {
  sha256Hex,
  signSessionToken,
  timingSafeEqualHex,
  verifySessionToken,
} from "./crypto";
import { getSupabaseAdmin } from "./supabaseAdmin";
import { uuidSchema } from "./validation";

export const SESSION_COOKIE_NAME = "mba_device_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 365;

export interface AuthenticatedDevice {
  deviceId: string;
  profileId: string;
  via: "cookie" | "header";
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

export function attachSessionCookie(res: NextResponse, deviceId: string): void {
  const token = signSessionToken(deviceId);
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

/**
 * Verifies caller identity via HttpOnly signed cookie or backup device-secret headers.
 * Always resolves profile_id server-side from `devices` to eliminate IDOR.
 */
export async function authenticateDevice(req: Request): Promise<AuthenticatedDevice | null> {
  const supabase = getSupabaseAdmin();

  const cookieToken = parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  const cookiePayload = verifySessionToken(cookieToken);

  if (cookiePayload && uuidSchema.safeParse(cookiePayload.deviceId).success) {
    const { data: device } = await supabase
      .from("devices")
      .select("device_id, profile_id, revoked_at")
      .eq("device_id", cookiePayload.deviceId)
      .maybeSingle();

    if (device && !device.revoked_at) {
      return {
        deviceId: device.device_id,
        profileId: device.profile_id,
        via: "cookie",
      };
    }
  }

  // Fallback when browser cleared cookies while retaining localStorage backup secret
  const headerDeviceId = req.headers.get("x-device-id")?.trim();
  const headerSecret = req.headers.get("x-device-secret")?.trim();

  if (headerDeviceId && headerSecret && uuidSchema.safeParse(headerDeviceId).success) {
    const { data: device } = await supabase
      .from("devices")
      .select("device_id, profile_id, secret_hash, revoked_at")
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
      };
    }
  }

  return null;
}
