import "server-only";
import { runAfterResponse } from "./background";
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
    const result = await supabase.from("security_events").insert({
      event_type: params.eventType,
      profile_id: params.profileId ?? null,
      device_id: params.deviceId ?? null,
      ip_hash: params.ipHash ?? null,
      metadata: params.metadata ?? {},
    });
    if (result && typeof result === "object" && "error" in result && result.error) {
      console.error("Failed to write security_event:", (result.error as { message?: string }).message);
    }
  } catch (err) {
    console.error("Failed to write security_event:", err);
  }
}

export function logSecurityEventBackground(params: Parameters<typeof logSecurityEvent>[0]): Promise<void> {
  return runAfterResponse(() => logSecurityEvent(params));
}
