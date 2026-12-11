import { EMPTY_MARKS, Marks, Subject } from "@/types";
import { createEmptyExtraMarksMap, ExtraKey, isExtraKey } from "@/lib/extraMarks";

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isSafeRecordKey(key: string): boolean {
  return Boolean(key) && !FORBIDDEN_RECORD_KEYS.has(key);
}

export function safeJsonParse<T = unknown>(raw: string): T | null {
  try {
    return JSON.parse(raw, (key, value) =>
      FORBIDDEN_RECORD_KEYS.has(key) ? undefined : value
    ) as T;
  } catch {
    return null;
  }
}

export const DEVICE_ID_KEY = "mba-tracker:device-id";
export const PROFILE_ID_KEY = "mba-tracker:profile-id";
export const DEVICE_SECRET_KEY = "mba-tracker:device-secret";
export const RECOVERY_DONE_KEY = "mba-tracker:recovery-done";
export const PENDING_MARKS_KEY = "mba-tracker:pending-marks";
export const PENDING_EXTRA_KEY = "mba-tracker:pending-extra";
export const PIN_NUDGE_DISMISSED_KEY = "mba-tracker:pin-nudge-dismissed";
export const DASHBOARD_CACHE_KEY = "mba-tracker:dashboard-cache";
export const PROFILE_DRAFT_KEY = "mba-tracker:profile-draft";
export const PROFILE_PROMPT_DISMISSED_KEY = "mba-tracker:profile-prompt-dismissed";
export const OPEN_SUBJECTS_KEY = "mba-tracker:open-subjects";

export interface CachedDashboardSnapshot {
  data: DashboardResponse;
  cachedAt: number;
}

export function clearPendingDrafts(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(PENDING_MARKS_KEY);
  localStorage.removeItem(PENDING_EXTRA_KEY);
}

export function clearProfileCaches(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(DASHBOARD_CACHE_KEY);
  localStorage.removeItem(PROFILE_DRAFT_KEY);
  localStorage.removeItem(OPEN_SUBJECTS_KEY);
}

export function clearLocalSession(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(DEVICE_ID_KEY);
  localStorage.removeItem(PROFILE_ID_KEY);
  localStorage.removeItem(DEVICE_SECRET_KEY);
  localStorage.removeItem(RECOVERY_DONE_KEY);
  localStorage.removeItem(PIN_NUDGE_DISMISSED_KEY);
  localStorage.removeItem(PROFILE_PROMPT_DISMISSED_KEY);
  clearPendingDrafts();
  clearProfileCaches();
}

export function readDashboardCache(): CachedDashboardSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(DASHBOARD_CACHE_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse<Partial<CachedDashboardSnapshot>>(raw);
    if (!parsed?.data || !Array.isArray(parsed.data.subjects) || !parsed.data.profileId) {
      return null;
    }
    return {
      data: parsed.data,
      cachedAt: typeof parsed.cachedAt === "number" ? parsed.cachedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function writeDashboardCache(data: DashboardResponse): void {
  if (typeof window === "undefined") return;
  try {
    const snapshot: CachedDashboardSnapshot = { data, cachedAt: Date.now() };
    localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    /* ignore storage quota errors */
  }
}

export function reconcileDashboardData(
  dashboard: Pick<DashboardResponse, "subjects" | "marks" | "extraMarks">,
  pendingMarks: Record<string, Partial<Marks>>,
  pendingExtra: Record<string, number | null | undefined>,
  fallbackSubjects: Subject[] = []
): {
  subjects: Subject[];
  marksMap: Record<string, Partial<Marks>>;
  extraMap: Record<string, number | null>;
} {
  const subjects = dashboard.subjects.length ? dashboard.subjects : fallbackSubjects;
  const marksMap: Record<string, Partial<Marks>> = {};
  subjects.forEach((s) => {
    if (isSafeRecordKey(s.code)) {
      marksMap[s.code] = { ...EMPTY_MARKS };
    }
  });
  dashboard.marks.forEach((m) => {
    if (isSafeRecordKey(m.subject_code)) {
      marksMap[m.subject_code] = { ...EMPTY_MARKS, ...m };
    }
  });
  for (const [code, patch] of Object.entries(pendingMarks)) {
    if (!isSafeRecordKey(code)) continue;
    if (patch && Object.keys(patch).length > 0) {
      marksMap[code] = { ...EMPTY_MARKS, ...marksMap[code], ...patch };
    }
  }

  const extraMap: Record<string, number | null> = createEmptyExtraMarksMap();
  dashboard.extraMarks.forEach((r) => {
    if (isSafeRecordKey(r.type) && isExtraKey(r.type)) {
      extraMap[r.type] = r.marks;
    }
  });
  for (const [k, v] of Object.entries(pendingExtra)) {
    if (!isSafeRecordKey(k) || !isExtraKey(k)) continue;
    extraMap[k] = v ?? null;
  }

  return { subjects, marksMap, extraMap };
}

export function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "TimeoutError") return true;
    const msg = err.message.toLowerCase();
    return (
      msg.includes("failed to fetch") ||
      msg.includes("load failed") ||
      msg.includes("networkerror") ||
      msg.includes("network request failed") ||
      msg.includes("fetch failed") ||
      msg.includes("err_internet_disconnected") ||
      msg.includes("timed out")
    );
  }
  return false;
}

export function isAuthRejectionError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

