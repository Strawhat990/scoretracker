"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import Counter from "@/components/reactbits/Counter";
import RotatingBrandHeader from "@/components/RotatingBrandHeader";
import TrimesterSelect from "@/components/TrimesterSelect";
import StatusMark, { type StatusMarkStatus } from "@/components/reactbits/StatusMark";

const SidebarOverallCard = memo(function SidebarOverallCard({
  overall,
  subjectCount,
}: {
  overall: number;
  subjectCount: number;
}) {
  return (
    <div
      className="glass-card--static rounded-[20px] bg-[#2C2B30] p-5 sidebar-enter"
      style={{ ["--delay" as string]: "80ms" }}
    >
      <p className="font-serif text-[13px] font-semibold text-white/65 mb-3">Overall Average</p>
      <div className="flex items-end gap-1.5 mb-3">
        <Counter
          value={overall}
          decimals={1}
          fontSize={36}
          fontWeight={700}
          textColor="#F4F4F6"
          className="font-mono leading-none"
        />
        <span className="font-mono text-lg text-white/45 mb-0.5">/100</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
        <div
          className="h-full rounded-full progress-bar"
          style={{
            transform: `scaleX(${Math.max(0, Math.min(overall, 100)) / 100})`,
            background: "#9B6BFF",
          }}
        />
      </div>
      <p className="mt-2 font-mono text-[10px] text-white/40">
        Across {subjectCount} {subjectCount === 1 ? "subject" : "subjects"}
      </p>
    </div>
  );
});

import {
  ApiError,
  DASHBOARD_CACHE_KEY,
  DEVICE_ID_KEY,
  DashboardResponse,
  GOOGLE_NUDGE_DISMISSED_KEY,
  OPEN_SUBJECTS_KEY,
  PENDING_EXTRA_KEY,
  PENDING_MARKS_KEY,
  PENDING_OWNER_KEY,
  PIN_NUDGE_DISMISSED_KEY,
  PROFILE_DRAFT_KEY,
  PROFILE_ID_KEY,
  PROFILE_PROMPT_DISMISSED_KEY,
  TRIMESTER_STORAGE_KEY,
  clearPendingDrafts,
  clearRevokedDeviceSession,
  completeGoogleAuth,
  previewGoogleMerge,
  ensureSession,
  exchangeFirebaseGoogleToken,
  formatGoogleAuthError,
  formatUserError,
  isAuthRejectionError,
  isNetworkError,
  isSafeRecordKey,
  loadDashboard,
  readDashboardCache,
  reconcileDashboardData,
  resetBrowserSession,
  saveExtraMark,
  saveSubjectMarks,
  safeJsonParse,
  writeDashboardCache,
} from "@/lib/device";

const TRIMESTER_KEY = TRIMESTER_STORAGE_KEY;
const STABLE_EMPTY_MARKS: Partial<Marks> = {};
import {
  EMPTY_MARKS,
  Marks,
  Subject,
} from "@/types";
import { DEV_PREVIEW_DASHBOARD, IS_DEV_UI_PREVIEW } from "@/lib/previewData";
import {
  createEmptyExtraMarksMap,
  ExtraKey,
  getExtraItemsForTrimester,
} from "@/lib/extraMarks";
import {
  computeGrade,
  computeMcqClassParticipation,
  getDefaultSplitUp,
  hasEnteredMarks,
} from "@/lib/grading";
import { buildStudentMarksCsv, downloadCsvFile } from "@/lib/csv";
import { getSubjectColor } from "@/lib/subjectColors";
import type { ProfileModalMode, ProfileStep } from "@/components/ProfileModal";
import SubjectCard from "@/components/SubjectCard";
import ExtraMarkCard from "@/components/ExtraMarkCard";
import GoogleIcon from "@/components/GoogleIcon";
import { DashboardSkeleton } from "@/components/PageSkeletons";
import ExpandShell from "@/components/ExpandShell";
import UndoToast from "@/components/UndoToast";
import {
  consumeFirebaseRedirectResult,
  hasPendingFirebaseRedirect,
  shouldUsePopupAuth,
  startFirebaseGoogleSignIn,
} from "@/lib/firebaseClient";

const preloadSyncModal = () => void import("@/components/SyncModal");
const preloadProfileModal = () => void import("@/components/ProfileModal");
const preloadAnalyticsModal = () => void import("@/components/AnalyticsModal");

const SyncModal = dynamic(() => import("@/components/SyncModal"), { ssr: false });
const ProfileModal = dynamic(() => import("@/components/ProfileModal"), { ssr: false });
const GoogleConflictModal = dynamic(() => import("@/components/GoogleConflictModal"), { ssr: false });
const AnalyticsModal = dynamic(() => import("@/components/AnalyticsModal"), {
  ssr: false,
  loading: () => null,
});

/** Extra marks items — these don't participate in analytics. */
type ExtraMarksMap = Record<string, number | null>;
type MarksMap = Record<string, Partial<Marks>>;
type PendingMarksDrafts = Record<string, Partial<Marks>>;
type PendingExtraDrafts = Partial<Record<ExtraKey, number | null>>;

const TARGET_PCT_KEY = "mba-tracker:target-pct";
const ALLOWED_TARGET_PCTS = new Set([60, 70, 75, 80, 90]);

interface UndoEntry {
  id: number;
  targetKey: string;
  label: string;
  detail: string;
  kind: "subject" | "extra";
  subjectCode?: string;
  extraKey?: ExtraKey;
  prevPatch?: Partial<Marks>;
  prevExtraValue?: number | null;
}

function formatUndoNum(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return "—";
  return Number.isInteger(val) ? String(val) : Number(val.toFixed(1)).toString();
}

function extractPrevPatch(prev: Partial<Marks> | undefined, patch: Partial<Marks>): Partial<Marks> {
  const out: Partial<Marks> = {};
  for (const key of Object.keys(patch) as (keyof Marks)[]) {
    if (key === "custom_marks" && patch.custom_marks) {
      const customPrev: Record<string, number | null> = {};
      for (const ck of Object.keys(patch.custom_marks)) {
        const val = prev?.custom_marks?.[ck];
        customPrev[ck] = typeof val === "number" && Number.isFinite(val) ? val : null;
      }
      out.custom_marks = customPrev;
    } else {
      const val = prev?.[key];
      (out as Record<string, unknown>)[key] =
        typeof val === "number" && Number.isFinite(val) ? val : null;
    }
  }
  return out;
}

function findPrimaryChangedField(patch: Partial<Marks>): { key: string; val: number | null } | null {
  for (const key of Object.keys(patch) as (keyof Marks)[]) {
    if (key === "custom_marks" && patch.custom_marks) {
      for (const [ck, cv] of Object.entries(patch.custom_marks)) {
        return { key: ck, val: typeof cv === "number" && Number.isFinite(cv) ? cv : null };
      }
    } else if (key !== "class_participation" || Object.keys(patch).length === 1) {
      const val = patch[key];
      return { key, val: typeof val === "number" && Number.isFinite(val) ? val : null };
    }
  }
  return null;
}

function readPatchFieldVal(patch: Partial<Marks> | undefined, fieldKey: string): number | null {
  if (!patch) return null;
  if (fieldKey in patch) {
    const v = (patch as Record<string, unknown>)[fieldKey];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  const cv = patch.custom_marks?.[fieldKey];
  return typeof cv === "number" && Number.isFinite(cv) ? cv : null;
}
type SaveState = "idle" | "saving" | "saved" | "offline" | "error" | "auth_error";

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = safeJsonParse<T>(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function readPlainObjectStorage<T extends Record<string, unknown>>(
  key: string,
  fallback: T
): T {
  const parsed = readJsonStorage<unknown>(key, fallback);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ...fallback };
  }
  return parsed as T;
}

function writeJsonStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore storage quota errors */
  }
}

function mergeMarksPatch(
  base: Partial<Marks> | undefined,
  patch: Partial<Marks>
): Partial<Marks> {
  const hasBaseCustom = Boolean(
    base?.custom_marks &&
      typeof base.custom_marks === "object" &&
      !Array.isArray(base.custom_marks)
  );
  const hasPatchCustom = Boolean(
    patch.custom_marks &&
      typeof patch.custom_marks === "object" &&
      !Array.isArray(patch.custom_marks) &&
      Object.keys(patch.custom_marks).length > 0
  );
  if (!hasBaseCustom && !hasPatchCustom) {
    return { ...(base ?? {}), ...patch };
  }
  return {
    ...(base ?? {}),
    ...patch,
    custom_marks: {
      ...(hasBaseCustom ? base!.custom_marks : {}),
      ...(hasPatchCustom ? patch.custom_marks : {}),
    },
  };
}

let dashboardMountedOnce = false;

function readWarmDashboardState() {
  if (!dashboardMountedOnce || typeof window === "undefined") return null;
  try {
    const search = window.location.search || "";
    if (/(?:^|[?&])auth=/.test(search) || /(?:^|[?&])startGoogle=1/.test(search)) {
      return null;
    }
    if (hasPendingFirebaseRedirect()) return null;

    const savedTrimesterRaw = localStorage.getItem(TRIMESTER_KEY);
    const parsedTrimester = savedTrimesterRaw ? Number(savedTrimesterRaw) : 1;
    const savedTrimester =
      Number.isInteger(parsedTrimester) && parsedTrimester >= 1 ? parsedTrimester : 1;

    const savedOpen = readJsonStorage<unknown>(OPEN_SUBJECTS_KEY, []);
    const openSubjects = Array.isArray(savedOpen)
      ? savedOpen.filter((x): x is string => typeof x === "string")
      : [];

    const snapshot = IS_DEV_UI_PREVIEW
      ? DEV_PREVIEW_DASHBOARD
      : readDashboardCache()?.data ?? null;
    if (!snapshot) return null;

    const owner = localStorage.getItem(PENDING_OWNER_KEY);
    const draftsMatch = !owner || owner === snapshot.profileId;
    const pendingMarks = draftsMatch
      ? readPlainObjectStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {})
      : {};
    const pendingExtra = draftsMatch
      ? readPlainObjectStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {})
      : {};
    const reconciled = reconcileDashboardData(snapshot, pendingMarks, pendingExtra);

    const available = [...new Set(reconciled.subjects.map((s) => s.trimester))].sort(
      (a, b) => a - b
    );
    const trimester =
      available.length === 0 || available.includes(savedTrimester)
        ? savedTrimester
        : available[0];

    return {
      snapshot,
      reconciled,
      trimester,
      openSubjects,
    };
  } catch {
    return null;
  }
}

