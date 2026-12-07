import { Marks, Subject } from "@/types";

export const DEVICE_ID_KEY = "mba-tracker:device-id";
export const PROFILE_ID_KEY = "mba-tracker:profile-id";
export const DEVICE_SECRET_KEY = "mba-tracker:device-secret";
export const RECOVERY_DONE_KEY = "mba-tracker:recovery-done";
export const PENDING_MARKS_KEY = "mba-tracker:pending-marks";
export const PENDING_EXTRA_KEY = "mba-tracker:pending-extra";
export const PIN_NUDGE_DISMISSED_KEY = "mba-tracker:pin-nudge-dismissed";

export function clearPendingDrafts(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(PENDING_MARKS_KEY);
  localStorage.removeItem(PENDING_EXTRA_KEY);
}

export function clearLocalSession(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(DEVICE_ID_KEY);
  localStorage.removeItem(PROFILE_ID_KEY);
  localStorage.removeItem(DEVICE_SECRET_KEY);
  localStorage.removeItem(RECOVERY_DONE_KEY);
  localStorage.removeItem(PIN_NUDGE_DISMISSED_KEY);
  clearPendingDrafts();
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface DashboardResponse {
  deviceId: string;
  profileId: string;
  subjects: Subject[];
  marks: Marks[];
  extraMarks: { type: string; marks: number | null; updated_at?: string }[];
  profile: {
    name: string | null;
    reg_no: string | null;
    hasRecoveryPin: boolean;
    hasRecoveryKey: boolean;
  };
}

export function getStoredDeviceId(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(DEVICE_ID_KEY);
}

export function getAuthHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const deviceId = localStorage.getItem(DEVICE_ID_KEY);
  const deviceSecret = localStorage.getItem(DEVICE_SECRET_KEY);
  if (deviceId && deviceSecret) {
    return {
      "x-device-id": deviceId,
      "x-device-secret": deviceSecret,
    };
  }
  return {};
}

export async function apiFetch(
  input: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  const authHeaders = getAuthHeaders();
  for (const [k, v] of Object.entries(authHeaders)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return fetch(input, {
    cache: init.cache ?? "no-store",
    ...init,
    credentials: "include",
    headers,
  });
}

let sessionInitPromise: Promise<{ deviceId: string; profileId: string }> | null = null;

/**
 * Initializes or silently upgrades this browser's device session.
 * Existing devices holding only `mba-tracker:device-id` are upgraded once
 * with zero prompt and zero data loss.
 */
export async function ensureSession(): Promise<{
  deviceId: string;
  profileId: string;
}> {
  if (sessionInitPromise) return sessionInitPromise;

  sessionInitPromise = (async () => {
    const legacyDeviceId = localStorage.getItem(DEVICE_ID_KEY) ?? undefined;
    const initialSecret = localStorage.getItem(DEVICE_SECRET_KEY) ?? undefined;

    const makeBody = (secret?: string) => {
      const payload: Record<string, string> = {};
      if (legacyDeviceId) payload.legacyDeviceId = legacyDeviceId;
      if (secret) payload.deviceSecret = secret;
      return JSON.stringify(payload);
    };

    let res = await apiFetch("/api/session/init", {
      method: "POST",
      body: makeBody(initialSecret),
    });

    // Retry briefly if concurrent tabs race on one-time legacy upgrade
    const retryDelays = [200, 400, 800];
    for (let i = 0; i < retryDelays.length && res.status === 409; i++) {
      await new Promise((r) => setTimeout(r, retryDelays[i]));
      const latestSecret = localStorage.getItem(DEVICE_SECRET_KEY) ?? undefined;
      res = await apiFetch("/api/session/init", {
        method: "POST",
        body: makeBody(latestSecret),
      });
    }

    // If another tab wrote DEVICE_SECRET_KEY while this tab raced without it, retry once
    if (res.status === 401 && !initialSecret) {
      const concurrentSecret = localStorage.getItem(DEVICE_SECRET_KEY) ?? undefined;
      if (concurrentSecret) {
        res = await apiFetch("/api/session/init", {
          method: "POST",
          body: makeBody(concurrentSecret),
        });
      }
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error ?? "Failed to initialize device session");
    }

    if (data.deviceId) localStorage.setItem(DEVICE_ID_KEY, data.deviceId);
    if (data.profileId) localStorage.setItem(PROFILE_ID_KEY, data.profileId);
    if (data.deviceSecret) localStorage.setItem(DEVICE_SECRET_KEY, data.deviceSecret);

    return {
      deviceId: data.deviceId as string,
      profileId: data.profileId as string,
    };
  })().finally(() => {
    sessionInitPromise = null;
  });

  return sessionInitPromise;
}

