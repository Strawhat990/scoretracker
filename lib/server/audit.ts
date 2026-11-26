import "server-only";
import { getSupabaseAdmin } from "./supabaseAdmin";

export async function logSecurityEvent(params: {
  eventType: string;
  profileId?: string | null;
  deviceId?: string | null;
  ipHash?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    await supabase.from("security_events").insert({
      event_type: params.eventType,
      profile_id: params.profileId ?? null,
      device_id: params.deviceId ?? null,
      ip_hash: params.ipHash ?? null,
      metadata: params.metadata ?? {},
    });
  } catch (err) {
    console.error("Failed to write security_event:", err);
  }
}
