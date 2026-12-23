import {
  EMPTY_MARKS,
  Marks,
  Subject,
  SubjectComponent,
  SupportCategory,
  SupportConfigResponse,
} from "@/types";
import { createEmptyExtraMarksMap, ExtraKey, isExtraKey } from "@/lib/extraMarks";

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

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
export const PENDING_OWNER_KEY = "mba-tracker:pending-owner";
export const PIN_NUDGE_DISMISSED_KEY = "mba-tracker:pin-nudge-dismissed";
export const GOOGLE_NUDGE_DISMISSED_KEY = "mba-tracker:google-nudge-dismissed";
export const DASHBOARD_CACHE_KEY = "mba-tracker:dashboard-cache";
export const PROFILE_DRAFT_KEY = "mba-tracker:profile-draft";
export const PROFILE_PROMPT_DISMISSED_KEY = "mba-tracker:profile-prompt-dismissed";
export const OPEN_SUBJECTS_KEY = "mba-tracker:open-subjects";
export const TRIMESTER_STORAGE_KEY = "mba-tracker:trimester";
export const SOUND_ENABLED_STORAGE_KEY = "mba-tracker:sound-enabled";
export const PENDING_SESSION_RESET_KEY = "mba-tracker:pending-session-reset";

export interface CachedDashboardSnapshot {
  data: DashboardResponse;
  cachedAt: number;
}

export function clearPendingDrafts(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(PENDING_MARKS_KEY);
  localStorage.removeItem(PENDING_EXTRA_KEY);
  localStorage.removeItem(PENDING_OWNER_KEY);
}

export function clearProfileCaches(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(DASHBOARD_CACHE_KEY);
  localStorage.removeItem(PROFILE_DRAFT_KEY);
  localStorage.removeItem(OPEN_SUBJECTS_KEY);
}

export function clearRevokedDeviceSession(err: unknown): boolean {
  if (
    err instanceof ApiError &&
    err.status === 403 &&
    err.message.toLowerCase().includes("revoked")
  ) {
    clearProfileCaches();
    if (typeof window !== "undefined") {
      localStorage.removeItem(DEVICE_SECRET_KEY);
    }
    return true;
  }
  return false;
}

export function clearLocalSession(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(DEVICE_ID_KEY);
  localStorage.removeItem(PROFILE_ID_KEY);
  localStorage.removeItem(DEVICE_SECRET_KEY);
  localStorage.removeItem(RECOVERY_DONE_KEY);
  localStorage.removeItem(PIN_NUDGE_DISMISSED_KEY);
  localStorage.removeItem(GOOGLE_NUDGE_DISMISSED_KEY);
  localStorage.removeItem(PROFILE_PROMPT_DISMISSED_KEY);
  localStorage.removeItem(TRIMESTER_STORAGE_KEY);
  localStorage.removeItem(SOUND_ENABLED_STORAGE_KEY);
  try {
    sessionStorage.removeItem("mba-tracker:chunk-reload-attempted");
  } catch {
    /* ignore sessionStorage access errors */
  }
  clearPendingDrafts();
  clearProfileCaches();
}

/**
 * Clears both local storage caches and the HttpOnly session cookie on the server.
 */