export default function DashboardClient({
  initialSubjects = [],
  initialGoogleAuthEnabled = false,
  initialGoogleAuthProvider = "disabled",
}: {
  initialSubjects?: Subject[];
  initialGoogleAuthEnabled?: boolean;
  initialGoogleAuthProvider?: "firebase" | "oauth" | "disabled";
}) {
  const [warmInit] = useState(readWarmDashboardState);
  const [loading, setLoading] = useState(() => !warmInit);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadErrorIsNetwork, setLoadErrorIsNetwork] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [authErrorResetConfirm, setAuthErrorResetConfirm] = useState(false);
  const [serverSyncedOnce, setServerSyncedOnce] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(() => warmInit?.snapshot.profileId ?? null);
  const [allSubjects, setAllSubjects] = useState<Subject[]>(() => warmInit?.reconciled.subjects ?? initialSubjects);
  const [marks, setMarks] = useState<MarksMap>(() => warmInit?.reconciled.marksMap ?? {});
  const [extraMarks, setExtraMarks] = useState<ExtraMarksMap>(() => warmInit?.reconciled.extraMap ?? createEmptyExtraMarksMap());
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileModalConfig, setProfileModalConfig] = useState<{
    mode: ProfileModalMode;
    initialStep: ProfileStep;
  }>({ mode: "onboarding", initialStep: 1 });
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [profileName, setProfileName] = useState<string | null>(() => warmInit?.snapshot.profile.name ?? null);
  const [profileRegNo, setProfileRegNo] = useState<string | null>(() => warmInit?.snapshot.profile.reg_no ?? null);
  const [hasRecoveryPin, setHasRecoveryPin] = useState(() => Boolean(warmInit?.snapshot.profile.hasRecoveryPin));
  const [hasRecoveryKey, setHasRecoveryKey] = useState(() => Boolean(warmInit?.snapshot.profile.hasRecoveryKey));
  const [googleAuthEnabled, setGoogleAuthEnabled] = useState(initialGoogleAuthEnabled);
  const [googleAuthProvider, setGoogleAuthProvider] = useState<"firebase" | "oauth" | "disabled">(initialGoogleAuthProvider);
  const [googleLinked, setGoogleLinked] = useState(() => Boolean(warmInit?.snapshot.profile.googleLinked));
  const [googleEmail, setGoogleEmail] = useState<string | null>(() => warmInit?.snapshot.profile.googleEmail ?? null);
  const [googleConflictOpen, setGoogleConflictOpen] = useState(false);
  const [googleRedirecting, setGoogleRedirecting] = useState(false);
  const [googleNudgeDismissed, setGoogleNudgeDismissed] = useState(false);
  const [authBanner, setAuthBanner] = useState<{
    tone: "ok" | "error";
    text: string;
    action?: "google_signin";
  } | null>(null);
  const [pinNudgeDismissed, setPinNudgeDismissed] = useState<boolean>(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [trimester, setTrimester] = useState<number>(() => warmInit?.trimester ?? 1);
  const [trimesterOpen, setTrimesterOpen] = useState(false);
  const [openSubjects, setOpenSubjects] = useState<string[]>(() => warmInit?.openSubjects ?? []);
  const [targetPct, setTargetPct] = useState<number>(75);
  const [sidebarExported, setSidebarExported] = useState(false);
  const sidebarExportTimerRef = useRef<number | null>(null);
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null);
  const undoSeqRef = useRef(0);
  const allSubjectsRef = useRef<Subject[]>(allSubjects);
  allSubjectsRef.current = allSubjects;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(TARGET_PCT_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (ALLOWED_TARGET_PCTS.has(parsed)) {
        setTargetPct(parsed);
      }
    } catch {
      /* ignore storage errors */
    }
    return () => {
      if (sidebarExportTimerRef.current != null) {
        window.clearTimeout(sidebarExportTimerRef.current);
      }
    };
  }, []);

  const handleTargetPctChange = useCallback((pct: number) => {
    if (!ALLOWED_TARGET_PCTS.has(pct)) return;
    setTargetPct(pct);
    try {
      localStorage.setItem(TARGET_PCT_KEY, String(pct));
    } catch {
      /* ignore storage errors */
    }
  }, []);

  useEffect(() => {
    dashboardMountedOnce = true;
  }, []);

  // Warm modal chunks on browser idle so first click / touch never flashes a loading fallback
  useEffect(() => {
    const preloadAll = () => {
      preloadAnalyticsModal();
      preloadProfileModal();
      preloadSyncModal();
    };
    if (typeof window === "undefined") return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(preloadAll, { timeout: 1200 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(preloadAll, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  const subjects = useMemo(
    () => allSubjects.filter((s) => s.trimester === trimester),
    [allSubjects, trimester]
  );

  const extraItems = useMemo(
    () => getExtraItemsForTrimester(trimester),
    [trimester]
  );

  const marksRef = useRef<MarksMap>({});
  const extraMarksRef = useRef<ExtraMarksMap>(createEmptyExtraMarksMap());
  const pendingMarksRef = useRef<PendingMarksDrafts>({});
  const pendingExtraRef = useRef<PendingExtraDrafts>({});
  const saveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const retryCounts = useRef<Record<string, number>>({});
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const inFlightKeepaliveRef = useRef<Set<string>>(new Set());
  const queuedFlushRef = useRef<Set<string>>(new Set());
  const failedKeysRef = useRef<Record<string, "offline" | "error" | "auth_error" | "rejected">>({});
  const dashboardSnapshotRef = useRef<DashboardResponse | null>(null);
  const serverSyncedOnceRef = useRef(false);
  const lastServerSyncAtRef = useRef(0);
  const reauthPromiseRef = useRef<Promise<boolean> | null>(null);
  const syncEpochRef = useRef(0);
  const mutationEpochRef = useRef(0);
  const lastSubjectAckAtRef = useRef<Record<string, number>>({});
  const lastExtraAckAtRef = useRef<Record<string, number>>({});
  const authOutcomeHandledRef = useRef(false);
  const pendingStartGoogleRef = useRef(false);
  const syncChannelRef = useRef<BroadcastChannel | null>(null);

  const hasPendingDrafts = useCallback(
    () =>
      Object.keys(pendingMarksRef.current).length > 0 ||
      Object.keys(pendingExtraRef.current).length > 0,
    []
  );

  const cancelPendingSyncState = useCallback(() => {
    Object.values(saveTimers.current).forEach(clearTimeout);
    saveTimers.current = {};
    pendingMarksRef.current = {};
    pendingExtraRef.current = {};
    failedKeysRef.current = {};
    retryCounts.current = {};
    setUndoEntry(null);
    queuedFlushRef.current.clear();
    inFlightKeepaliveRef.current.clear();
  }, []);

  const recomputeSaveState = useCallback(
    (justSaved = false) => {
      if (inFlightKeysRef.current.size > 0) {
        setSaveState("saving");
        return;
      }
      const failures = Object.values(failedKeysRef.current);
      if (failures.includes("auth_error")) {
        setSaveState("auth_error");
        return;
      }
      if (failures.includes("offline")) {
        setSaveState("offline");
        return;
      }
      if (failures.includes("error") || failures.includes("rejected")) {
        setSaveState("error");
        return;
      }
      if (hasPendingDrafts()) {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          setSaveState("offline");
        } else {
          setSaveState("saving");
        }
        return;
      }
      if (justSaved) {
        setSaveState("saved");
      } else {
        setSaveState((prev) => (prev === "saved" ? "saved" : "idle"));
      }
    },
    [hasPendingDrafts]
  );

  const attemptReauth = useCallback(async (): Promise<boolean> => {
    if (reauthPromiseRef.current) return reauthPromiseRef.current;
    reauthPromiseRef.current = ensureSession()
      .then(() => true)
      .catch(() => false)
      .finally(() => {
        reauthPromiseRef.current = null;
      });
    return reauthPromiseRef.current;
  }, []);

  const updateCachedSnapshotMarks = useCallback(
    (subjectCode: string, patch: Partial<Marks>) => {
      const snap = dashboardSnapshotRef.current;
      if (!snap) return;
      const idx = snap.marks.findIndex((m) => m.subject_code === subjectCode);
      const nextMarks = [...snap.marks];
      if (idx >= 0) {
        nextMarks[idx] = mergeMarksPatch(nextMarks[idx], patch) as Marks;
      } else {
        nextMarks.push(
          mergeMarksPatch(
            {
              profile_id: snap.profileId,
              subject_code: subjectCode,
              ...EMPTY_MARKS,
            },
            patch
          ) as Marks
        );
      }
      const nextSnap: DashboardResponse = { ...snap, marks: nextMarks };
      dashboardSnapshotRef.current = nextSnap;
      writeDashboardCache(nextSnap);
    },
    []
  );

  const updateCachedSnapshotExtra = useCallback(
    (type: ExtraKey, val: number | null) => {
      const snap = dashboardSnapshotRef.current;
      if (!snap) return;
      const idx = snap.extraMarks.findIndex((r) => r.type === type);
      const nextExtra = [...snap.extraMarks];
      if (idx >= 0) {
        nextExtra[idx] = { ...nextExtra[idx], marks: val };
      } else {
        nextExtra.push({ type, marks: val });
      }
      const nextSnap: DashboardResponse = { ...snap, extraMarks: nextExtra };
      dashboardSnapshotRef.current = nextSnap;
      writeDashboardCache(nextSnap);
    },
    []
  );

  const syncFromServerRef = useRef<() => Promise<void>>(async () => {});

  const executeQueuedSave = useCallback(
    async (
      key: string,
      keepalive: boolean,
      perform: () => Promise<void>,
      onSuccess: () => void,
      onQuarantine: () => void,
      retrySelf: () => void,
      errorFallback: string,
      onConflict?: (data: unknown) => void
    ) => {
      if (typeof navigator !== "undefined" && navigator.onLine === false && !keepalive) {
        setIsOffline(true);
        failedKeysRef.current[key] = "offline";
        recomputeSaveState();
        return;
      }

      if (inFlightKeysRef.current.has(key)) {
        if (!keepalive) {
          queuedFlushRef.current.add(key);
        }
        return;
      }

      inFlightKeysRef.current.add(key);
      if (keepalive) inFlightKeepaliveRef.current.add(key);
      delete failedKeysRef.current[key];
      recomputeSaveState();

      const startProfileId =
        dashboardSnapshotRef.current?.profileId ??
        (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
      const isSameProfile = () => {
        const currentProfileId =
          dashboardSnapshotRef.current?.profileId ??
          (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
        return currentProfileId === startProfileId;
      };

      let didSucceed = false;
      let shouldFollowUp = false;
      let profileSwitched = false;

      try {
        await perform();
        if (!isSameProfile()) {
          profileSwitched = true;
          return;
        }
        retryCounts.current[key] = 0;
        delete failedKeysRef.current[key];
        setIsOffline(false);
        setSyncNotice(null);
        onSuccess();
        didSucceed = true;
      } catch (err) {
        if (!isSameProfile()) {
          profileSwitched = true;
          return;
        }
        if (err instanceof ApiError) {
          if (err.status === 401) {
            if (!keepalive && (await attemptReauth())) {
              if (!isSameProfile()) {
                profileSwitched = true;
                return;
              }
              shouldFollowUp = true;
            } else {
              failedKeysRef.current[key] = "auth_error";
            }
          } else if (err.status === 403) {
            clearRevokedDeviceSession(err);
            failedKeysRef.current[key] = "auth_error";
          } else if (err.status === 429) {
            failedKeysRef.current[key] = "error";
            if (!keepalive) {
              clearTimeout(saveTimers.current[key]);
              saveTimers.current[key] = setTimeout(retrySelf, 15000);
            }
          } else if (err.status === 409) {
            if ((err.data as { profileChanged?: boolean } | undefined)?.profileChanged === true) {
              profileSwitched = true;
              cancelPendingSyncState();
              syncEpochRef.current += 1;
              dashboardSnapshotRef.current = null;
              void syncFromServerRef.current();
              return;
            }
            onConflict?.(err.data);
            onQuarantine();
            failedKeysRef.current[key] = "rejected";
            setSyncNotice(err.message || "Updated on another device — refreshed latest version.");
          } else if (err.status >= 400 && err.status < 500) {
            onQuarantine();
            failedKeysRef.current[key] = "rejected";
            setSyncNotice(err.message || errorFallback);
          } else {
            failedKeysRef.current[key] = "error";
            if (!keepalive) {
              const attempt = (retryCounts.current[key] ?? 0) + 1;
              retryCounts.current[key] = attempt;
              const delay = Math.min(2000 * Math.pow(2, attempt - 1), 30000);
              clearTimeout(saveTimers.current[key]);
              saveTimers.current[key] = setTimeout(retrySelf, delay);
            }
          }
        } else {
          setIsOffline(true);
          failedKeysRef.current[key] = "offline";
          if (!keepalive && (typeof navigator === "undefined" || navigator.onLine !== false)) {
            const attempt = (retryCounts.current[key] ?? 0) + 1;
            retryCounts.current[key] = attempt;
            const delay = Math.min(2000 * Math.pow(2, attempt - 1), 30000);
            clearTimeout(saveTimers.current[key]);
            saveTimers.current[key] = setTimeout(retrySelf, delay);
          }
        }
      } finally {
        inFlightKeysRef.current.delete(key);
        inFlightKeepaliveRef.current.delete(key);
        if (!profileSwitched && isSameProfile()) {
          if (queuedFlushRef.current.has(key)) {
            queuedFlushRef.current.delete(key);
            shouldFollowUp = true;
          }
          recomputeSaveState(didSucceed);
          if (shouldFollowUp && !keepalive) {
            retrySelf();
          }
        } else {
          queuedFlushRef.current.delete(key);
        }
      }
    },
    [attemptReauth, cancelPendingSyncState, recomputeSaveState]
  );

  const flushSubject = useCallback(
    async (subjectCode: string, keepalive = false) => {
      const patch = pendingMarksRef.current[subjectCode];
      const hasCustomEntries = Boolean(
        patch?.custom_marks && Object.keys(patch.custom_marks).length > 0
      );
      const hasTopEntries = Boolean(
        patch && Object.keys(patch).some((k) => k !== "custom_marks")
      );
      if (!patch || (!hasCustomEntries && !hasTopEntries)) return;
      if (!IS_DEV_UI_PREVIEW && !dashboardSnapshotRef.current?.profileId && typeof window !== "undefined" && !localStorage.getItem(PROFILE_ID_KEY)) {
        return;
      }
      const snapshot: Partial<Marks> = hasCustomEntries
        ? { ...patch, custom_marks: { ...patch.custom_marks } }
        : { ...patch };
      if (!hasCustomEntries) {
        delete snapshot.custom_marks;
      }

      const clearMatchingPending = () => {
        const currentPending = pendingMarksRef.current[subjectCode];
        if (!currentPending) return;
        for (const [k, v] of Object.entries(snapshot)) {
          if (k === "custom_marks") continue;
          if (currentPending[k as keyof Marks] === v) {
            delete currentPending[k as keyof Marks];
          }
        }
        if (snapshot.custom_marks && currentPending.custom_marks) {
          for (const [ck, cv] of Object.entries(snapshot.custom_marks)) {
            if (currentPending.custom_marks[ck] === cv) {
              delete currentPending.custom_marks[ck];
            }
          }
          if (Object.keys(currentPending.custom_marks).length === 0) {
            delete currentPending.custom_marks;
          }
        }
        if (Object.keys(currentPending).length === 0) {
          delete pendingMarksRef.current[subjectCode];
        }
        const storedLatest = readPlainObjectStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
        if (pendingMarksRef.current[subjectCode]) {
          storedLatest[subjectCode] = pendingMarksRef.current[subjectCode];
        } else {
          delete storedLatest[subjectCode];
        }
        writeJsonStorage(PENDING_MARKS_KEY, storedLatest);
        syncChannelRef.current?.postMessage({ type: "drafts-updated" });
      };

      const revertAndClearSubject = () => {
        clearMatchingPending();
        const snapMark = dashboardSnapshotRef.current?.marks.find(
          (m) => m.subject_code === subjectCode
        );
        const baseMark: Partial<Marks> = snapMark
          ? {
              ...EMPTY_MARKS,
              ...snapMark,
              custom_marks: { ...(snapMark.custom_marks ?? {}) },
            }
          : { ...EMPTY_MARKS, custom_marks: {} };
        const remainingPending = pendingMarksRef.current[subjectCode];
        const restored = remainingPending
          ? mergeMarksPatch(baseMark, remainingPending)
          : baseMark;
        const nextMap = { ...marksRef.current, [subjectCode]: restored };
        marksRef.current = nextMap;
        setMarks(nextMap);
      };

      if (IS_DEV_UI_PREVIEW) {
        clearMatchingPending();
        updateCachedSnapshotMarks(subjectCode, snapshot);
        recomputeSaveState(true);
        return;
      }

      let savedServerResult: { marks?: Marks; updatedAt?: string } | void;
      await executeQueuedSave(
        subjectCode,
        keepalive,
        async () => {
          const expectedProfileId =
            dashboardSnapshotRef.current?.profileId ??
            (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
          const baseRow = dashboardSnapshotRef.current?.marks.find(
            (m) => m.subject_code === subjectCode
          );
          savedServerResult = await saveSubjectMarks(
            subjectCode,
            snapshot,
            keepalive,
            baseRow?.updated_at ?? null,
            expectedProfileId
          );
        },
        () => {
          lastSubjectAckAtRef.current[subjectCode] = Date.now();
          mutationEpochRef.current += 1;
          clearMatchingPending();
          const reconciledPatch = savedServerResult?.marks ?? snapshot;
          updateCachedSnapshotMarks(subjectCode, reconciledPatch);
          if (savedServerResult?.marks) {
            const unFlushed = pendingMarksRef.current[subjectCode];
            const baseMerged = mergeMarksPatch(marksRef.current[subjectCode], savedServerResult.marks);
            const nextSubjectMarks = unFlushed
              ? mergeMarksPatch(baseMerged, unFlushed)
              : baseMerged;
            const nextMap = { ...marksRef.current, [subjectCode]: nextSubjectMarks };
            marksRef.current = nextMap;
            setMarks(nextMap);
          }
        },
        revertAndClearSubject,
        () => {
          void flushSubject(subjectCode, false);
        },
        "Some mark changes could not be saved.",
        (data) => {
          const conflictData = data as { marks?: Marks; updatedAt?: string } | undefined;
          const cMarks = conflictData?.marks;
          if (
            cMarks &&
            typeof cMarks === "object" &&
            typeof cMarks.subject_code === "string" &&
            dashboardSnapshotRef.current
          ) {
            const nextRow: Marks = conflictData?.updatedAt && !cMarks.updated_at
              ? { ...cMarks, updated_at: conflictData.updatedAt }
              : cMarks;
            const nextSnapMarks = [...dashboardSnapshotRef.current.marks];
            const idx = nextSnapMarks.findIndex((m) => m.subject_code === nextRow.subject_code);
            if (idx >= 0) nextSnapMarks[idx] = nextRow;
            else nextSnapMarks.push(nextRow);
            const nextSnap = { ...dashboardSnapshotRef.current, marks: nextSnapMarks };
            dashboardSnapshotRef.current = nextSnap;
            writeDashboardCache(nextSnap);
          }
        }
      );
    },
    [executeQueuedSave, recomputeSaveState, updateCachedSnapshotMarks]
  );

  const flushExtra = useCallback(
    async (key: ExtraKey, keepalive = false) => {
      if (!(key in pendingExtraRef.current)) return;
      if (!IS_DEV_UI_PREVIEW && !dashboardSnapshotRef.current?.profileId && typeof window !== "undefined" && !localStorage.getItem(PROFILE_ID_KEY)) {
        return;
      }
      const val = pendingExtraRef.current[key] ?? null;
      const timerKey = `extra_${key}`;

      const clearMatchingExtra = () => {
        if (pendingExtraRef.current[key] === val) {
          delete pendingExtraRef.current[key];
        }
        const storedLatest = readPlainObjectStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});
        if (key in pendingExtraRef.current) {
          storedLatest[key] = pendingExtraRef.current[key];
        } else {
          delete storedLatest[key];
        }
        writeJsonStorage(PENDING_EXTRA_KEY, storedLatest);
        syncChannelRef.current?.postMessage({ type: "drafts-updated" });
      };

      const revertAndClearExtra = () => {
        clearMatchingExtra();
        const snapExtra = dashboardSnapshotRef.current?.extraMarks.find(
          (r) => r.type === key
        );
        const restoredVal =
          key in pendingExtraRef.current
            ? (pendingExtraRef.current[key] ?? null)
            : (snapExtra?.marks ?? null);
        setExtraMarks((prev) => {
          const next = { ...prev, [key]: restoredVal };
          extraMarksRef.current = next;
          return next;
        });
      };

      if (IS_DEV_UI_PREVIEW) {
        clearMatchingExtra();
        updateCachedSnapshotExtra(key, val);
        recomputeSaveState(true);
        return;
      }

      let savedExtraResult: { updatedAt?: string } | void;
      await executeQueuedSave(
        timerKey,
        keepalive,
        async () => {
          const expectedProfileId =
            dashboardSnapshotRef.current?.profileId ??
            (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
          const baseExtra = dashboardSnapshotRef.current?.extraMarks.find(
            (r) => r.type === key
          );
          savedExtraResult = await saveExtraMark(
            key,
            val,
            keepalive,
            baseExtra?.updated_at ?? null,
            expectedProfileId
          );
        },
        () => {
          lastExtraAckAtRef.current[key] = Date.now();
          mutationEpochRef.current += 1;
          clearMatchingExtra();
          updateCachedSnapshotExtra(key, val);
          if (savedExtraResult?.updatedAt && dashboardSnapshotRef.current) {
            const nextExtras = dashboardSnapshotRef.current.extraMarks.map((e) =>
              e.type === key ? { ...e, updated_at: savedExtraResult!.updatedAt } : e
            );
            const nextSnap = { ...dashboardSnapshotRef.current, extraMarks: nextExtras };
            dashboardSnapshotRef.current = nextSnap;
            writeDashboardCache(nextSnap);
          }
        },
        revertAndClearExtra,
        () => {
          void flushExtra(key, false);
        },
        "Could not save extra marks.",
        (data) => {
          const conflictData = data as { marks?: number | null; updatedAt?: string } | undefined;
          if (!conflictData || !dashboardSnapshotRef.current) return;
          if (!("marks" in conflictData) && !conflictData.updatedAt) return;
          const nextExtras = [...dashboardSnapshotRef.current.extraMarks];
          const idx = nextExtras.findIndex((r) => r.type === key);
          const hasMarks = "marks" in conflictData;
          const nextVal =
            hasMarks && (typeof conflictData.marks === "number" || conflictData.marks === null)
              ? conflictData.marks
              : idx >= 0
                ? nextExtras[idx].marks
                : null;
          const updatedAtPatch = conflictData.updatedAt ? { updated_at: conflictData.updatedAt } : {};
          if (idx >= 0) {
            nextExtras[idx] = { ...nextExtras[idx], marks: nextVal, ...updatedAtPatch };
          } else {
            nextExtras.push({ type: key, marks: nextVal, ...updatedAtPatch });
          }
          const nextSnap = { ...dashboardSnapshotRef.current, extraMarks: nextExtras };
          dashboardSnapshotRef.current = nextSnap;
          writeDashboardCache(nextSnap);
        }
      );
    },
    [executeQueuedSave, recomputeSaveState, updateCachedSnapshotExtra]
  );

  const flushAllPending = useCallback(
    async (keepalive = false): Promise<{ ok: boolean; error?: string }> => {
      Object.values(saveTimers.current).forEach(clearTimeout);
      const tasks: Promise<void>[] = [];
      let sentCount = 0;

      for (const code of Object.keys(pendingMarksRef.current)) {
        if (keepalive && failedKeysRef.current[code] === "auth_error") continue;
        if (keepalive && sentCount >= 6) break;
        sentCount++;
        tasks.push(flushSubject(code, keepalive));
      }
      for (const key of Object.keys(pendingExtraRef.current) as ExtraKey[]) {
        if (keepalive && failedKeysRef.current[`extra_${key}`] === "auth_error") continue;
        if (keepalive && sentCount >= 8) break;
        sentCount++;
        tasks.push(flushExtra(key, keepalive));
      }
      await Promise.all(tasks);

      const failedStates = Object.values(failedKeysRef.current);
      if (failedStates.length > 0 || hasPendingDrafts()) {
        return {
          ok: false,
          error: syncNotice ?? "Could not finish syncing local edits. Try again.",
        };
      }
      return { ok: true };
    },
    [flushExtra, flushSubject, hasPendingDrafts, syncNotice]
  );



  const applyDashboardSnapshot = useCallback(
    (
      dashboard: DashboardResponse,
      options: { fromServer: boolean }
    ) => {
      dashboardSnapshotRef.current = dashboard;
      setProfileId(dashboard.profileId);
      setProfileName(dashboard.profile.name);
      setProfileRegNo(dashboard.profile.reg_no);
      setHasRecoveryPin(dashboard.profile.hasRecoveryPin);
      setHasRecoveryKey(dashboard.profile.hasRecoveryKey);
      setGoogleAuthEnabled(Boolean(dashboard.googleAuthEnabled));
      setGoogleAuthProvider(dashboard.googleAuthProvider ?? (dashboard.googleAuthEnabled ? "oauth" : "disabled"));
      setGoogleLinked(Boolean(dashboard.profile.googleLinked));
      setGoogleEmail(dashboard.profile.googleEmail ?? null);

      const pendingOwner =
        typeof window !== "undefined" ? localStorage.getItem(PENDING_OWNER_KEY) : null;
      const draftsMatchProfile = !pendingOwner || pendingOwner === dashboard.profileId;
      if (!draftsMatchProfile) {
        pendingMarksRef.current = {};
        pendingExtraRef.current = {};
        clearPendingDrafts();
      }

      const { subjects: resolvedSubjects, marksMap, extraMap } = reconcileDashboardData(
        dashboard,
        draftsMatchProfile ? pendingMarksRef.current : {},
        draftsMatchProfile ? pendingExtraRef.current : {}
      );

      setAllSubjects(resolvedSubjects);
      marksRef.current = marksMap;
      setMarks(marksMap);
      extraMarksRef.current = extraMap;
      setExtraMarks(extraMap);

      if (resolvedSubjects.length > 0) {
        const available = [...new Set(resolvedSubjects.map((s) => s.trimester))].sort((a, b) => a - b);
        setTrimester((prev) => {
          if (available.includes(prev)) return prev;
          const next = available[0] ?? 1;
          localStorage.setItem(TRIMESTER_KEY, String(next));
          return next;
        });
      }

      if (options.fromServer) {
        serverSyncedOnceRef.current = true;
        setServerSyncedOnce(true);
        lastServerSyncAtRef.current = Date.now();
        setIsOffline(false);
        setLoadError(null);
        setLoadErrorIsNetwork(false);
        for (const k of Object.keys(failedKeysRef.current)) {
          if (failedKeysRef.current[k] === "rejected" || failedKeysRef.current[k] === "auth_error") {
            delete failedKeysRef.current[k];
          }
        }
        setSyncNotice(null);
        writeDashboardCache(dashboard);

        const promptDismissed =
          localStorage.getItem(PROFILE_PROMPT_DISMISSED_KEY) === "true";
        const hasDraft = Boolean(readJsonStorage(PROFILE_DRAFT_KEY, null));
        const hasAnyExtra = Object.values(extraMap).some((v) => v !== null);
        const hasAnyAccountSignal =
          Boolean(dashboard.profile.name) ||
          Boolean(dashboard.profile.reg_no) ||
          Boolean(dashboard.profile.googleLinked) ||
          Boolean(dashboard.profile.hasRecoveryPin) ||
          Boolean(dashboard.profile.hasRecoveryKey) ||
          hasAnyExtra ||
          hasPendingDrafts() ||
          Object.values(marksMap).some(hasEnteredMarks);
        if (!hasAnyAccountSignal && !promptDismissed && !hasDraft) {
          setProfileModalConfig({ mode: "onboarding", initialStep: 1 });
          setProfileModalOpen(true);
        }
      }
    },
    [hasPendingDrafts]
  );

  const syncFromServer = useCallback(async () => {
    const reqSyncEpoch = ++syncEpochRef.current;
    const syncStartedAt = Date.now();
    const startMutEpoch = mutationEpochRef.current;

    try {
      const dashboard = await loadDashboard();
      if (reqSyncEpoch !== syncEpochRef.current) return;

      let resolvedDashboard = dashboard;
      if (mutationEpochRef.current !== startMutEpoch) {
        // Protect marks that were edited & acknowledged on client while GET /api/dashboard was in flight
        const fresherCodes = new Set(
          Object.entries(lastSubjectAckAtRef.current)
            .filter(([, ackAt]) => ackAt >= syncStartedAt)
            .map(([code]) => code)
        );
        const fresherExtras = new Set(
          Object.entries(lastExtraAckAtRef.current)
            .filter(([, ackAt]) => ackAt >= syncStartedAt)
            .map(([k]) => k)
        );

        if (fresherCodes.size > 0 || fresherExtras.size > 0) {
          const nextMarks = [...dashboard.marks];
          for (const code of fresherCodes) {
            const clientRow = marksRef.current[code];
            if (!clientRow) continue;
            const idx = nextMarks.findIndex((m) => m.subject_code === code);
            if (idx >= 0) {
              nextMarks[idx] = mergeMarksPatch(nextMarks[idx], clientRow) as Marks;
            } else {
              nextMarks.push({
                profile_id: dashboard.profileId,
                subject_code: code,
                ...EMPTY_MARKS,
                ...clientRow,
              } as Marks);
            }
          }

          const nextExtras = [...dashboard.extraMarks];
          for (const key of fresherExtras) {
            const val = extraMarksRef.current[key] ?? null;
            const idx = nextExtras.findIndex((e) => e.type === key);
            if (idx >= 0) {
              nextExtras[idx] = { ...nextExtras[idx], marks: val };
            } else {
              nextExtras.push({ type: key as ExtraKey, marks: val });
            }
          }

          resolvedDashboard = {
            ...dashboard,
            marks: nextMarks,
            extraMarks: nextExtras,
          };
        }
      }

      applyDashboardSnapshot(resolvedDashboard, { fromServer: true });
      if (hasPendingDrafts()) {
        void flushAllPending(false);
      } else {
        recomputeSaveState();
      }
    } catch (err) {
      if (isAuthRejectionError(err)) {
        clearRevokedDeviceSession(err);
        setIsOffline(false);
        setLoadError(formatUserError(err, "Device session expired or revoked."));
        setLoadErrorIsNetwork(false);
        return;
      }

      const networkFail = isNetworkError(err);
      if (dashboardSnapshotRef.current) {
        setIsOffline(true);
        if (hasPendingDrafts()) {
          setSaveState("offline");
        }
        return;
      }

      setLoadError(formatUserError(err, "Failed to load grade data."));
      setLoadErrorIsNetwork(networkFail);
    } finally {
      setLoading(false);
    }
  }, [applyDashboardSnapshot, flushAllPending, hasPendingDrafts, recomputeSaveState]);

  syncFromServerRef.current = syncFromServer;

  const applyAuthOutcomeResult = useCallback(
    (
      outcome: "linked" | "signed_in" | "conflict",
      res?: {
        profileId: string;
        dashboard?: DashboardResponse;
        profileChanged: boolean;
      }
    ) => {
      if (outcome === "conflict") {
        setGoogleConflictOpen(true);
        void syncFromServer();
        return;
      }
      if (!res) {
        void syncFromServer();
        return;
      }
      syncEpochRef.current += 1;
      if (
        res.profileChanged ||
        (dashboardSnapshotRef.current?.profileId &&
          dashboardSnapshotRef.current.profileId !== res.profileId)
      ) {
        cancelPendingSyncState();
      }
      if (res.dashboard) {
        applyDashboardSnapshot(res.dashboard, { fromServer: true });
      } else {
        dashboardSnapshotRef.current = null;
        void syncFromServer();
      }
      try {
        localStorage.setItem(PROFILE_PROMPT_DISMISSED_KEY, "true");
      } catch {
        /* ignore storage quota errors */
      }
      const linkedEmail = res.dashboard?.profile.googleEmail ?? null;
      setAuthBanner({
        tone: "ok",
        text:
          outcome === "linked"
            ? linkedEmail
              ? `Google account linked (${linkedEmail}) — your browser marks are now backed up.`
              : "Google account linked — your browser marks are now backed up."
            : linkedEmail
              ? `Welcome back — signed in as ${linkedEmail}. Your existing marks are synced.`
              : "Welcome back — signed in with Google. Your existing marks are synced.",
      });
    },
    [applyDashboardSnapshot, cancelPendingSyncState, syncFromServer]
  );

  const handleDirectGoogleSignIn = useCallback(async () => {
    if (googleRedirecting) return;
    if (isOffline) {
      setAuthBanner({
        tone: "error",
        text: "You're offline. Reconnect before signing in with Google — your local marks are safe.",
      });
      return;
    }
    setGoogleRedirecting(true);
    setAuthBanner(null);
    try {
      if (IS_DEV_UI_PREVIEW) {
        setAuthBanner({
          tone: "ok",
          text: "UI preview mode — configure Firebase Auth (or Google OAuth) & set GOOGLE_AUTH_ENABLED=1 to enable live sign-in.",
        });
        setGoogleRedirecting(false);
        return;
      }

      const useFirebase = googleAuthProvider === "firebase";
      const skipPreFlushForCleanPopup = useFirebase && shouldUsePopupAuth() && !hasPendingDrafts();
      if (!skipPreFlushForCleanPopup) {
        const flushed = await flushAllPending(false);
        if (!flushed.ok) {
          setAuthBanner({
            tone: "error",
            text:
              flushed.error ??
              "Finish syncing your offline marks before signing in with Google.",
          });
          setGoogleRedirecting(false);
          return;
        }
      }

      const usePopup = useFirebase && shouldUsePopupAuth();
      if (
        !usePopup ||
        (!profileId && (typeof window === "undefined" || !localStorage.getItem(PROFILE_ID_KEY)))
      ) {
        await ensureSession();
      }

      if (useFirebase) {
        const fbRes = await startFirebaseGoogleSignIn();
        if (fbRes.kind === "redirected") {
          return;
        }
        if (fbRes.kind === "cancelled") {
          setAuthBanner({
            tone: "error",
            text: formatGoogleAuthError("cancelled"),
          });
          setGoogleRedirecting(false);
          return;
        }
        if (fbRes.kind === "error") {
          setAuthBanner({
            tone: "error",
            text: formatGoogleAuthError(fbRes.reason),
          });
          setGoogleRedirecting(false);
          return;
        }

        const exchanged = await exchangeFirebaseGoogleToken(fbRes.idToken);
        applyAuthOutcomeResult(
          exchanged.outcome,
          exchanged.outcome === "conflict"
            ? undefined
            : {
                profileId: exchanged.profileId,
                dashboard: exchanged.dashboard,
                profileChanged: exchanged.profileChanged,
              }
        );
        setGoogleRedirecting(false);
        return;
      }

      window.location.assign("/api/auth/google/start");
    } catch (err) {
      setAuthBanner({
        tone: "error",
        text: formatUserError(err, "Could not start Google sign-in."),
      });
      setGoogleRedirecting(false);
    }
  }, [
    applyAuthOutcomeResult,
    flushAllPending,
    googleAuthProvider,
    googleRedirecting,
    hasPendingDrafts,
    isOffline,
    profileId,
  ]);

  useEffect(() => {
    if (!pendingStartGoogleRef.current || loading || !serverSyncedOnce) return;
    pendingStartGoogleRef.current = false;
    if (!googleAuthEnabled) {
      setAuthBanner({
        tone: "error",
        text: formatGoogleAuthError("disabled"),
      });
      return;
    }
    if (googleLinked) {
      setAuthBanner({
        tone: "ok",
        text: googleEmail
          ? `Already signed in as ${googleEmail}. Your marks are synced.`
          : "Already signed in with Google. Your marks are synced.",
      });
      return;
    }
    // Always require an explicit user click gesture for ?startGoogle=1 (blocks Login CSRF auto-bounce)
    setAuthBanner({
      tone: "ok",
      text: "Tap Continue with Google to open sign-in.",
      action: "google_signin",
    });
  }, [
    googleAuthEnabled,
    googleAuthProvider,
    googleEmail,
    googleLinked,
    loading,
    serverSyncedOnce,
  ]);

  const scrollHeaderIfNeeded = useCallback(() => {
    if (typeof window === "undefined") return;
    if (window.scrollY > 140) {
      headerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const openPanel = useCallback(
    (panel: "trimester" | "profile" | "analytics" | "sync" | null, scrollToHeader = false) => {
      setTrimesterOpen(panel === "trimester");
      setProfileModalOpen(panel === "profile");
      setAnalyticsOpen(panel === "analytics");
      setSyncOpen(panel === "sync");
      if (scrollToHeader && panel) scrollHeaderIfNeeded();
    },
    [scrollHeaderIfNeeded]
  );

  const openProfileModal = useCallback(
    (
      initialStep: ProfileStep = 1,
      explicitMode?: ProfileModalMode,
      scrollToHeader = false
    ) => {
      const mode: ProfileModalMode =
        explicitMode ?? (!profileName && !profileRegNo ? "onboarding" : "edit");
      setProfileModalConfig({ mode, initialStep });
      openPanel("profile", scrollToHeader);
    },
    [openPanel, profileName, profileRegNo]
  );

  function switchTrimester(t: number) {
    setTrimester(t);
    localStorage.setItem(TRIMESTER_KEY, String(t));
    setTrimesterOpen(false);
    setAnalyticsOpen(false);
  }

  const toggleSubjectOpen = useCallback((code?: string) => {
    if (!code) return;
    setOpenSubjects((prev) => {
      const next = prev.includes(code)
        ? prev.filter((c) => c !== code)
        : [...prev, code];
      writeJsonStorage(OPEN_SUBJECTS_KEY, next);
      return next;
    });
  }, []);

  useIsomorphicLayoutEffect(() => {
    // Hydrate client-only local preferences before first paint to avoid SSR mismatches & skeleton flash
    if (localStorage.getItem(PIN_NUDGE_DISMISSED_KEY) === "true") {
      setPinNudgeDismissed(true);
    }
    if (localStorage.getItem(GOOGLE_NUDGE_DISMISSED_KEY) === "true") {
      setGoogleNudgeDismissed(true);
    }
    const savedTrimesterRaw = localStorage.getItem(TRIMESTER_KEY);
    const savedTrimester = savedTrimesterRaw ? Number(savedTrimesterRaw) : 1;
    if (Number.isInteger(savedTrimester) && savedTrimester >= 1) {
      setTrimester(savedTrimester);
    }
    const savedOpen = readJsonStorage<unknown>(OPEN_SUBJECTS_KEY, []);
    if (Array.isArray(savedOpen)) {
      setOpenSubjects(savedOpen.filter((x): x is string => typeof x === "string"));
    }

    const searchParams = new URLSearchParams(window.location.search);
    const pendingAuthOutcome = searchParams.get("auth");

    // Load any un-synced local drafts first so hydration & edits never lose work
    pendingMarksRef.current = readPlainObjectStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
    pendingExtraRef.current = readPlainObjectStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});

    if (IS_DEV_UI_PREVIEW) {
      applyDashboardSnapshot(DEV_PREVIEW_DASHBOARD, { fromServer: false });
      setLoading(false);
      return;
    }

    // When returning from Google OAuth or Firebase redirect, wait for server exchange before flashing old cache
    if (
      pendingAuthOutcome === "linked" ||
      pendingAuthOutcome === "signed_in" ||
      searchParams.get("startGoogle") === "1" ||
      hasPendingFirebaseRedirect()
    ) {
      return;
    }

    const cachedSnapshot = readDashboardCache();
    if (cachedSnapshot) {
      applyDashboardSnapshot(cachedSnapshot.data, { fromServer: false });
      setLoading(false);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setIsOffline(true);
        if (hasPendingDrafts()) {
          setSaveState("offline");
        }
      }
      return;
    }

    const hasKnownSessionHint = Boolean(
      localStorage.getItem(DEVICE_ID_KEY) || localStorage.getItem(PROFILE_ID_KEY)
    );
    if (!hasKnownSessionHint && initialSubjects.length > 0) {
      setLoading(false);
    }
  }, [applyDashboardSnapshot, hasPendingDrafts, initialSubjects.length]);

  useEffect(() => {
    if (typeof BroadcastChannel !== "undefined") {
      try {
        const bc = new BroadcastChannel("mba-tracker-sync");
        syncChannelRef.current = bc;
        bc.onmessage = (msg) => {
          if (msg?.data?.type === "profile-changed") {
            const nextPid = typeof msg?.data?.profileId === "string" ? msg.data.profileId : null;
            const curPid =
              dashboardSnapshotRef.current?.profileId ??
              localStorage.getItem(PROFILE_ID_KEY);
            if (nextPid && curPid === nextPid) return;
            cancelPendingSyncState();
            syncEpochRef.current += 1;
            dashboardSnapshotRef.current = null;
            void syncFromServer();
            return;
          }
          if (msg?.data?.type === "drafts-updated" && dashboardSnapshotRef.current) {
            const owner = localStorage.getItem(PENDING_OWNER_KEY);
            if (owner && owner !== dashboardSnapshotRef.current.profileId) return;
            pendingMarksRef.current = readPlainObjectStorage<PendingMarksDrafts>(
              PENDING_MARKS_KEY,
              {}
            );
            pendingExtraRef.current = readPlainObjectStorage<PendingExtraDrafts>(
              PENDING_EXTRA_KEY,
              {}
            );
            const latest = readDashboardCache()?.data ?? dashboardSnapshotRef.current;
            applyDashboardSnapshot(latest, { fromServer: false });
          }
        };
      } catch {
        syncChannelRef.current = null;
      }
    }

    if (IS_DEV_UI_PREVIEW) {
      return;
    }

    const searchParams = new URLSearchParams(window.location.search);
    const authOutcome = searchParams.get("auth");
    const authReason = searchParams.get("reason");
    const startGoogleParam = searchParams.get("startGoogle") === "1";

    try {
      if (sessionStorage.getItem("mba-tracker:just-signed-out") === "1") {
        sessionStorage.removeItem("mba-tracker:just-signed-out");
        setAuthBanner({
          tone: "ok",
          text: "Signed out — sign back in with Google anytime to restore your marks.",
        });
      }
    } catch {
      /* ignore sessionStorage access errors */
    }

    if (startGoogleParam && !authOutcome && !authOutcomeHandledRef.current) {
      pendingStartGoogleRef.current = true;
      window.history.replaceState({}, "", window.location.pathname);
    }

    if (authOutcome && !authOutcomeHandledRef.current) {
      authOutcomeHandledRef.current = true;
      window.history.replaceState({}, "", window.location.pathname);

      if (authOutcome === "linked" || authOutcome === "signed_in") {
        void (async () => {
          try {
            const res = await completeGoogleAuth();
            syncEpochRef.current += 1;
            if (
              res.profileChanged ||
              (dashboardSnapshotRef.current?.profileId &&
                dashboardSnapshotRef.current.profileId !== res.profileId)
            ) {
              cancelPendingSyncState();
            }
            applyDashboardSnapshot(res.dashboard, { fromServer: true });
            try {
              localStorage.setItem(PROFILE_PROMPT_DISMISSED_KEY, "true");
            } catch {
              /* ignore storage quota errors */
            }
            if (res.dashboard.profile.googleLinked !== true) {
              setAuthBanner({
                tone: "error",
                text: "Sign-in verification expired or was not completed. Your local marks are unchanged.",
              });
              return;
            }
            const linkedEmail = res.dashboard.profile.googleEmail ?? null;
            setAuthBanner({
              tone: "ok",
              text:
                authOutcome === "linked"
                  ? linkedEmail
                    ? `Google account linked (${linkedEmail}) — your browser marks are now backed up.`
                    : "Google account linked — your browser marks are now backed up."
                  : linkedEmail
                    ? `Welcome back — signed in as ${linkedEmail}. Your existing marks are synced.`
                    : "Welcome back — signed in with Google. Your existing marks are synced.",
            });
          } catch (err) {
            setAuthBanner({
              tone: "error",
              text: formatUserError(err, "Could not finalize Google sign-in. Your marks are safe."),
            });
            await syncFromServer();
          } finally {
            setLoading(false);
          }
        })();
      } else if (authOutcome === "conflict") {
        // Verify pending HttpOnly conflict cookie server-side before opening modal (blocks spoofed ?auth=conflict links)
        void (async () => {
          try {
            await previewGoogleMerge();
            setGoogleConflictOpen(true);
          } catch {
            /* ignore spoofed or expired conflict query param */
          } finally {
            void syncFromServer();
          }
        })();
      } else {
        setAuthBanner({
          tone: "error",
          text: formatGoogleAuthError(authReason),
        });
        void syncFromServer();
      }
    } else if (!authOutcome && hasPendingFirebaseRedirect() && !authOutcomeHandledRef.current) {
      authOutcomeHandledRef.current = true;
      void (async () => {
        try {
          const fbRes = await consumeFirebaseRedirectResult();
          if (!fbRes) {
            await syncFromServer();
            return;
          }
          if (fbRes.kind === "cancelled") {
            setAuthBanner({
              tone: "error",
              text: formatGoogleAuthError("cancelled"),
            });
            await syncFromServer();
            return;
          }
          if (fbRes.kind === "error") {
            setAuthBanner({
              tone: "error",
              text: formatGoogleAuthError(fbRes.reason),
            });
            await syncFromServer();
            return;
          }
          const exchanged = await exchangeFirebaseGoogleToken(fbRes.idToken);
          applyAuthOutcomeResult(
            exchanged.outcome,
            exchanged.outcome === "conflict"
              ? undefined
              : {
                  profileId: exchanged.profileId,
                  dashboard: exchanged.dashboard,
                  profileChanged: exchanged.profileChanged,
                }
          );
        } catch (err) {
          setAuthBanner({
            tone: "error",
            text: formatUserError(err, "Could not finalize Google sign-in. Your marks are safe."),
          });
          await syncFromServer();
        } finally {
          setLoading(false);
        }
      })();
    } else if (!authOutcome && !authOutcomeHandledRef.current) {
      void syncFromServer();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushAllPending(true);
      } else if (document.visibilityState === "visible") {
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          if (!serverSyncedOnceRef.current) {
            void syncFromServer();
          } else if (hasPendingDrafts()) {
            flushAllPending(false);
          } else if (Date.now() - lastServerSyncAtRef.current >= 30_000) {
            void syncFromServer();
          }
        }
      }
    };
    const onPageHide = () => flushAllPending(true);
    const onBeforeUnload = () => flushAllPending(true);
    const onOnline = () => {
      setIsOffline(false);
      if (!serverSyncedOnceRef.current) {
        void syncFromServer();
      } else {
        flushAllPending(false);
      }
    };
    const onOffline = () => {
      setIsOffline(true);
      Object.values(saveTimers.current).forEach(clearTimeout);
      recomputeSaveState();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === TRIMESTER_KEY && e.newValue) {
        const parsed = Number(e.newValue);
        if (Number.isInteger(parsed) && parsed >= 1) setTrimester(parsed);
      } else if (e.key === null || e.key === DEVICE_ID_KEY || e.key === PROFILE_ID_KEY) {
        if (e.key === null || e.oldValue !== e.newValue) {
          cancelPendingSyncState();
          syncEpochRef.current += 1;
          if (e.key === null || e.newValue === null || (dashboardSnapshotRef.current && e.newValue !== dashboardSnapshotRef.current.profileId)) {
            dashboardSnapshotRef.current = null;
          }
          void syncFromServer();
        }
      } else if (
        (e.key === PENDING_MARKS_KEY ||
          e.key === PENDING_EXTRA_KEY ||
          e.key === DASHBOARD_CACHE_KEY) &&
        dashboardSnapshotRef.current
      ) {
        const owner = localStorage.getItem(PENDING_OWNER_KEY);
        if (owner && owner !== dashboardSnapshotRef.current.profileId) return;
        pendingMarksRef.current = readPlainObjectStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
        pendingExtraRef.current = readPlainObjectStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});
        const latest = readDashboardCache()?.data ?? dashboardSnapshotRef.current;
        applyDashboardSnapshot(latest, { fromServer: false });
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("storage", onStorage);

    return () => {
      syncChannelRef.current?.close();
      syncChannelRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("storage", onStorage);
    };
  }, [
    applyAuthOutcomeResult,
    applyDashboardSnapshot,
    cancelPendingSyncState,
    flushAllPending,
    hasPendingDrafts,
    recomputeSaveState,
    syncFromServer,
  ]);

  const scheduleDraftFlush = useCallback(
    (key: string, flushFn: () => void) => {
      clearTimeout(saveTimers.current[key]);
      if (failedKeysRef.current[key] === "auth_error") {
        recomputeSaveState();
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setIsOffline(true);
        failedKeysRef.current[key] = "offline";
        recomputeSaveState();
        return;
      }
      setSaveState("saving");
      saveTimers.current[key] = setTimeout(flushFn, 400);
    },
    [recomputeSaveState]
  );

  const handleBatchChange = useCallback(
    (subjectCode: string, patch: Partial<Marks>, skipUndo = false) => {
      if (!isSafeRecordKey(subjectCode)) return;
      const effectiveProfileId =
        profileId ?? (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
      if (!effectiveProfileId && loadError) {
        failedKeysRef.current[subjectCode] = "rejected";
        setSyncNotice("Session not ready yet — tap Retry sync to connect before saving marks.");
        recomputeSaveState();
        return;
      }

      if (failedKeysRef.current[subjectCode] === "rejected") {
        delete failedKeysRef.current[subjectCode];
      }
      if (!Object.values(failedKeysRef.current).includes("rejected")) {
        setSyncNotice(null);
      }

      const prevSubjectMarks = marksRef.current[subjectCode];
      const primary = findPrimaryChangedField(patch);
      if (!skipUndo && primary) {
        const prevVal = readPatchFieldVal(prevSubjectMarks, primary.key);
        if (prevVal !== primary.val) {
          const subjectObj = allSubjectsRef.current.find((subj) => subj.code === subjectCode);
          const splitUp =
            Array.isArray(subjectObj?.split_up) && subjectObj.split_up.length > 0
              ? subjectObj.split_up
              : getDefaultSplitUp(subjectCode);
          const comp = splitUp.find((c) => c.key === primary.key);
          const compLabel = comp?.shortLabel || comp?.label || primary.key.toUpperCase();
          const targetKey = `subject:${subjectCode}:${primary.key}`;
          const capturedPrevPatch = extractPrevPatch(prevSubjectMarks, patch);
          const nextId = ++undoSeqRef.current;
          setUndoEntry((current) => {
            const reusePrevPatch =
              current && current.kind === "subject" && current.targetKey === targetKey && current.prevPatch
                ? current.prevPatch
                : capturedPrevPatch;
            const displayPrev = readPatchFieldVal(reusePrevPatch, primary.key);
            if (displayPrev === primary.val) return null;
            const detail =
              primary.val == null
                ? `Cleared (was ${formatUndoNum(displayPrev)})`
                : displayPrev == null
                  ? `Set to ${formatUndoNum(primary.val)}`
                  : `${formatUndoNum(displayPrev)} → ${formatUndoNum(primary.val)}`;
            return {
              id: nextId,
              targetKey,
              kind: "subject",
              subjectCode,
              label: `${compLabel} · ${subjectCode}`,
              detail,
              prevPatch: reusePrevPatch,
            };
          });
        }
      }

      mutationEpochRef.current += 1;
      const nextMarksMap: MarksMap = {
        ...marksRef.current,
        [subjectCode]: mergeMarksPatch(prevSubjectMarks, patch),
      };
      marksRef.current = nextMarksMap;
      setMarks(nextMarksMap);

      const mergedSubjectPending = mergeMarksPatch(pendingMarksRef.current[subjectCode], patch);
      pendingMarksRef.current = {
        ...pendingMarksRef.current,
        [subjectCode]: mergedSubjectPending,
      };
      const storedLatest = readPlainObjectStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
      storedLatest[subjectCode] = mergeMarksPatch(storedLatest[subjectCode], patch);
      if (effectiveProfileId) {
        localStorage.setItem(PENDING_OWNER_KEY, effectiveProfileId);
      }
      writeJsonStorage(PENDING_MARKS_KEY, storedLatest);
      syncChannelRef.current?.postMessage({ type: "drafts-updated" });
      scheduleDraftFlush(subjectCode, () => {
        void flushSubject(subjectCode);
      });
    },
    [profileId, loadError, flushSubject, recomputeSaveState, scheduleDraftFlush]
  );

  const handleMcqChange = useCallback(
    (subjectCode: string, mcqField: keyof Marks, value: number | null) => {
      const nextSubject = { ...(marksRef.current[subjectCode] ?? {}), [mcqField]: value };
      const cpVal = computeMcqClassParticipation(nextSubject);
      handleBatchChange(subjectCode, {
        [mcqField]: value,
        class_participation: cpVal,
      });
    },
    [handleBatchChange]
  );

  const handleChange = useCallback(
    (subjectCode: string, field: keyof Marks, value: number | null) => {
      handleBatchChange(subjectCode, { [field]: value });
    },
    [handleBatchChange]
  );

  const handleExtraChange = useCallback(
    (val: number | null, key?: string, skipUndo = false) => {
      if (!key) return;
      const effectiveProfileId =
        profileId ??
        (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
      if (!effectiveProfileId && loadError) {
        failedKeysRef.current[`extra_${key}`] = "rejected";
        setSyncNotice("Session not ready yet — tap Retry sync to connect before saving marks.");
        recomputeSaveState();
        return;
      }
      const extraKey = key as ExtraKey;
      const timerKey = `extra_${extraKey}`;
      if (failedKeysRef.current[timerKey] === "rejected") {
        delete failedKeysRef.current[timerKey];
      }
      if (!Object.values(failedKeysRef.current).includes("rejected")) {
        setSyncNotice(null);
      }
      const prevExtraVal = extraMarksRef.current[extraKey] ?? null;
      if (!skipUndo && prevExtraVal !== val) {
        const itemLabel = extraItems.find((it) => it.key === extraKey)?.shortLabel || extraKey.toUpperCase();
        const targetKey = `extra:${extraKey}`;
        const nextId = ++undoSeqRef.current;
        setUndoEntry((current) => {
          const basePrev =
            current && current.kind === "extra" && current.targetKey === targetKey
              ? (current.prevExtraValue ?? null)
              : prevExtraVal;
          if (basePrev === val) return null;
          const detail =
            val == null
              ? `Cleared (was ${formatUndoNum(basePrev)})`
              : basePrev == null
                ? `Set to ${formatUndoNum(val)}`
                : `${formatUndoNum(basePrev)} → ${formatUndoNum(val)}`;
          return {
            id: nextId,
            targetKey,
            kind: "extra",
            extraKey,
            label: `Extra · ${itemLabel}`,
            detail,
            prevExtraValue: basePrev,
          };
        });
      }

      mutationEpochRef.current += 1;
      setExtraMarks((prev) => {
        const next = { ...prev, [extraKey]: val };
        extraMarksRef.current = next;
        return next;
      });
      pendingExtraRef.current = {
        ...pendingExtraRef.current,
        [extraKey]: val,
      };
      const storedLatest = readPlainObjectStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});
      storedLatest[extraKey] = val;
      if (effectiveProfileId) {
        localStorage.setItem(PENDING_OWNER_KEY, effectiveProfileId);
      }
      writeJsonStorage(PENDING_EXTRA_KEY, storedLatest);
      syncChannelRef.current?.postMessage({ type: "drafts-updated" });
      scheduleDraftFlush(timerKey, () => {
        void flushExtra(extraKey);
      });
    },
    [extraItems, profileId, loadError, flushExtra, recomputeSaveState, scheduleDraftFlush]
  );

  const handleUndo = useCallback(() => {
    setUndoEntry((entry) => {
      if (!entry) return null;
      if (entry.kind === "subject" && entry.subjectCode && entry.prevPatch) {
        handleBatchChange(entry.subjectCode, entry.prevPatch, true);
      } else if (entry.kind === "extra" && entry.extraKey) {
        handleExtraChange(entry.prevExtraValue ?? null, entry.extraKey, true);
      }
      return null;
    });
  }, [handleBatchChange, handleExtraChange]);

  const handleSidebarExportCsv = useCallback(() => {
    const csv = buildStudentMarksCsv({
      subjects,
      marks,
      extraMarks,
      profileName,
      profileRegNo,
      scope: "trimester",
      activeTrimester: trimester,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvFile(`scoretracker-trimester-${trimester}-${stamp}.csv`, csv);
    setSidebarExported(true);
    if (sidebarExportTimerRef.current != null) window.clearTimeout(sidebarExportTimerRef.current);
    sidebarExportTimerRef.current = window.setTimeout(() => setSidebarExported(false), 1800);
  }, [subjects, marks, extraMarks, profileName, profileRegNo, trimester]);

  useEffect(() => {
    if (!undoEntry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
        const active = document.activeElement as HTMLElement | null;
        const tag = active?.tagName?.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || active?.isContentEditable) {
          return;
        }
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undoEntry, handleUndo]);

  const availableTrimesters = useMemo(
    () => [...new Set(allSubjects.map((s) => s.trimester))].sort((a, b) => a - b),
    [allSubjects]
  );

  const trimestersToShow = availableTrimesters.length > 0 ? availableTrimesters : [1, 2];

  const subjectGrades = useMemo(
    () =>
      subjects.map((s) => ({
        subject: s,
        grade: computeGrade(marks[s.code] ?? STABLE_EMPTY_MARKS, s.split_up),
        color: getSubjectColor(s.code, s.color_hex),
      })),
    [subjects, marks]
  );

  const overall = useMemo(() => {
    if (subjectGrades.length === 0) return 0;
    let sum = 0;
    for (const item of subjectGrades) {
      sum += item.grade.percentage;
    }
    return sum / subjectGrades.length;
  }, [subjectGrades]);

  const statusMarkState: StatusMarkStatus =
    saveState === "saving"
      ? "running"
      : saveState === "saved"
        ? "done"
        : saveState === "error" || saveState === "auth_error"
          ? "failed"
          : "pending";
  const statusMarkColor = saveState === "offline" ? "#fcd34d" : "rgba(255, 255, 255, 0.5)";

  const showGoogleNudge = useMemo(() => {
    if (!googleAuthEnabled || googleLinked || googleNudgeDismissed) return false;
    return Object.values(marks).some(hasEnteredMarks);
  }, [googleAuthEnabled, googleLinked, googleNudgeDismissed, marks]);

  const showPinNudge = useMemo(() => {
    if (showGoogleNudge || hasRecoveryPin || hasRecoveryKey || googleLinked || pinNudgeDismissed) return false;
    if (profileName || profileRegNo) return true;
    return Object.values(marks).some(hasEnteredMarks);
  }, [showGoogleNudge, hasRecoveryPin, hasRecoveryKey, googleLinked, pinNudgeDismissed, profileName, profileRegNo, marks]);

  if (loading) {
    return <DashboardSkeleton initialSubjects={initialSubjects} />;
  }

  if (loadError) {
    return (
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 pb-28 text-center">
        <p className="font-mono text-sm text-rose-400">{loadError}</p>
        <p className="mt-2 text-xs text-white/50">
          {loadErrorIsNetwork
            ? "Check your internet connection and retry. Your saved local drafts stay safe."
            : "If this device session expired or mismatched, recover your existing profile or start a fresh session."}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              setLoadError(null);
              void syncFromServer();
            }}
            className="btn-press inline-flex h-9 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white/85 transition-colors hover:bg-white/10"
          >
            Retry
          </button>
          {!loadErrorIsNetwork && googleAuthEnabled && (
            <button
              type="button"
              onClick={() => {
                if (hasPendingDrafts()) {
                  setResetConfirm(true);
                  return;
                }
                void resetBrowserSession().then(() => {
                  window.location.assign("/?startGoogle=1");
                });
              }}
              className="btn-press inline-flex h-9 items-center justify-center gap-2 rounded-full border border-white/20 bg-white/[0.08] px-4 text-xs font-medium text-white transition-colors hover:border-white/35 hover:bg-white/[0.14]"
            >
              <GoogleIcon className="h-3.5 w-3.5 shrink-0" />
              Sign in with Google
            </button>
          )}
          <Link
            href="/recover?force=true"
            className="btn-press inline-flex h-9 items-center justify-center rounded-full border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-4 text-xs font-medium text-white transition-colors hover:bg-[#3B48F6]/35"
          >
            Recover Account
          </Link>
          {!loadErrorIsNetwork && !resetConfirm && (
            <button
              type="button"
              onClick={() => setResetConfirm(true)}
              className="btn-press inline-flex h-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.03] px-4 text-xs text-white/60 transition-colors hover:bg-white/10 hover:text-white/85"
            >
              Reset Browser Session
            </button>
          )}
        </div>
        {resetConfirm && (
          <div className="mt-4 rounded-xl border border-rose-400/25 bg-rose-500/10 p-3 text-xs text-rose-200">
            <p className="mb-2.5">
              This unlinks this browser and discards any unsynced local marks. Continue?
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => setResetConfirm(false)}
                className="inline-flex h-8 items-center justify-center rounded-full border border-white/15 px-3.5 text-xs text-white/75 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void resetBrowserSession().then(() => window.location.reload());
                }}
                className="inline-flex h-8 items-center justify-center rounded-full bg-rose-500/30 px-3.5 text-xs font-semibold text-rose-100 hover:bg-rose-500/45"
              >
                Confirm Reset
              </button>
              {googleAuthEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    void resetBrowserSession().then(() => {
                      window.location.assign("/?startGoogle=1");
                    });
                  }}
                  className="inline-flex h-8 items-center justify-center rounded-full border border-white/20 bg-white/[0.1] px-3.5 text-xs font-semibold text-white hover:bg-white/[0.18]"
                >
                  Reset &amp; Sign in with Google
                </button>
              )}
            </div>
          </div>
        )}
      </main>
    );
  }

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto min-h-screen max-w-2xl px-4 pb-36 pt-6 sm:px-6 lg:max-w-6xl lg:px-8">
      {/* Two-column layout: main content left, sticky sidebar right (lg+) */}
      <div className="lg:grid lg:grid-cols-[1fr_300px] lg:gap-8 xl:grid-cols-[1fr_320px]">

        {/* ── LEFT COLUMN: header + cards ── */}
        <div className="min-w-0">
      {/* Minimal Header */}
      <header ref={headerRef} className={`relative mb-6 ${trimesterOpen || profileModalOpen || analyticsOpen || syncOpen ? "z-50" : "z-30"}`}>
        {/* Row 1: Single-line brand + quiet profile chip expanding in-place */}
        <div className={`relative flex items-center justify-between gap-3 border-b border-white/[0.07] pb-4 ${profileModalOpen ? "z-40" : "z-20"}`}>
          <RotatingBrandHeader as="h1" />

          <ExpandShell
            open={profileModalOpen}
            onOpenChange={(next) => {
              if (next) {
                openProfileModal(1);
              } else {
                if (!profileName && !profileRegNo) {
                  localStorage.setItem(PROFILE_PROMPT_DISMISSED_KEY, "true");
                }
                setProfileModalOpen(false);
              }
            }}
            align="right"
            openWidth={448}
            closedRadius={999}
            openRadius={18}
            closedBg="rgba(255,255,255,0.04)"
            closedBorderColor="rgba(255,255,255,0.09)"
            openBg="#2C2B30"
            openBorderColor="rgba(255,255,255,0.14)"
            triggerClassName="max-w-[140px] gap-2 rounded-full pl-1.5 pr-3 text-xs text-white/80 hover:text-white sm:max-w-[260px]"
            triggerTitle={
              profileName || profileRegNo
                ? `${profileName ?? ""}${profileRegNo ? ` (${profileRegNo})` : ""}`.trim()
                : "Add your details"
            }
            triggerKey={`${profileName ?? ""}|${profileRegNo ?? ""}|${googleEmail ?? ""}|${googleLinked}`}
            onMouseEnterTrigger={preloadProfileModal}
            onFocusTrigger={preloadProfileModal}
            openTitle={profileModalConfig.mode === "onboarding" ? "Set Up Your Profile" : "Edit Profile"}
            openSubtitle={profileModalConfig.mode === "onboarding" ? "Quick Setup" : "Profile Settings"}
            openTitleId="profile-modal-title"
            canClose={() => !profileBusy}
            triggerContent={
              <>
                <span
                  aria-hidden="true"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#9B6BFF]/20 font-mono text-[11px] font-semibold uppercase text-[#D8C5FF]"
                >
                  {(
                    profileName?.trim()?.[0] ||
                    profileRegNo?.trim()?.[0] ||
                    (googleLinked ? googleEmail?.trim()?.[0] || "G" : "+")
                  ).toUpperCase()}
                </span>
                <span className="truncate">
                  {profileName || profileRegNo ? (
                    <>
                      <span className="font-medium text-white/90">{profileName || "Student"}</span>
                      {profileRegNo && (
                        <span className="ml-1.5 font-mono text-[10px] text-white/45">
                          {profileRegNo}
                        </span>
                      )}
                    </>
                  ) : googleLinked ? (
                    <span className="font-medium text-white/90">
                      {googleEmail ? googleEmail.split("@")[0] : "Google Account"}
                    </span>
                  ) : (
                    <span className="font-medium">Add Profile</span>
                  )}
                </span>
              </>
            }
          >
            {(requestClose) => (
              <ProfileModal
                embedded
                defaultName={profileName || ""}
                defaultRegNo={profileRegNo || ""}
                hasRecoveryPin={hasRecoveryPin}
                hasRecoveryKey={hasRecoveryKey}
                googleAuthEnabled={googleAuthEnabled}
                googleAuthProvider={googleAuthProvider}
                googleLinked={googleLinked}
                googleEmail={googleEmail}
                hasSession={Boolean(profileId)}
                isOffline={isOffline}
                mode={profileModalConfig.mode}
                initialStep={profileModalConfig.initialStep}
                onBusyChange={setProfileBusy}
                onFlushPending={() => flushAllPending(false)}
                onStartGoogleSignIn={async () => {
                  setProfileModalOpen(false);
                  await handleDirectGoogleSignIn();
                }}
                onGoogleUnlinked={() => {
                  setGoogleLinked(false);
                  setGoogleEmail(null);
                  if (dashboardSnapshotRef.current) {
                    const nextSnap: DashboardResponse = {
                      ...dashboardSnapshotRef.current,
                      profile: {
                        ...dashboardSnapshotRef.current.profile,
                        googleLinked: false,
                        googleEmail: null,
                      },
                    };
                    dashboardSnapshotRef.current = nextSnap;
                    writeDashboardCache(nextSnap);
                  }
                  setAuthBanner({
                    tone: "ok",
                    text: "Google account unlinked. Your marks stay safe on this profile.",
                  });
                }}
                onClose={requestClose}
                onSaved={(name, regNo, pinSaved) => {
                  const nextName = name.trim() || null;
                  const nextRegNo = regNo.trim() || null;
                  setProfileName(nextName);
                  setProfileRegNo(nextRegNo);
                  const nextHasPin = pinSaved ?? hasRecoveryPin;
                  if (pinSaved !== undefined) setHasRecoveryPin(pinSaved);
                  if (dashboardSnapshotRef.current) {
                    const nextSnap: DashboardResponse = {
                      ...dashboardSnapshotRef.current,
                      profile: {
                        ...dashboardSnapshotRef.current.profile,
                        name: nextName,
                        reg_no: nextRegNo,
                        hasRecoveryPin: nextHasPin,
                      },
                    };
                    dashboardSnapshotRef.current = nextSnap;
                    writeDashboardCache(nextSnap);
                  }
                  setProfileModalOpen(false);
                }}
              />
            )}
          </ExpandShell>
        </div>

        {/* Row 2: Calm summary + trimester switcher */}
        <div className={`relative mt-5 flex flex-wrap items-center justify-between gap-3 sm:items-end ${trimesterOpen ? "z-40" : "z-20"}`}>
          <div className="min-w-0">
            <div className="flex items-baseline gap-1 lg:hidden">
              <span className="font-mono text-2xl font-bold tabular-nums leading-none text-white">
                {overall.toFixed(1)}
              </span>
              <span className="font-mono text-xs text-white/40">/100</span>
            </div>
            <p className="mt-1 hidden font-mono text-[11px] uppercase tracking-wider text-white/55 lg:mt-0 lg:block">
              Avg <span className="font-semibold tabular-nums text-white/85">{overall.toFixed(1)}</span>/100
            </p>
          </div>

          {/* Trimester switcher */}
          <TrimesterSelect
            trimesters={trimestersToShow}
            value={trimester}
            onChange={switchTrimester}
            align="right"
            size="md"
            ariaLabel="Select Trimester"
            onOpenChange={(next) => { if (next) openPanel("trimester"); else setTrimesterOpen(false); }}
          />

        </div>

        {/* Row 3: Uniform h-9 action row (2x2 grid on mobile, original flex row on sm+) */}
        <div className={`relative mt-4 grid grid-cols-2 gap-2 border-b border-white/[0.06] pb-5 sm:flex sm:flex-wrap sm:items-center sm:justify-between ${analyticsOpen || syncOpen ? "z-40" : "z-10"}`}>
          <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2">
            <ExpandShell
              open={analyticsOpen}
              onOpenChange={(next) => (next ? openPanel("analytics") : setAnalyticsOpen(false))}
              align="left"
              fullWidthOnMobile
              openWidth={720}
              closedRadius={10}
              openRadius={18}
              closedBg="#3B48F6"
              closedBorderColor="rgba(59,72,246,0.65)"
              openBg="#2C2B30"
              openBorderColor="rgba(255,255,255,0.14)"
              triggerClassName="gap-1.5 rounded-[10px] px-2.5 text-xs font-semibold text-white hover:brightness-110 sm:px-3.5"
              onMouseEnterTrigger={preloadAnalyticsModal}
              onFocusTrigger={preloadAnalyticsModal}
              openTitle="Performance Analytics"
              openTitleId="analytics-modal-title"
              bodyClassName="max-h-[min(80dvh,680px)] overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:p-5"
              triggerContent={
                <>
                  <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  <span>Analytics</span>
                </>
              }
            >
              {(requestClose) => (
                <AnalyticsModal
                  embedded
                  subjects={subjects}
                  allSubjects={allSubjects}
                  activeTrimester={trimester}
                  marks={marks}
                  extraMarks={extraMarks}
                  profileName={profileName}
                  profileRegNo={profileRegNo}
                  targetPct={targetPct}
                  onTargetPctChange={handleTargetPctChange}
                  onClose={requestClose}
                />
              )}
            </ExpandShell>
            <ExpandShell
              open={syncOpen}
              onOpenChange={(next) => (next ? openPanel("sync") : setSyncOpen(false))}
              align="left"
              fullWidthOnMobile
              openWidth={384}
              closedRadius={10}
              openRadius={18}
              closedBg="#2C2B30"
              closedBorderColor="rgba(255,255,255,0.1)"
              openBg="#2C2B30"
              openBorderColor="rgba(255,255,255,0.14)"
              triggerClassName="gap-1.5 rounded-[10px] px-2.5 text-xs font-medium text-[#F4F4F6] hover:text-white sm:px-3.5"
              onMouseEnterTrigger={preloadSyncModal}
              onFocusTrigger={preloadSyncModal}
              openTitle="Sync device"
              openTitleId="sync-modal-title"
              canClose={() => !syncBusy}
              bodyClassName="max-h-[min(78dvh,600px)] overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:p-5"
              triggerContent={
                <>
                  <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#00C8FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                    />
                  </svg>
                  <span>Sync device</span>
                </>
              }
            >
              {(requestClose) => (
                <SyncModal
                  embedded
                  hasRecoveryKey={hasRecoveryKey}
                  hasSession={Boolean(profileId)}
                  isOffline={isOffline}
                  hasPendingEdits={hasPendingDrafts()}
                  onBusyChange={setSyncBusy}
                  onFlushPending={() => flushAllPending(false)}
                  onLinked={cancelPendingSyncState}
                  onClose={requestClose}
                  onRecoveryKeyGenerated={() => setHasRecoveryKey(true)}
                  onSynced={() => {
                    window.location.reload();
                  }}
                />
              )}
            </ExpandShell>
            <Link
              href="/subjects"
              className={`btn-press inline-flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-white/[0.1] bg-[#2C2B30] px-2.5 text-xs font-medium text-[#F4F4F6] transition-[background-color,border-color,color,transform] hover:border-white/25 hover:bg-[#36353B] sm:w-auto sm:px-3.5 ${
                !(googleAuthEnabled || googleLinked) ? "col-span-2 sm:col-span-1" : ""
              }`}
            >
              <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
              Edit Subjects
            </Link>
          </div>

          {(googleAuthEnabled || googleLinked) && (
            <button
              type="button"
              disabled={!googleLinked && googleRedirecting}
              onMouseEnter={googleLinked ? preloadProfileModal : undefined}
              onFocus={googleLinked ? preloadProfileModal : undefined}
              onClick={() => {
                if (googleLinked) {
                  openProfileModal(1, "edit");
                } else {
                  void handleDirectGoogleSignIn();
                }
              }}
              title={
                googleLinked
                  ? `Synced with Google${googleEmail ? ` (${googleEmail})` : ""}`
                  : "Optional — keep using this browser locally or back up marks with Google"
              }
              className={`btn-press inline-flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-[10px] border px-2.5 text-[11.5px] font-medium transition-[background-color,border-color,color,transform] disabled:opacity-50 sm:w-auto sm:gap-2 sm:px-3.5 sm:text-xs ${
                googleLinked
                  ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20"
                  : "border-white/[0.15] bg-white/[0.06] text-white hover:border-white/30 hover:bg-white/[0.12]"
              }`}
            >
              {(!googleRedirecting || googleLinked) && <GoogleIcon className="h-4 w-4 shrink-0" />}
              <span className="truncate whitespace-nowrap">
                {googleLinked
                  ? "Synced with Google"
                  : googleRedirecting
                    ? "Redirecting…"
                    : "Sign in with Google"}
              </span>
            </button>
          )}
        </div>
      </header>

      {(isOffline || saveState === "offline" || saveState === "auth_error" || saveState === "error" || syncNotice) && (
        <div
          role="status"
          className={`mb-5 flex flex-col gap-3 rounded-2xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${
            saveState === "auth_error" || (saveState === "error" && syncNotice)
              ? "border-rose-400/30 bg-rose-500/[0.08]"
              : "border-amber-400/25 bg-amber-500/[0.08]"
          }`}
        >
          <div className="min-w-0 sm:flex-1">
            <p className={`text-xs font-medium ${saveState === "auth_error" || (saveState === "error" && syncNotice) ? "text-rose-100" : "text-amber-100"}`}>
              {saveState === "auth_error"
                ? "Session expired or revoked"
                : syncNotice
                ? syncNotice
                : saveState === "error"
                ? "Sync issue — retrying automatically"
                : "Offline — showing cached data"}
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-white/60">
              {saveState === "auth_error"
                ? "Recover your account to resume syncing marks across devices."
                : syncNotice
                ? "The rejected change was not saved. Check the value or retry syncing."
                : isOffline || saveState === "offline" || saveState === "error"
                ? "Edits are saved on this device and will sync automatically once connected."
                : "Please check the entered value and try again."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            {saveState === "auth_error" ? (
              <>
                {googleAuthEnabled && !authErrorResetConfirm && (
                  <button
                    type="button"
                    onClick={() => {
                      if (hasPendingDrafts()) {
                        setAuthErrorResetConfirm(true);
                        return;
                      }
                      void resetBrowserSession().then(() => {
                        window.location.assign("/?startGoogle=1");
                      });
                    }}
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-white/20 bg-white/[0.08] px-3 text-xs font-medium text-white hover:bg-white/[0.14]"
                  >
                    <GoogleIcon className="h-3.5 w-3.5 shrink-0" />
                    Sign in
                  </button>
                )}
                {googleAuthEnabled && authErrorResetConfirm && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        void resetBrowserSession().then(() => {
                          window.location.assign("/?startGoogle=1");
                        });
                      }}
                      className="inline-flex h-8 items-center justify-center rounded-full bg-rose-500/30 px-3 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/45"
                    >
                      Discard &amp; Sign in
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthErrorResetConfirm(false)}
                      className="inline-flex h-8 items-center justify-center rounded-full border border-white/15 px-2.5 text-[11px] text-white/70 hover:bg-white/10"
                    >
                      Cancel
                    </button>
                  </>
                )}
                <Link
                  href="/recover?force=true"
                  className="inline-flex h-8 items-center justify-center rounded-full border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-3 font-mono text-[11px] font-semibold text-white hover:bg-[#3B48F6]/35"
                >
                  Recover
                </Link>
              </>
            ) : (isOffline || saveState === "offline" || saveState === "error" || hasPendingDrafts()) ? (
              <button
                type="button"
                onClick={() => {
                  for (const k of Object.keys(failedKeysRef.current)) {
                    if (failedKeysRef.current[k] === "rejected") {
                      delete failedKeysRef.current[k];
                    }
                  }
                  setSyncNotice(null);
                  if (!serverSyncedOnceRef.current || !hasPendingDrafts()) {
                    void syncFromServer();
                  } else {
                    flushAllPending(false);
                  }
                }}
                className="inline-flex h-8 items-center justify-center rounded-full border border-amber-300/30 bg-amber-500/15 px-3 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                Retry sync
              </button>
            ) : null}
            {syncNotice && (
              <button
                type="button"
                onClick={() => {
                  setSyncNotice(null);
                  for (const k of Object.keys(failedKeysRef.current)) {
                    if (failedKeysRef.current[k] === "rejected") {
                      delete failedKeysRef.current[k];
                    }
                  }
                  recomputeSaveState();
                }}
                className="inline-flex h-8 items-center justify-center rounded-full px-2.5 font-mono text-[11px] text-white/50 hover:bg-white/5 hover:text-white"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {authBanner && (
        <div
          role={authBanner.tone === "error" ? "alert" : "status"}
          className={`mb-5 flex flex-col gap-2.5 rounded-2xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${
            authBanner.tone === "ok"
              ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-100"
              : "border-rose-400/35 bg-rose-500/12 text-rose-100"
          }`}
        >
          <p className="min-w-0 text-xs leading-relaxed sm:flex-1">{authBanner.text}</p>
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            {authBanner.action === "google_signin" && (
              <button
                type="button"
                disabled={googleRedirecting}
                onClick={() => {
                  setAuthBanner(null);
                  void handleDirectGoogleSignIn();
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-white/25 bg-white/10 px-3 text-[11px] font-semibold text-white hover:bg-white/20 disabled:opacity-50"
              >
                <GoogleIcon className="h-3 w-3 shrink-0" />
                Continue with Google
              </button>
            )}
            <button
              type="button"
              onClick={() => setAuthBanner(null)}
              className="inline-flex h-7 items-center rounded-full px-2.5 font-mono text-[10px] text-white/65 hover:bg-white/10 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {showGoogleNudge && (
        <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-[#3B48F6]/35 bg-[#3B48F6]/12 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 sm:flex-1">
            <p className="text-xs font-medium text-white">
              Back up your marks with Google (optional)
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-white/65">
              Keep your grades across cleared cookies, browsers, and phones. Your current marks sync automatically.
            </p>
          </div>
          <div className="flex items-center gap-2 sm:shrink-0">
            <button
              type="button"
              disabled={googleRedirecting}
              onClick={() => {
                void handleDirectGoogleSignIn();
              }}
              className="btn-press inline-flex h-9 flex-1 items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/[0.08] px-3.5 text-xs font-semibold text-white transition-colors hover:border-white/35 hover:bg-white/[0.14] disabled:opacity-50 sm:flex-initial"
            >
              {!googleRedirecting && <GoogleIcon className="h-3.5 w-3.5 shrink-0" />}
              <span className="whitespace-nowrap">
                {googleRedirecting ? "Redirecting…" : "Sign in with Google"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(GOOGLE_NUDGE_DISMISSED_KEY, "true");
                setGoogleNudgeDismissed(true);
              }}
              className="inline-flex h-8 items-center justify-center rounded-full px-2.5 font-mono text-[11px] text-white/45 hover:bg-white/5 hover:text-white/75"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {showPinNudge && (
        <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-[#9B6BFF]/35 bg-[#9B6BFF]/12 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 sm:flex-1">
            <p className="text-xs font-medium text-white">
              Protect your marks against browser data clears
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-white/65">
              Set a 4–6 digit Recovery PIN so you can restore your grades on any device.
            </p>
          </div>
          <div className="flex items-center gap-2 sm:shrink-0">
            <button
              type="button"
              onMouseEnter={preloadProfileModal}
              onFocus={preloadProfileModal}
              onClick={() => {
                openProfileModal(3, undefined, true);
              }}
              className="inline-flex h-8 flex-1 items-center justify-center rounded-full border border-[#3B48F6]/60 bg-[#3B48F6] px-3.5 font-mono text-[11px] font-semibold text-white hover:bg-[#303CE0] sm:flex-initial"
            >
              Set PIN
            </button>
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(PIN_NUDGE_DISMISSED_KEY, "true");
                setPinNudgeDismissed(true);
              }}
              className="inline-flex h-8 items-center justify-center rounded-full px-2.5 font-mono text-[11px] text-white/45 hover:bg-white/5 hover:text-white/75"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Subject cards */}
      <section aria-label="Subjects">
        <h2 className="sr-only">Subjects</h2>
        <div className="space-y-3">
          {subjects.map((s, i) => (
            <SubjectCard
              key={s.code}
              subject={s}
              marks={marks[s.code] ?? STABLE_EMPTY_MARKS}
              onChange={handleChange}
              onBatchChange={handleBatchChange}
              onMcqChange={handleMcqChange}
              targetPct={targetPct}
              onTargetPctChange={handleTargetPctChange}
              open={openSubjects.includes(s.code)}
              onToggle={toggleSubjectOpen}
              index={i}
            />
          ))}
        </div>
      </section>

      {/* Empty state when trimester has no subjects */}
      {subjects.length === 0 && !loading && (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 py-16 text-center">
          <p className="font-mono text-4xl text-white/10">📋</p>
          <p className="mt-3 font-serif text-lg font-semibold text-white/60">No subjects yet</p>
          <p className="mt-1 text-sm text-white/35">
            Trimester {trimester} has no active subjects.
          </p>
          <Link
            href="/subjects"
            className="btn-press mt-4 inline-flex h-9 items-center justify-center rounded-full border border-[#3B48F6]/60 bg-[#3B48F6] px-4 font-mono text-xs font-medium text-white transition-colors hover:bg-[#303CE0]"
          >
            Edit Subjects
          </Link>
        </div>
      )}

      {/* ── Extra marks (per trimester, not in analytics) ── */}
      {extraItems.length > 0 && (
        <section aria-label="Extra marks">
          <h2 className="sr-only">Extra Marks</h2>
          <div
            className="my-5"
            style={{
              borderBottom: "2px dashed rgba(255,255,255,0.12)",
            }}
          />

          <div className="space-y-3">
            {extraItems.map((item) => (
              <ExtraMarkCard
                key={item.key}
                extraKey={item.key}
                label={item.label}
                shortLabel={item.shortLabel}
                maxMarks={item.max}
                value={extraMarks[item.key] ?? null}
                accent={item.accent}
                glow={item.glow}
                onChange={handleExtraChange}
              />
            ))}
          </div>
        </section>
      )}

      {/* Save status, unobtrusive */}
      <div className="mt-6 flex items-center justify-center gap-2 text-center">
        <StatusMark
          status={statusMarkState}
          strike={false}
          size={16}
          color={statusMarkColor}
          doneColor="#34d399"
          errorColor="#fb7185"
          className="shrink-0"
        />
        <span
          className={`font-mono text-[11px] ${
            saveState === "auth_error" || (saveState === "error" && syncNotice)
              ? "text-rose-300/85"
              : saveState === "offline" || saveState === "error"
              ? "text-amber-300/80"
              : saveState === "saved"
              ? "text-emerald-300/75"
              : "text-white/40"
          }`}
        >
          {saveState === "saving" && "Saving…"}
          {saveState === "saved" && "All changes saved"}
          {saveState === "offline" && "Offline — saved locally, will sync when online"}
          {saveState === "error" && (syncNotice ? "Save failed — check notice above" : "Sync issue — saved locally, retrying…")}
          {saveState === "auth_error" && "Session expired — recover account to sync"}
          {saveState === "idle" && "Marks sync automatically across devices"}
        </span>
      </div>
        </div>{/* end left column */}

        {/* ── RIGHT SIDEBAR (lg+ only) ── */}
        <aside className="hidden lg:block">
          <div className="sticky top-6 space-y-4">

            {/* Overall score card */}
            <SidebarOverallCard
              overall={overall}
              subjectCount={subjects.length}
            />

            {/* Per-subject mini scores */}
            {subjects.length > 0 && (
              <div
                className="glass-card--static rounded-2xl p-4 sidebar-enter"
                style={{ ["--accent" as any]: "#9B6BFF", ["--glow" as any]: "rgba(155,107,255,0.22)", ["--delay" as any]: "140ms" }}
              >
                <p className="mb-3 font-mono text-[10px] uppercase tracking-widest text-white/40">Subject Scores</p>
                <div className="space-y-2.5">
                  {subjectGrades.map(({ subject: s, grade, color }) => {
                    return (
                      <div key={s.code}>
                        <div className="flex items-center justify-between mb-1">
                          <div className="min-w-0 flex-1">
                            <span className="font-mono text-[10px] font-semibold" style={{ color: color.accent }}>
                              {s.code}
                            </span>
                            <p className="truncate font-sans text-[11px] text-white/60 leading-tight">{s.full_name}</p>
                          </div>
                          <span className="ml-2 shrink-0 font-mono text-xs font-semibold tabular-nums text-white">
                            {grade.grandTotal.toFixed(1)}
                            {grade.totalMax !== 100 && (
                              <span className="text-[10px] font-normal text-white/45">/{grade.totalMax}</span>
                            )}
                          </span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                          <div className="h-full rounded-full progress-bar"
                            style={{
                              transform: `scaleX(${Math.max(0, Math.min(grade.percentage, 100)) / 100})`,
                              background: color.accent,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Quick actions */}
            <div
              className="glass-card--static rounded-2xl p-4 sidebar-enter"
              style={{ ["--accent" as any]: "#00C8FF", ["--glow" as any]: "rgba(0,200,255,0.2)", ["--delay" as any]: "200ms" }}
            >
              <p className="mb-3 font-mono text-[10px] uppercase tracking-widest text-white/40">Quick Actions</p>
              <div className="space-y-2">
                <button
                  type="button"
                  onMouseEnter={preloadAnalyticsModal}
                  onFocus={preloadAnalyticsModal}
                  onClick={() => openPanel("analytics", true)}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#9B6BFF]/45 hover:bg-[#3F3E45]"
                >
                  <svg aria-hidden="true" className="h-4 w-4 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  <span className="text-xs font-medium text-[#F4F4F6]">View Analytics</span>
                </button>
                <button
                  type="button"
                  onMouseEnter={preloadSyncModal}
                  onFocus={preloadSyncModal}
                  onClick={() => openPanel("sync", true)}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#00C8FF]/45 hover:bg-[#3F3E45]"
                >
                  <svg aria-hidden="true" className="h-4 w-4 shrink-0 text-[#00C8FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  <span className="text-xs font-medium text-[#F4F4F6]">Sync Device</span>
                </button>
                <Link
                  href="/subjects"
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#9B6BFF]/45 hover:bg-[#3F3E45]"
                >
                  <svg aria-hidden="true" className="h-4 w-4 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                  </svg>
                  <span className="text-xs font-medium text-white">Edit Subjects</span>
                </Link>
                <button
                  type="button"
                  onMouseEnter={preloadProfileModal}
                  onFocus={preloadProfileModal}
                  onClick={() => openProfileModal(1, undefined, true)}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#9B6BFF]/45 hover:bg-[#3F3E45]"
                >
                  <svg aria-hidden="true" className="h-4 w-4 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                  <span className="text-xs font-medium text-white">Edit Profile</span>
                </button>
                <button
                  type="button"
                  onClick={handleSidebarExportCsv}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.08] px-3 text-left transition-colors hover:border-emerald-400/40 hover:bg-emerald-500/[0.14]"
                >
                  {sidebarExported ? (
                    <StatusMark status="done" strike={false} size={16} doneColor="#2DD4A3" className="shrink-0" />
                  ) : (
                    <svg aria-hidden="true" className="h-4 w-4 shrink-0 text-[#2DD4A3]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
                    </svg>
                  )}
                  <span className="text-xs font-medium text-emerald-100">
                    {sidebarExported ? "Exported CSV" : "Export CSV"}
                  </span>
                </button>
              </div>
            </div>

            {/* Save status */}
            <div className="flex items-center justify-center gap-1.5 text-center">
              <StatusMark
                status={statusMarkState}
                strike={false}
                size={16}
                color={statusMarkColor}
                doneColor="#34d399"
                errorColor="#fb7185"
                className="shrink-0"
              />
              <span
                className={`font-mono text-[10px] ${
                  saveState === "auth_error" || (saveState === "error" && syncNotice)
                    ? "text-rose-300/85"
                    : saveState === "offline" || saveState === "error"
                    ? "text-amber-300/80"
                    : saveState === "saved"
                    ? "text-emerald-300/75"
                    : "text-white/35"
                }`}
              >
                {saveState === "saving" && "Saving…"}
                {saveState === "saved" && "All changes saved"}
                {saveState === "offline" && "Offline — saved locally"}
                {saveState === "error" && (syncNotice ? "Save failed" : "Retrying sync…")}
                {saveState === "auth_error" && "Session expired"}
                {saveState === "idle" && "Auto-synced across devices"}
              </span>
            </div>

          </div>
        </aside>

      </div>{/* end two-col grid */}

      {googleConflictOpen && (
        <GoogleConflictModal
          onClose={() => setGoogleConflictOpen(false)}
          onRetrySignIn={() => {
            setGoogleConflictOpen(false);
            void handleDirectGoogleSignIn();
          }}
          onResolved={(result) => {
            setGoogleConflictOpen(false);
            try {
              localStorage.setItem(PROFILE_PROMPT_DISMISSED_KEY, "true");
            } catch {
              /* ignore storage quota errors */
            }
            syncEpochRef.current += 1;
            const snapChanged = Boolean(
              dashboardSnapshotRef.current?.profileId &&
                dashboardSnapshotRef.current.profileId !== result.profileId
            );
            if (result.profileChanged || snapChanged) {
              cancelPendingSyncState();
            }
            if (result.dashboard) {
              applyDashboardSnapshot(result.dashboard, { fromServer: true });
              setAuthBanner({
                tone: "ok",
                text:
                  result.choice === "merge"
                    ? "Marks merged and synced to your Google account."
                    : "Switched this browser to your Google cloud marks.",
              });
            } else {
              dashboardSnapshotRef.current = null;
              setAuthBanner({
                tone: "ok",
                text:
                  result.choice === "merge"
                    ? "Marks merged — loading latest view…"
                    : "Switched to Google cloud — loading latest view…",
              });
              void syncFromServer();
            }
          }}
        />
      )}

      {undoEntry && (
        <UndoToast
          id={undoEntry.id}
          label={undoEntry.label}
          detail={undoEntry.detail}
          onUndo={handleUndo}
          onDismiss={() => setUndoEntry(null)}
        />
      )}

      {/* Footer */}
      <footer className="mt-12 border-t border-white/[0.06] pt-6 text-center">
        <p className="font-mono text-[11px] text-white/35">
          Developed by Philip Samuel Rajan A Y · MBAJ · MBAL4 · &copy; {new Date().getFullYear()}
        </p>
      </footer>
    </main>
  );
}