export function formatUserError(err: unknown, fallback = "Something went wrong. Try again."): string {
  if (err instanceof ApiError) {
    return err.message || fallback;
  }
  if (isNetworkError(err)) {
    if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
      return "Connection timed out. Check your internet and try again.";
    }
    return "No internet connection. Check your network and try again.";
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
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

export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 12000
): Promise<Response> {
  const shouldTimeout = !init.keepalive && !init.signal && timeoutMs > 0;
  const controller = shouldTimeout ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    return await fetch(input, {
      cache: init.cache ?? "no-store",
      ...init,
      signal: init.signal ?? controller?.signal,
      credentials: init.credentials ?? "include",
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function apiFetch(
  input: string,
  init: RequestInit = {},
  timeoutMs = 12000
): Promise<Response> {
  const headers = new Headers(init.headers);
  const authHeaders = getAuthHeaders();
  for (const [k, v] of Object.entries(authHeaders)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetchWithTimeout(input, { ...init, headers }, timeoutMs);
}

async function parseJsonSafe(res: Response): Promise<any> {
  return res.json().catch(() => null);
}

async function putWithKeepalive(
  url: string,
  payload: unknown,
  fallbackError: string,
  keepalive: boolean
): Promise<void> {
  const res = await apiFetch(url, {
    method: "PUT",
    body: JSON.stringify(payload),
    keepalive,
  });
  if (!res.ok) {
    const err = await parseJsonSafe(res);
    throw new ApiError(res.status, err?.error ?? fallbackError);
  }
}

async function requestJsonOrThrow<T>(
  url: string,
  fallbackError: string,
  payload?: unknown,
  method = "POST"
): Promise<T> {
  const res = await apiFetch(url, {
    method,
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new ApiError(res.status, data?.error ?? fallbackError);
  }
  return (data ?? {}) as T;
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

    const data = await parseJsonSafe(res);
    if (!res.ok || !data) {
      throw new ApiError(res.status, data?.error ?? "Failed to initialize device session");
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
      const errJson = await parseJsonSafe(fastRes);
      throw new ApiError(fastRes.status, errJson?.error ?? "Failed to load grade data");
    }
  }

  await ensureSession();
  const res = await apiFetch("/api/dashboard", { method: "GET" });
  const json = await parseJsonSafe(res);
  if (!res.ok || !json) {
    throw new ApiError(res.status, json?.error ?? "Failed to load grade data");
  }
  if (json.profileId) localStorage.setItem(PROFILE_ID_KEY, json.profileId);
  return json as DashboardResponse;
}

export async function saveSubjectMarks(
  subjectCode: string,
  patch: Partial<Marks>,
  keepalive = false
): Promise<void> {
  await putWithKeepalive(
    `/api/marks/${encodeURIComponent(subjectCode)}`,
    patch,
    "Failed to save marks",
    keepalive
  );
}

export async function saveExtraMark(
  type: ExtraKey,
  marks: number | null,
  keepalive = false
): Promise<void> {
  await putWithKeepalive(
    `/api/extra-marks/${encodeURIComponent(type)}`,
    { marks },
    "Failed to save extra marks",
    keepalive
  );
}

export async function updateProfileDetails(payload: {
  name?: string | null;
  reg_no?: string | null;
  recoveryPin?: string;
}): Promise<{ hasRecoveryPin?: boolean }> {
  return requestJsonOrThrow<{ hasRecoveryPin?: boolean }>(
    "/api/profile",
    "Failed to save profile",
    payload,
    "PATCH"
  );
}

/** Generates a 6-digit sync code for this device's profile. */
export async function createSyncCode(): Promise<string> {
  const data = await requestJsonOrThrow<{ code?: string }>(
    "/api/sync/create",
    "Failed to create sync code"
  );
  if (!data.code) {
    throw new ApiError(500, "Failed to create sync code");
  }
  return data.code;
}

/** Redeems a 6-digit code, linking this device to the target profile. */
export async function redeemSyncCode(code: string): Promise<string> {
  const res = await apiFetch("/api/sync/redeem", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok || !data?.profileId) {
    throw new ApiError(res.status, data?.error ?? "Invalid or expired code");
  }
  clearPendingDrafts();
  clearProfileCaches();
  localStorage.setItem(PROFILE_ID_KEY, data.profileId);
  if (data.deviceSecret) localStorage.setItem(DEVICE_SECRET_KEY, data.deviceSecret);
  localStorage.setItem(RECOVERY_DONE_KEY, "true");
  return data.profileId as string;
}

export async function generateBackupRecoveryKey(): Promise<string> {
  const data = await requestJsonOrThrow<{ recoveryKey?: string }>(
    "/api/session/recovery-key",
    "Failed to generate recovery key"
  );
  if (!data.recoveryKey) {
    throw new ApiError(500, "Failed to generate recovery key");
  }
  return data.recoveryKey;
}

export async function recoverAccount(
  payload:
    | { mode: "key"; recoveryKey: string }
    | { mode: "pin"; regNo: string; pin: string }
): Promise<{ profileName: string | null }> {
  const data = await requestJsonOrThrow<{
    deviceId?: string;
    profileId?: string;
    deviceSecret?: string;
    profileName?: string | null;
  }>("/api/recover", "Recovery failed", payload);
  clearPendingDrafts();
  clearProfileCaches();
  if (data.deviceId) localStorage.setItem(DEVICE_ID_KEY, data.deviceId);
  if (data.profileId) localStorage.setItem(PROFILE_ID_KEY, data.profileId);
  if (data.deviceSecret) localStorage.setItem(DEVICE_SECRET_KEY, data.deviceSecret);
  localStorage.setItem(RECOVERY_DONE_KEY, "true");
  return { profileName: data.profileName ?? null };
}