export async function resetBrowserSession(): Promise<void> {
  if (typeof window === "undefined") return;
  let serverResetOk = false;
  try {
    const res = await apiFetch(
      "/api/session/reset",
      { method: "POST", body: "{}" },
      4000
    );
    serverResetOk = res.ok;
  } catch {
    serverResetOk = false;
  }
  clearLocalSession();
  try {
    if (serverResetOk) {
      localStorage.removeItem(PENDING_SESSION_RESET_KEY);
    } else {
      localStorage.setItem(PENDING_SESSION_RESET_KEY, "1");
    }
  } catch {
    /* ignore storage quota errors */
  }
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
    const safeSubjects = parsed.data.subjects
      .filter(
        (s): s is Subject =>
          Boolean(s) && typeof s === "object" && !Array.isArray(s) && typeof s.code === "string"
      )
      .map((s) => ({
        ...s,
        color_hex:
          typeof s.color_hex === "string" && SAFE_HEX_COLOR_RE.test(s.color_hex)
            ? s.color_hex
            : undefined,
        split_up: Array.isArray(s.split_up) ? s.split_up : undefined,
      }));
    const safeMarks = Array.isArray(parsed.data.marks)
      ? parsed.data.marks.filter(
          (m): m is Marks =>
            Boolean(m) && typeof m === "object" && !Array.isArray(m) && typeof m.subject_code === "string"
        )
      : [];
    const safeExtraMarks = Array.isArray(parsed.data.extraMarks)
      ? parsed.data.extraMarks.filter(
          (e): e is { type: ExtraKey; marks: number | null } =>
            Boolean(e) && typeof e === "object" && !Array.isArray(e) && typeof e.type === "string"
        )
      : [];
    const storedProfileId = localStorage.getItem(PROFILE_ID_KEY);
    if (storedProfileId && parsed.data.profileId !== storedProfileId) {
      return null;
    }
    const normalizedData: DashboardResponse = {
      ...parsed.data,
      googleAuthEnabled: Boolean(parsed.data.googleAuthEnabled),
      googleAuthProvider:
        parsed.data.googleAuthProvider === "firebase" ||
        parsed.data.googleAuthProvider === "oauth" ||
        parsed.data.googleAuthProvider === "disabled"
          ? parsed.data.googleAuthProvider
          : undefined,
      subjects: safeSubjects,
      marks: safeMarks,
      extraMarks: safeExtraMarks,
      profile: {
        name: parsed.data.profile?.name ?? null,
        reg_no: parsed.data.profile?.reg_no ?? null,
        hasRecoveryPin: Boolean(parsed.data.profile?.hasRecoveryPin),
        hasRecoveryKey: Boolean(parsed.data.profile?.hasRecoveryKey),
        googleLinked: Boolean(parsed.data.profile?.googleLinked),
        googleEmail: typeof parsed.data.profile?.googleEmail === "string" ? parsed.data.profile.googleEmail : null,
      },
    };
    return {
      data: normalizedData,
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

function sanitizeCustomMarks(
  raw: Record<string, number | null> | undefined | null
): Record<string, number | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!isSafeRecordKey(k)) continue;
    if (v === null || (typeof v === "number" && Number.isFinite(v))) {
      out[k] = v;
    }
  }
  return out;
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
  const rawSubjects =
    Array.isArray(dashboard.subjects) && dashboard.subjects.length > 0
      ? dashboard.subjects
      : fallbackSubjects;
  const subjects: Subject[] = rawSubjects.map((s) => ({
    ...s,
    split_up: Array.isArray(s.split_up) ? s.split_up : undefined,
    color_hex: typeof s.color_hex === "string" ? s.color_hex : s.color_hex ?? undefined,
  }));

  const marksMap: Record<string, Partial<Marks>> = {};
  subjects.forEach((s) => {
    if (isSafeRecordKey(s.code)) {
      marksMap[s.code] = { ...EMPTY_MARKS, custom_marks: {} };
    }
  });
  (Array.isArray(dashboard.marks) ? dashboard.marks : []).forEach((m) => {
    if (isSafeRecordKey(m.subject_code)) {
      marksMap[m.subject_code] = {
        ...EMPTY_MARKS,
        ...m,
        custom_marks: sanitizeCustomMarks(m.custom_marks),
      };
    }
  });
  for (const [code, patch] of Object.entries(pendingMarks)) {
    if (!isSafeRecordKey(code)) continue;
    if (patch && Object.keys(patch).length > 0) {
      const existingCustom = sanitizeCustomMarks(marksMap[code]?.custom_marks);
      const patchCustom = sanitizeCustomMarks(patch.custom_marks);
      const mergedCustom =
        Object.keys(existingCustom).length > 0 || Object.keys(patchCustom).length > 0
          ? { ...existingCustom, ...patchCustom }
          : {};
      marksMap[code] = {
        ...EMPTY_MARKS,
        ...marksMap[code],
        ...patch,
        custom_marks: mergedCustom,
      };
    }
  }

  const extraMap: Record<string, number | null> = createEmptyExtraMarksMap();
  (Array.isArray(dashboard.extraMarks) ? dashboard.extraMarks : []).forEach((r) => {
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
  if (process.env.NODE_ENV !== "production" && err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

export class ApiError extends Error {
  status: number;
  data?: unknown;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export interface DashboardResponse {
  deviceId: string;
  profileId: string;
  googleAuthEnabled?: boolean;
  googleAuthProvider?: "firebase" | "oauth" | "disabled";
  subjects: Subject[];
  marks: Marks[];
  extraMarks: { type: string; marks: number | null; updated_at?: string }[];
  profile: {
    name: string | null;
    reg_no: string | null;
    hasRecoveryPin: boolean;
    hasRecoveryKey: boolean;
    googleLinked?: boolean;
    googleEmail?: string | null;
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

async function putWithKeepalive<T = unknown>(
  url: string,
  payload: unknown,
  fallbackError: string,
  keepalive: boolean,
  extraHeaders?: Record<string, string>
): Promise<T | null> {
  const res = await apiFetch(url, {
    method: "PUT",
    body: JSON.stringify(payload),
    keepalive,
    ...(extraHeaders ? { headers: extraHeaders } : {}),
  });
  if (!res.ok) {
    const err = await parseJsonSafe(res);
    throw new ApiError(res.status, err?.error ?? fallbackError, err);
  }
  if (keepalive) return null;
  return (await parseJsonSafe(res)) as T | null;
}

function getExpectedProfileHeaders(): Record<string, string> | undefined {
  if (typeof window === "undefined") return undefined;
  const pid = localStorage.getItem(PROFILE_ID_KEY)?.trim();
  return pid ? { "x-expected-profile-id": pid } : undefined;
}

async function requestJsonOrThrow<T>(
  url: string,
  fallbackError: string,
  payload?: unknown,
  method = "POST",
  extraHeaders?: Record<string, string>
): Promise<T> {
  const res = await apiFetch(url, {
    method,
    ...(extraHeaders ? { headers: extraHeaders } : {}),
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new ApiError(res.status, data?.error ?? fallbackError, data);
  }
  return (data ?? {}) as T;
}

interface BootPrefetchEntry {
  mode: "dashboard" | "init";
  promise: Promise<Response | null>;
}

declare global {
  interface Window {
    __MBA_BOOT_PREFETCH__?: BootPrefetchEntry;
  }
}

function consumeBootPrefetch(mode: "dashboard" | "init"): Promise<Response | null> | null {
  if (typeof window === "undefined") return null;
  const entry = window.__MBA_BOOT_PREFETCH__;
  if (!entry || entry.mode !== mode) return null;
  delete window.__MBA_BOOT_PREFETCH__;
  return entry.promise;
}

let sessionInitPromise: Promise<{
  deviceId: string;
  profileId: string;
  dashboard?: DashboardResponse;
}> | null = null;

/**
 * Initializes or silently upgrades this browser's device session.
 * Optionally bundles the dashboard payload on first init to avoid a 2-RTT cold start.
 */
export async function ensureSession(options?: {
  includeDashboard?: boolean;
}): Promise<{
  deviceId: string;
  profileId: string;
  dashboard?: DashboardResponse;
}> {
  if (sessionInitPromise) return sessionInitPromise;

  const includeDashboard = Boolean(options?.includeDashboard);
  sessionInitPromise = (async () => {
    let pendingResetPending = false;
    try {
      pendingResetPending = localStorage.getItem(PENDING_SESSION_RESET_KEY) === "1";
      if (pendingResetPending) {
        const resetRes = await apiFetch(
          "/api/session/reset",
          { method: "POST", body: "{}" },
          4000
        );
        if (resetRes.ok) {
          localStorage.removeItem(PENDING_SESSION_RESET_KEY);
        }
      }
    } catch {
      /* continue with init; existing unlinked keys already cleared */
    }

    const prevProfileId = localStorage.getItem(PROFILE_ID_KEY);
    const legacyDeviceId = localStorage.getItem(DEVICE_ID_KEY) ?? undefined;
    const initialSecret = localStorage.getItem(DEVICE_SECRET_KEY) ?? undefined;

    const makeBody = (secret?: string) => {
      const payload: Record<string, unknown> = {};
      if (legacyDeviceId) payload.legacyDeviceId = legacyDeviceId;
      if (secret) payload.deviceSecret = secret;
      if (includeDashboard) payload.includeDashboard = true;
      return JSON.stringify(payload);
    };

    const prefetchedInitPromise =
      includeDashboard && !pendingResetPending && !legacyDeviceId && !initialSecret
        ? consumeBootPrefetch("init")
        : null;
    const prefetchedRes = prefetchedInitPromise ? await prefetchedInitPromise : null;

    let res =
      prefetchedRes ??
      (await apiFetch("/api/session/init", {
        method: "POST",
        body: makeBody(initialSecret),
      }));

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

    if (data.status === "created" && prevProfileId && data.profileId && prevProfileId !== data.profileId) {
      clearPendingDrafts();
      clearProfileCaches();
    }

    if (legacyDeviceId && data.deviceId && data.deviceId !== legacyDeviceId && !data.deviceSecret) {
      localStorage.removeItem(DEVICE_SECRET_KEY);
    }
    if (data.deviceSecret) localStorage.setItem(DEVICE_SECRET_KEY, data.deviceSecret);
    if (data.deviceId) localStorage.setItem(DEVICE_ID_KEY, data.deviceId);
    if (data.profileId) localStorage.setItem(PROFILE_ID_KEY, data.profileId);

    return {
      deviceId: data.deviceId as string,
      profileId: data.profileId as string,
      ...(data.dashboard ? { dashboard: data.dashboard as DashboardResponse } : {}),
    };
  })().finally(() => {
    sessionInitPromise = null;
  });

  return sessionInitPromise;
}

/**
 * Loads full dashboard in 1 HTTP RTT via `/api/dashboard` (or single-RTT
 * `/api/session/init?includeDashboard=1` on fresh browsers / missing session).
 */
export async function loadDashboard(): Promise<DashboardResponse> {
  const hasKnownSessionHint = Boolean(
    localStorage.getItem(DEVICE_ID_KEY) || localStorage.getItem(PROFILE_ID_KEY)
  );

  if (hasKnownSessionHint) {
    const prefetchedDashPromise = consumeBootPrefetch("dashboard");
    const prefetchedDash = prefetchedDashPromise ? await prefetchedDashPromise : null;
    const fastRes = prefetchedDash ?? (await apiFetch("/api/dashboard", { method: "GET" }));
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

  const session = await ensureSession({ includeDashboard: true });
  if (session.dashboard) {
    if (session.dashboard.profileId) {
      localStorage.setItem(PROFILE_ID_KEY, session.dashboard.profileId);
    }
    return session.dashboard;
  }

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
  keepalive = false,
  baseUpdatedAt?: string | null,
  expectedProfileId?: string | null
): Promise<{ marks?: Marks; updatedAt?: string } | void> {
  const payload =
    baseUpdatedAt && !keepalive
      ? { ...patch, baseUpdatedAt }
      : patch;
  const extraHeaders = expectedProfileId
    ? { "x-expected-profile-id": expectedProfileId }
    : undefined;
  const res = await putWithKeepalive<{ ok?: boolean; marks?: Marks; updatedAt?: string }>(
    `/api/marks/${encodeURIComponent(subjectCode)}`,
    payload,
    "Failed to save marks",
    keepalive,
    extraHeaders
  );
  if (res && (res.marks || res.updatedAt)) {
    return { marks: res.marks, updatedAt: res.updatedAt };
  }
}

export async function saveExtraMark(
  type: ExtraKey,
  marks: number | null,
  keepalive = false,
  baseUpdatedAt?: string | null,
  expectedProfileId?: string | null
): Promise<{ updatedAt?: string } | void> {
  const payload =
    baseUpdatedAt && !keepalive
      ? { marks, baseUpdatedAt }
      : { marks };
  const extraHeaders = expectedProfileId
    ? { "x-expected-profile-id": expectedProfileId }
    : undefined;
  const res = await putWithKeepalive<{ ok?: boolean; updatedAt?: string }>(
    `/api/extra-marks/${encodeURIComponent(type)}`,
    payload,
    "Failed to save extra marks",
    keepalive,
    extraHeaders
  );
  if (res && res.updatedAt) {
    return { updatedAt: res.updatedAt };
  }
}

export interface GoogleMergePreviewSummary {
  name: string | null;
  regNo: string | null;
  subjectMarksCount: number;
  extraMarksCount: number;
  customSubjectsCount: number;
  hasCustomSubjects: boolean;
}

export interface GoogleMergePreviewResponse {
  ok: true;
  googleEmail: string | null;
  googleName: string | null;
  preview: {
    source: GoogleMergePreviewSummary;
    target: GoogleMergePreviewSummary;
    collisions: number;
  };
}

/** Cookie-only fetch that intentionally omits stale localStorage x-device-* headers. */
async function cookieOnlyPost<T>(
  url: string,
  fallbackError: string,
  payload?: unknown
): Promise<T> {
  const headers = new Headers();
  if (payload !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers,
      credentials: "include",
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    },
    12000
  );
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new ApiError(res.status, data?.error ?? fallbackError, data);
  }
  return (data ?? {}) as T;
}

function applyAuthenticatedCredentials(
  data: { deviceId?: string; profileId?: string; deviceSecret?: string; dashboard?: DashboardResponse },
  options?: { alwaysClear?: boolean; alwaysBroadcast?: boolean }
): boolean {
  const prevProfileId = localStorage.getItem(PROFILE_ID_KEY);
  const pendingOwner = localStorage.getItem(PENDING_OWNER_KEY);
  const profileChanged = Boolean(
    data.profileId &&
      ((prevProfileId && prevProfileId !== data.profileId) ||
        (pendingOwner && pendingOwner !== data.profileId))
  );
  localStorage.removeItem(PENDING_SESSION_RESET_KEY);
  if (profileChanged || options?.alwaysClear) {
    clearPendingDrafts();
    clearProfileCaches();
  }
  // Write secret first so cross-tab storage listeners on DEVICE_ID_KEY/PROFILE_ID_KEY never pair new ID with old secret
  if (data.deviceSecret) localStorage.setItem(DEVICE_SECRET_KEY, data.deviceSecret);
  if (data.deviceId) localStorage.setItem(DEVICE_ID_KEY, data.deviceId);
  if (data.profileId) localStorage.setItem(PROFILE_ID_KEY, data.profileId);
  if (data.dashboard) writeDashboardCache(data.dashboard);
  if ((profileChanged || options?.alwaysBroadcast) && typeof BroadcastChannel !== "undefined") {
    try {
      const bc = new BroadcastChannel("mba-tracker-sync");
      bc.postMessage({ type: "profile-changed", profileId: data.profileId });
      bc.close();
    } catch {
      /* ignore BroadcastChannel errors */
    }
  }
  return profileChanged;
}

export type FirebaseExchangeResult =
  | {
      outcome: "linked" | "signed_in";
      deviceId: string;
      profileId: string;
      dashboard?: DashboardResponse;
      profileChanged: boolean;
    }
  | {
      outcome: "conflict";
    };

export async function exchangeFirebaseGoogleToken(
  idToken: string
): Promise<FirebaseExchangeResult> {
  const data = await cookieOnlyPost<{
    ok: true;
    outcome: "linked" | "signed_in" | "conflict";
    deviceId?: string;
    profileId?: string;
    deviceSecret?: string;
    dashboard?: DashboardResponse;
  }>("/api/auth/google/firebase", "Could not finish Google sign-in", { idToken });

  if (data.outcome === "conflict") {
    return { outcome: "conflict" };
  }

  const profileChanged = applyAuthenticatedCredentials(data);
  return {
    outcome: data.outcome,
    deviceId: data.deviceId ?? "",
    profileId: data.profileId ?? "",
    dashboard: data.dashboard,
    profileChanged,
  };
}

export async function completeGoogleAuth(): Promise<{
  deviceId: string;
  profileId: string;
  dashboard: DashboardResponse;
  profileChanged: boolean;
}> {
  const data = await cookieOnlyPost<{
    ok: true;
    deviceId: string;
    profileId: string;
    deviceSecret: string;
    dashboard: DashboardResponse;
  }>("/api/auth/google/complete", "Could not finish Google sign-in");
  const profileChanged = applyAuthenticatedCredentials(data);
  return {
    deviceId: data.deviceId,
    profileId: data.profileId,
    dashboard: data.dashboard,
    profileChanged,
  };
}

export async function previewGoogleMerge(): Promise<GoogleMergePreviewResponse> {
  return cookieOnlyPost<GoogleMergePreviewResponse>(
    "/api/auth/google/preview",
    "Could not load account comparison"
  );
}

export async function resolveGoogleConflict(
  choice: "merge" | "use_cloud"
): Promise<{
  deviceId: string;
  profileId: string;
  dashboard?: DashboardResponse;
  profileChanged: boolean;
}> {
  const data = await cookieOnlyPost<{
    ok: true;
    choice: "merge" | "use_cloud";
    deviceId: string;
    profileId: string;
    deviceSecret: string;
    dashboard?: DashboardResponse;
  }>("/api/auth/google/resolve", "Could not complete account sync", { choice });
  const profileChanged = applyAuthenticatedCredentials(data);
  return {
    deviceId: data.deviceId,
    profileId: data.profileId,
    dashboard: data.dashboard,
    profileChanged,
  };
}

export async function unlinkGoogleAccount(): Promise<void> {
  await cookieOnlyPost<{ ok: true }>(
    "/api/auth/google/unlink",
    "Failed to unlink Google account",
    {}
  );
}

export interface ActiveDeviceSummary {
  idTag: string;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  isCurrent: boolean;
}

export async function listActiveDevices(): Promise<{
  activeCount: number;
  otherCount: number;
  devices: ActiveDeviceSummary[];
}> {
  return requestJsonOrThrow<{
    activeCount: number;
    otherCount: number;
    devices: ActiveDeviceSummary[];
  }>("/api/devices", "Failed to load active devices", undefined, "GET", getExpectedProfileHeaders());
}

export async function revokeOtherDevices(): Promise<{ ok: true; revokedCount: number }> {
  return cookieOnlyPost<{ ok: true; revokedCount: number }>(
    "/api/devices/revoke-others",
    "Failed to sign out other devices",
    {}
  );
}

export function formatGoogleAuthError(reason: string | null | undefined): string {
  switch (reason) {
    case "disabled":
      return "Google sign-in is not enabled on this deployment.";
    case "cancelled":
      return "Google sign-in was cancelled. Your browser data is unchanged.";
    case "popup_blocked":
      return "Browser blocked the sign-in popup. Allow popups for this site and try again.";
    case "unauthorized_domain":
      return "This domain isn't authorized for Google sign-in yet. Add it in Firebase Console → Authentication → Settings → Authorized domains.";
    case "expired":
      return "Sign-in session expired. Please try again — your marks are safe.";
    case "invalid_state":
      return "Security check failed for Google sign-in. Please try again.";
    case "no_session":
      return "Browser session wasn't ready yet. Wait a moment and try again.";
    case "already_linked_other":
      return "This profile is already linked to another Google account. Unlink it first.";
    case "token_invalid":
      return "Could not verify your Google account. Make sure your email is verified and try again.";
    case "rate_limited":
      return "Too many sign-in attempts. Please wait a few minutes.";
    case "provider_error":
      return "Google couldn't complete sign-in right now. Your browser data is unchanged.";
    default:
      return "Google sign-in failed. Your current browser marks are unchanged.";
  }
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
    "PATCH",
    getExpectedProfileHeaders()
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
  applyAuthenticatedCredentials(
    {
      deviceId: data.deviceId,
      profileId: data.profileId,
      deviceSecret: data.deviceSecret,
    },
    { alwaysClear: true, alwaysBroadcast: true }
  );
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
  applyAuthenticatedCredentials(
    {
      deviceId: data.deviceId,
      profileId: data.profileId,
      deviceSecret: data.deviceSecret,
    },
    { alwaysClear: true, alwaysBroadcast: true }
  );
  localStorage.setItem(RECOVERY_DONE_KEY, "true");
  return { profileName: data.profileName ?? null };
}

export interface SubjectsListResponse {
  subjects: Subject[];
  isCustomized?: boolean;
}

export interface SubjectCreatePayload {
  code: string;
  short_name: string;
  full_name: string;
  trimester: number;
  color_hex?: string | null;
  split_up: SubjectComponent[];
  sort_order?: number;
}

export interface SubjectUpdatePayload {
  code?: string;
  short_name?: string;
  full_name?: string;
  trimester?: number;
  sort_order?: number;
  color_hex?: string | null;
  split_up?: SubjectComponent[];
  is_archived?: boolean;
}

export interface SubjectMutationResponse {
  ok: true;
  subject: Subject;
  subjects?: Subject[];
  renamedFrom?: string;
  renamedTo?: string;
}

export interface SubjectDeleteResponse {
  ok: true;
  archived?: boolean;
  deleted?: boolean;
  subjects?: Subject[];
}

export type SubjectsBulkPayload =
  | {
      action: "reorder";
      items: { code: string; trimester?: number; sort_order: number }[];
    }
  | { action: "reset" };

export interface SupportQueryCreatePayload {
  sender_name?: string | null;
  sender_email: string;
  reg_no?: string | null;
  category: SupportCategory;
  subject: string;
  message: string;
}

export interface SupportQuerySubmitResponse {
  ok: true;
  id: string;
  emailSent?: boolean;
}

export function updateCachedSubjectsAndPending(
  subjects: Subject[],
  renamedFrom?: string,
  renamedTo?: string,
  removedCode?: string
): void {
  if (typeof window === "undefined" || !Array.isArray(subjects)) return;

  const activeSubjects = subjects.filter((s) => !s.is_archived);
  const activeCodes = new Set(activeSubjects.map((s) => s.code));

  const cached = readDashboardCache();
  if (cached) {
    let nextMarks = [...cached.data.marks];
    if (renamedFrom && renamedTo && renamedFrom !== renamedTo) {
      const targetAlreadyExists = nextMarks.some((m) => m.subject_code === renamedTo);
      nextMarks = nextMarks
        .filter((m) => !(targetAlreadyExists && m.subject_code === renamedFrom))
        .map((m) =>
          m.subject_code === renamedFrom ? { ...m, subject_code: renamedTo } : m
        );
    }
    if (removedCode) {
      nextMarks = nextMarks.filter((m) => m.subject_code !== removedCode);
    }
    writeDashboardCache({
      ...cached.data,
      subjects: activeSubjects,
      marks: nextMarks,
    });
  }

  try {
    const rawOpen = localStorage.getItem(OPEN_SUBJECTS_KEY);
    if (rawOpen) {
      const parsedOpen = safeJsonParse<unknown>(rawOpen);
      if (Array.isArray(parsedOpen)) {
        const nextOpenSet = new Set<string>();
        for (const item of parsedOpen) {
          if (typeof item !== "string") continue;
          const mapped =
            renamedFrom && renamedTo && renamedFrom !== renamedTo && item === renamedFrom
              ? renamedTo
              : item;
          if (removedCode && mapped === removedCode) continue;
          if (activeCodes.size === 0 || activeCodes.has(mapped)) {
            nextOpenSet.add(mapped);
          }
        }
        localStorage.setItem(OPEN_SUBJECTS_KEY, JSON.stringify([...nextOpenSet]));
      }
    }
  } catch {
    /* ignore storage errors */
  }

  try {
    const rawPending = localStorage.getItem(PENDING_MARKS_KEY);
    if (rawPending) {
      const parsedPending = safeJsonParse<Record<string, Partial<Marks>>>(rawPending);
      if (parsedPending && typeof parsedPending === "object" && !Array.isArray(parsedPending)) {
        let changed = false;
        if (
          renamedFrom &&
          renamedTo &&
          renamedFrom !== renamedTo &&
          isSafeRecordKey(renamedFrom) &&
          isSafeRecordKey(renamedTo) &&
          Object.prototype.hasOwnProperty.call(parsedPending, renamedFrom)
        ) {
          const oldPatch = parsedPending[renamedFrom];
          const existingTarget = parsedPending[renamedTo];
          const mergedCustom =
            oldPatch?.custom_marks || existingTarget?.custom_marks
              ? {
                  ...sanitizeCustomMarks(oldPatch?.custom_marks),
                  ...sanitizeCustomMarks(existingTarget?.custom_marks),
                }
              : undefined;
          parsedPending[renamedTo] = {
            ...(oldPatch ?? {}),
            ...(existingTarget ?? {}),
            ...(mergedCustom ? { custom_marks: mergedCustom } : {}),
          };
          delete parsedPending[renamedFrom];
          changed = true;
        }
        if (
          removedCode &&
          isSafeRecordKey(removedCode) &&
          Object.prototype.hasOwnProperty.call(parsedPending, removedCode)
        ) {
          delete parsedPending[removedCode];
          changed = true;
        }
        if (changed) {
          if (Object.keys(parsedPending).length === 0) {
            localStorage.removeItem(PENDING_MARKS_KEY);
          } else {
            localStorage.setItem(PENDING_MARKS_KEY, JSON.stringify(parsedPending));
          }
        }
      }
    }
  } catch {
    /* ignore storage errors */
  }

  if (typeof BroadcastChannel !== "undefined") {
    try {
      const bc = new BroadcastChannel("mba-tracker-sync");
      bc.postMessage({ type: "drafts-updated" });
      bc.close();
    } catch {
      /* ignore BroadcastChannel errors */
    }
  }
}

export async function fetchSubjects(
  includeArchived = false
): Promise<SubjectsListResponse> {
  const url = includeArchived ? "/api/subjects?includeArchived=1" : "/api/subjects";
  return requestJsonOrThrow<SubjectsListResponse>(
    url,
    "Failed to load subjects",
    undefined,
    "GET"
  );
}

export async function createSubject(
  payload: SubjectCreatePayload
): Promise<SubjectMutationResponse> {
  const data = await requestJsonOrThrow<SubjectMutationResponse>(
    "/api/subjects",
    "Failed to create subject",
    payload,
    "POST",
    getExpectedProfileHeaders()
  );
  if (Array.isArray(data.subjects)) {
    updateCachedSubjectsAndPending(data.subjects);
  }
  return data;
}

export async function updateSubject(
  code: string,
  payload: SubjectUpdatePayload
): Promise<SubjectMutationResponse> {
  const data = await requestJsonOrThrow<SubjectMutationResponse>(
    `/api/subjects/${encodeURIComponent(code)}`,
    "Failed to update subject",
    payload,
    "PATCH",
    getExpectedProfileHeaders()
  );
  if (Array.isArray(data.subjects)) {
    updateCachedSubjectsAndPending(
      data.subjects,
      data.renamedFrom ?? code,
      data.renamedTo ?? data.subject?.code
    );
  }
  return data;
}

export async function deleteSubject(
  code: string,
  purgeMarks = false
): Promise<SubjectDeleteResponse> {
  const query = purgeMarks ? "?purgeMarks=1" : "";
  const data = await requestJsonOrThrow<SubjectDeleteResponse>(
    `/api/subjects/${encodeURIComponent(code)}${query}`,
    "Failed to remove subject",
    undefined,
    "DELETE",
    getExpectedProfileHeaders()
  );
  if (Array.isArray(data.subjects)) {
    updateCachedSubjectsAndPending(
      data.subjects,
      undefined,
      undefined,
      purgeMarks ? code : undefined
    );
  }
  return data;
}

export async function reorderOrResetSubjects(
  payload: SubjectsBulkPayload
): Promise<{ ok: true; subjects?: Subject[] }> {
  const data = await requestJsonOrThrow<{ ok: true; subjects?: Subject[] }>(
    "/api/subjects",
    "Failed to update subjects",
    payload,
    "PUT",
    getExpectedProfileHeaders()
  );
  if (Array.isArray(data.subjects)) {
    updateCachedSubjectsAndPending(data.subjects);
  }
  return data;
}

export async function fetchSupportConfig(): Promise<SupportConfigResponse> {
  return requestJsonOrThrow<SupportConfigResponse>(
    "/api/support",
    "Failed to load support configuration",
    undefined,
    "GET"
  );
}

export async function submitSupportQuery(
  payload: SupportQueryCreatePayload
): Promise<SupportQuerySubmitResponse> {
  return requestJsonOrThrow<SupportQuerySubmitResponse>(
    "/api/support",
    "Failed to submit support request",
    payload,
    "POST"
  );
}
