import "server-only";
import { runAfterResponse } from "./background";
import { logEvent, sanitizeLogContext } from "./logger";
import { getSupabaseAdmin } from "./supabaseAdmin";

const MAX_AUDIT_METADATA_BYTES = 4096;

function normalizeAuditMetadata(metadata?: Record<string, unknown>): Record<string, unknown> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {};
  }
  const sanitized = sanitizeLogContext(metadata);
  try {
    if (Buffer.byteLength(JSON.stringify(sanitized), "utf8") <= MAX_AUDIT_METADATA_BYTES) {
      return sanitized;
    }
    return { truncated: true, keys: Object.keys(sanitized).slice(0, 12) };
  } catch {
    return {};
  }
}

export async function logSecurityEvent(params: {
  eventType: string;
  profileId?: string | null;
  deviceId?: string | null;
  ipHash?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const eventType = String(params.eventType ?? "")
    .replace(/[^a-zA-Z0-9_.:-]/g, "_")
    .slice(0, 64) || "unknown_event";
  const metadata = normalizeAuditMetadata(params.metadata);
  try {
    const supabase = getSupabaseAdmin();
    const result = await supabase.from("security_events").insert({
      event_type: eventType,
      profile_id: params.profileId ?? null,
      device_id: params.deviceId ?? null,
      ip_hash: params.ipHash ?? null,
      metadata,
    });
    if (result && typeof result === "object" && "error" in result && result.error) {
      logEvent("error", "security_event_write_failed", {
        eventType,
        error: (result.error as { message?: string }).message,
      });
    }
  } catch (err) {
    logEvent("error", "security_event_write_error", { eventType, err });
  }
}

export function logSecurityEventBackground(params: Parameters<typeof logSecurityEvent>[0]): Promise<void> {
  return runAfterResponse(() => logSecurityEvent(params));
}
