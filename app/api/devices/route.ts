import { NextResponse } from "next/server";
import { authenticateDevice, isExpectedProfileMismatch } from "@/lib/server/auth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

/**
 * Returns sanitized active devices linked to the authenticated caller's profile.
 * Never exposes secret_hash or other profiles' device rows.
 */
export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    }
    if (isExpectedProfileMismatch(req, auth.profileId)) {
      return NextResponse.json(
        {
          error: "Active account changed in another tab. Refreshing latest session.",
          conflict: true,
          profileChanged: true,
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const rl = checkMemoryRateLimit(`devices_list:${auth.deviceId}`, 30, 60);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("devices")
      .select("device_id, first_seen_at, last_seen_at, revoked_at")
      .eq("profile_id", auth.profileId)
      .is("revoked_at", null)
      .order("last_seen_at", { ascending: false })
      .limit(50);

    if (error) {
      logEvent("error", "devices_list_failed", {
        requestId,
        route: "/api/devices",
        error: error.message,
      });
      return NextResponse.json({ error: "Failed to load active devices" }, { status: 500, headers: NO_STORE_HEADERS });
    }

    const devices = (data ?? []).map((row) => ({
      idTag: String(row.device_id ?? "").slice(0, 8),
      firstSeenAt: row.first_seen_at ?? null,
      lastSeenAt: row.last_seen_at ?? null,
      isCurrent: row.device_id === auth.deviceId,
    }));

    return NextResponse.json(
      {
        ok: true,
        activeCount: devices.length,
        otherCount: devices.filter((d) => !d.isCurrent).length,
        devices,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logEvent("error", "devices_list_error", { requestId, route: "/api/devices", err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