/**
 * Loads full dashboard in one authenticated round-trip when already upgraded,
 * or performs silent upgrade first for legacy devices.
 */
export async function loadDashboard(): Promise<DashboardResponse> {
  const hasSecret = Boolean(
    localStorage.getItem(DEVICE_ID_KEY) && localStorage.getItem(DEVICE_SECRET_KEY)
  );

  if (hasSecret) {
    const fastRes = await apiFetch("/api/dashboard", { method: "GET" });
    if (fastRes.ok) {
      const json = (await fastRes.json()) as DashboardResponse;
      if (json.profileId) localStorage.setItem(PROFILE_ID_KEY, json.profileId);
      return json;
    }
    if (fastRes.status !== 401) {
      const errJson = await fastRes.json().catch(() => ({}));
      throw new Error(errJson?.error ?? "Failed to load grade data");
    }
  }

  await ensureSession();
  const res = await apiFetch("/api/dashboard", { method: "GET" });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error ?? "Failed to load grade data");
  }
  if (json.profileId) localStorage.setItem(PROFILE_ID_KEY, json.profileId);
  return json as DashboardResponse;
}

export async function saveSubjectMarks(
  subjectCode: string,
  patch: Partial<Marks>,
  keepalive = false
): Promise<void> {
  const res = await apiFetch(`/api/marks/${encodeURIComponent(subjectCode)}`, {
    method: "PUT",
    body: JSON.stringify(patch),
    keepalive,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new ApiError(res.status, err?.error ?? "Failed to save marks");
  }
}

export async function saveExtraMark(
  type: "mentoring" | "aim",
  marks: number | null,
  keepalive = false
): Promise<void> {
  const res = await apiFetch(`/api/extra-marks/${encodeURIComponent(type)}`, {
    method: "PUT",
    body: JSON.stringify({ marks }),
    keepalive,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new ApiError(res.status, err?.error ?? "Failed to save extra marks");
  }
}

export async function updateProfileDetails(payload: {
  name?: string | null;
  reg_no?: string | null;
  recoveryPin?: string;
}): Promise<{ hasRecoveryPin?: boolean }> {
  const res = await apiFetch("/api/profile", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? "Failed to save profile");
  }
  return data;
}

/** Generates a 6-digit sync code for this device's profile. */
export async function createSyncCode(): Promise<string> {
  const res = await apiFetch("/api/sync/create", { method: "POST" });
  const data = await res.json();
  if (!res.ok || !data?.code) {
    throw new Error(data?.error ?? "Failed to create sync code");
  }
  return data.code as string;
}

/** Redeems a 6-digit code, linking this device to the target profile. */
export async function redeemSyncCode(code: string): Promise<string> {
  const res = await apiFetch("/api/sync/redeem", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
  const data = await res.json();
  if (!res.ok || !data?.profileId) {
    throw new Error(data?.error ?? "Invalid or expired code");
  }
  clearPendingDrafts();
  localStorage.setItem(PROFILE_ID_KEY, data.profileId);
  if (data.deviceSecret) localStorage.setItem(DEVICE_SECRET_KEY, data.deviceSecret);
  localStorage.setItem(RECOVERY_DONE_KEY, "true");
  return data.profileId as string;
}

export async function generateBackupRecoveryKey(): Promise<string> {
  const res = await apiFetch("/api/session/recovery-key", { method: "POST" });
  const data = await res.json();
  if (!res.ok || !data?.recoveryKey) {
    throw new Error(data?.error ?? "Failed to generate recovery key");
  }
  return data.recoveryKey as string;
}

export async function recoverAccount(
  payload:
    | { mode: "key"; recoveryKey: string }
    | { mode: "pin"; regNo: string; pin: string }
): Promise<{ profileName: string | null }> {
  const res = await apiFetch("/api/recover", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? "Recovery failed");
  }
  clearPendingDrafts();
  if (data.deviceId) localStorage.setItem(DEVICE_ID_KEY, data.deviceId);
  if (data.profileId) localStorage.setItem(PROFILE_ID_KEY, data.profileId);
  if (data.deviceSecret) localStorage.setItem(DEVICE_SECRET_KEY, data.deviceSecret);
  localStorage.setItem(RECOVERY_DONE_KEY, "true");
  return { profileName: (data.profileName as string | null) ?? null };
}
