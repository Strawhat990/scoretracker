"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import Counter from "@/components/reactbits/Counter";
import RubberSegment from "@/components/reactbits/RubberSegment";
import StatusMark, { type StatusMarkStatus } from "@/components/reactbits/StatusMark";
import { useUiSound } from "@/lib/sounds/useUiSound";

const SidebarOverallCard = memo(function SidebarOverallCard({
  trimester,
  overall,
  subjectCount,
}: {
  trimester: number;
  overall: number;
  subjectCount: number;
}) {
  return (
    <div
      className="glass-card--static rounded-[20px] bg-[#2C2B30] p-5 sidebar-enter"
      style={{ ["--delay" as string]: "80ms" }}
    >
      <p className="mb-1 font-mono text-[10px] uppercase tracking-widest text-white/45">
        MBA · Trimester {trimester}
      </p>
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
  OPEN_SUBJECTS_KEY,
  PENDING_EXTRA_KEY,
  PENDING_MARKS_KEY,
  PIN_NUDGE_DISMISSED_KEY,
  PROFILE_DRAFT_KEY,
  PROFILE_ID_KEY,
  PROFILE_PROMPT_DISMISSED_KEY,
  TRIMESTER_STORAGE_KEY,
  clearRevokedDeviceSession,
  ensureSession,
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
  hasEnteredMarks,
} from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import type { ProfileModalMode, ProfileStep } from "@/components/ProfileModal";
import SubjectCard from "@/components/SubjectCard";
import ExtraMarkCard from "@/components/ExtraMarkCard";
import { DashboardSkeleton } from "@/components/PageSkeletons";
import { OriginRect, captureOriginRect } from "@/components/useOriginTransition";

const preloadSyncModal = () => void import("@/components/SyncModal");
const preloadProfileModal = () => void import("@/components/ProfileModal");
const preloadAnalyticsModal = () => void import("@/components/AnalyticsModal");

const SyncModal = dynamic(() => import("@/components/SyncModal"), { ssr: false });
const ProfileModal = dynamic(() => import("@/components/ProfileModal"), { ssr: false });
const AnalyticsModal = dynamic(() => import("@/components/AnalyticsModal"), {
  ssr: false,
  loading: () => null,
});

/** Extra marks items — these don't participate in analytics. */
type ExtraMarksMap = Record<string, number | null>;
type MarksMap = Record<string, Partial<Marks>>;
type PendingMarksDrafts = Record<string, Partial<Marks>>;
type PendingExtraDrafts = Partial<Record<ExtraKey, number | null>>;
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

export default function DashboardClient({
  initialSubjects = [],
}: {
  initialSubjects?: Subject[];
}) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadErrorIsNetwork, setLoadErrorIsNetwork] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [allSubjects, setAllSubjects] = useState<Subject[]>(initialSubjects);
  const [marks, setMarks] = useState<MarksMap>({});
  const [extraMarks, setExtraMarks] = useState<ExtraMarksMap>(() => createEmptyExtraMarksMap());
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncOrigin, setSyncOrigin] = useState<OriginRect | null>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileOrigin, setProfileOrigin] = useState<OriginRect | null>(null);
  const [profileModalConfig, setProfileModalConfig] = useState<{
    mode: ProfileModalMode;
    initialStep: ProfileStep;
  }>({ mode: "onboarding", initialStep: 1 });
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [analyticsOrigin, setAnalyticsOrigin] = useState<OriginRect | null>(null);
  const [profileName, setProfileName] = useState<string | null>(null);
  const [profileRegNo, setProfileRegNo] = useState<string | null>(null);
  const [hasRecoveryPin, setHasRecoveryPin] = useState(false);
  const [hasRecoveryKey, setHasRecoveryKey] = useState(false);
  const [pinNudgeDismissed, setPinNudgeDismissed] = useState<boolean>(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [trimester, setTrimester] = useState<number>(1);
  const [trimesterOpen, setTrimesterOpen] = useState(false);
  const [openSubjects, setOpenSubjects] = useState<string[]>([]);
  const { enabled: soundEnabled, toggle: toggleSound, playTap, playTick } = useUiSound();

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
  const reauthPromiseRef = useRef<Promise<boolean> | null>(null);
  const syncEpochRef = useRef(0);
  const mutationEpochRef = useRef(0);
  const lastSubjectAckAtRef = useRef<Record<string, number>>({});
  const lastExtraAckAtRef = useRef<Record<string, number>>({});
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

  const executeQueuedSave = useCallback(
    async (
      key: string,
      keepalive: boolean,
      perform: () => Promise<void>,
      onSuccess: () => void,
      onQuarantine: () => void,
      retrySelf: () => void,
      errorFallback: string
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

      let didSucceed = false;
      let shouldFollowUp = false;

      try {
        await perform();
        retryCounts.current[key] = 0;
        delete failedKeysRef.current[key];
        setIsOffline(false);
        setSyncNotice(null);
        onSuccess();
        didSucceed = true;
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 401) {
            if (!keepalive && (await attemptReauth())) {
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
        if (queuedFlushRef.current.has(key)) {
          queuedFlushRef.current.delete(key);
          shouldFollowUp = true;
        }
        recomputeSaveState(didSucceed);
        if (shouldFollowUp && !keepalive) {
          retrySelf();
        }
      }
    },
    [attemptReauth, recomputeSaveState]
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
          savedServerResult = await saveSubjectMarks(subjectCode, snapshot, keepalive);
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
        "Some mark changes could not be saved."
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

      await executeQueuedSave(
        timerKey,
        keepalive,
        () => saveExtraMark(key, val, keepalive),
        () => {
          lastExtraAckAtRef.current[key] = Date.now();
          mutationEpochRef.current += 1;
          clearMatchingExtra();
          updateCachedSnapshotExtra(key, val);
        },
        revertAndClearExtra,
        () => {
          void flushExtra(key, false);
        },
        "Could not save extra marks."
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

      const { subjects: resolvedSubjects, marksMap, extraMap } = reconcileDashboardData(
        dashboard,
        pendingMarksRef.current,
        pendingExtraRef.current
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
        const hasAnyMarks =
          hasPendingDrafts() || Object.values(marksMap).some(hasEnteredMarks);
        if (!dashboard.profile.name && !dashboard.profile.reg_no && !promptDismissed && !hasDraft && !hasAnyMarks) {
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

  const openProfileModal = useCallback(
    (
      initialStep: ProfileStep = 1,
      explicitMode?: ProfileModalMode,
      origin: OriginRect | null = null
    ) => {
      const mode: ProfileModalMode =
        explicitMode ?? (!profileName && !profileRegNo ? "onboarding" : "edit");
      setProfileOrigin(origin);
      setProfileModalConfig({ mode, initialStep });
      setProfileModalOpen(true);
    },
    [profileName, profileRegNo]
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
    const savedTrimesterRaw = localStorage.getItem(TRIMESTER_KEY);
    const savedTrimester = savedTrimesterRaw ? Number(savedTrimesterRaw) : 1;
    if (Number.isInteger(savedTrimester) && savedTrimester >= 1) {
      setTrimester(savedTrimester);
    }
    const savedOpen = readJsonStorage<unknown>(OPEN_SUBJECTS_KEY, []);
    if (Array.isArray(savedOpen)) {
      setOpenSubjects(savedOpen.filter((x): x is string => typeof x === "string"));
    }

    // Load any un-synced local drafts first so hydration & edits never lose work
    pendingMarksRef.current = readPlainObjectStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
    pendingExtraRef.current = readPlainObjectStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});

    if (IS_DEV_UI_PREVIEW) {
      applyDashboardSnapshot(DEV_PREVIEW_DASHBOARD, { fromServer: false });
      setLoading(false);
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
          if (msg?.data?.type === "drafts-updated" && dashboardSnapshotRef.current) {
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

    void syncFromServer();

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushAllPending(true);
      } else if (document.visibilityState === "visible") {
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          if (!serverSyncedOnceRef.current) {
            void syncFromServer();
          } else {
            flushAllPending(false);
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
          if (e.key === null || e.newValue === null) {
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
    applyDashboardSnapshot,
    cancelPendingSyncState,
    flushAllPending,
    hasPendingDrafts,
    recomputeSaveState,
    syncFromServer,
  ]);

  useEffect(() => {
    if (!trimesterOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrimesterOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [trimesterOpen]);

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
    (subjectCode: string, patch: Partial<Marks>) => {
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

      mutationEpochRef.current += 1;
      const nextMarksMap: MarksMap = {
        ...marksRef.current,
        [subjectCode]: mergeMarksPatch(marksRef.current[subjectCode], patch),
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
    (val: number | null, key?: string) => {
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
      writeJsonStorage(PENDING_EXTRA_KEY, storedLatest);
      syncChannelRef.current?.postMessage({ type: "drafts-updated" });
      scheduleDraftFlush(timerKey, () => {
        void flushExtra(extraKey);
      });
    },
    [profileId, loadError, flushExtra, recomputeSaveState, scheduleDraftFlush]
  );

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

  const showPinNudge = useMemo(() => {
    if (hasRecoveryPin || hasRecoveryKey || pinNudgeDismissed) return false;
    if (profileName || profileRegNo) return true;
    return Object.values(marks).some(hasEnteredMarks);
  }, [hasRecoveryPin, hasRecoveryKey, pinNudgeDismissed, profileName, profileRegNo, marks]);

  if (loading) {
    return <DashboardSkeleton initialSubjects={initialSubjects} />;
  }

  if (loadError) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 pb-28 text-center">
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
            </div>
          </div>
        )}
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 pb-28 pt-6 sm:px-6 lg:max-w-6xl lg:px-8">
      {/* Top Author Badge */}
      <div className="mb-6 flex justify-center lg:justify-start">
        <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-2xl border border-white/15 bg-white/[0.05] px-3.5 py-1.5 shadow-lg transition-[background-color,border-color] hover:border-white/25 hover:bg-white/[0.08] sm:rounded-full sm:px-4">
          <span className="inline-flex items-center gap-2">
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="motion-safe:animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400"></span>
            </span>
            <span className="text-[11px] font-medium uppercase tracking-wider text-white/50">Developed by</span>
            <span className="font-mono text-xs font-bold tracking-tight text-white">Philip Samuel Rajan A Y</span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="rounded-full bg-[#9B6BFF]/20 border border-[#9B6BFF]/45 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#F4F4F6]">1MBA J</span>
            <span className="text-[10px] text-white/40">&copy; {new Date().getFullYear()}</span>
          </span>
        </div>
      </div>

      {/* Two-column layout: main content left, sticky sidebar right (lg+) */}
      <div className="lg:grid lg:grid-cols-[1fr_300px] lg:gap-8 xl:grid-cols-[1fr_320px]">

        {/* ── LEFT COLUMN: header + cards ── */}
        <div className="min-w-0">
      {/* Header */}
      <header className={`relative mb-6 ${trimesterOpen ? "z-50" : "z-30"}`}>
        <p className="mb-1.5 font-mono text-xs uppercase tracking-widest text-white/40">
          MBA · Trimester {trimester}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span
            aria-hidden="true"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#2C2B30]"
          >
            <svg viewBox="0 0 256 256" className="h-5 w-5" fill="#9B6BFF">
              <path d="M128 24 A104 104 0 1 1 24 128 H58 A70 70 0 1 0 128 58 Z" />
              <path d="M30.27 92.43 A104 104 0 0 1 92.43 30.27 L100.64 52.82 A80 80 0 0 0 52.82 100.64 Z" />
              <path d="M80 152 L88 144 L112 168 L104 176 Z" />
              <path d="M98 134 L134 98 L166.78 89.22 L158 122 L122 158 Z" />
            </svg>
          </span>
          <h1 className="whitespace-nowrap font-serif text-[26px] font-bold leading-none text-white sm:text-3xl">
            Grade Tracker
          </h1>
          <button
            type="button"
            onMouseEnter={preloadProfileModal}
            onFocus={preloadProfileModal}
            onClick={(e) => {
              playTap();
              openProfileModal(1, undefined, captureOriginRect(e.currentTarget));
            }}
            title={
              profileName || profileRegNo
                ? `${profileName ?? ""}${profileRegNo ? ` (${profileRegNo})` : ""}`.trim()
                : "Add your details"
            }
            className="btn-press inline-flex h-7 max-w-full items-center rounded-full border border-white/15 bg-white/[0.05] px-3 font-mono text-[10px] uppercase tracking-wide text-white/70 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white sm:max-w-[260px]"
          >
            <span className="truncate">
              {profileName || profileRegNo ? (
                <>
                  {profileName} {profileRegNo && `(${profileRegNo})`}
                </>
              ) : (
                "+ Add Details"
              )}
            </span>
          </button>
        </div>

        <p className="mt-2.5 text-sm text-white/50">
          Average across {subjects.length} {subjects.length === 1 ? "subject" : "subjects"}:{" "}
          <span className="font-mono font-semibold text-white">{overall.toFixed(1)}</span>
          <span className="text-white/40">/100</span>
        </p>

        {/* Action & Trimester Toolbar */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3.5">
          {/* Trimester switcher */}
          {trimestersToShow.length <= 4 ? (
            <RubberSegment
              items={trimestersToShow.map((t) => ({
                value: String(t),
                label: trimestersToShow.length <= 2 ? `Trimester ${t}` : `T${t}`,
              }))}
              value={String(trimester)}
              onChange={(val) => {
                const next = Number(val);
                if (Number.isInteger(next) && next !== trimester) {
                  playTick();
                  switchTrimester(next);
                }
              }}
              trackColor="#26252B"
              thumbColor="#3B48F6"
              textColor="#ffffff"
              activeTextColor="#ffffff"
              size="md"
              radius={999}
              inset={4}
              equalSlots
              stretch={100}
              squash={3}
              speed={1}
              glide={75}
              draggable
              disabled={false}
              className="border border-white/10"
              aria-label="Select Trimester"
            />
          ) : (
            <div className="relative h-9 w-[126px] shrink-0">
              {trimesterOpen && (
                <div className="fixed inset-0 z-30" onClick={() => setTrimesterOpen(false)} />
              )}
              <div
                className="cm-shell absolute left-0 top-0 z-40 border bg-[#2C2B30]"
                style={{
                  width: trimesterOpen ? 192 : 126,
                  borderRadius: trimesterOpen ? 16 : 10,
                  borderColor: trimesterOpen ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.15)",
                  boxShadow: trimesterOpen ? "0 18px 40px -10px rgba(0,0,0,0.55)" : "inset 0 1px 0 rgba(255,255,255,0.06)",
                }}
              >
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={trimesterOpen}
                  onClick={() => {
                    playTap();
                    setTrimesterOpen((v) => !v);
                  }}
                  className="flex h-9 w-full items-center justify-between gap-1.5 px-3 font-mono text-[11px] font-semibold uppercase tracking-wide text-white/85 transition-colors hover:text-white"
                >
                  <span className="truncate">Trimester {trimester}</span>
                  <svg
                    data-open={trimesterOpen}
                    className="cm-chevron h-3 w-3 shrink-0"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2.5}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                <div
                  className="cm-rows"
                  data-open={trimesterOpen}
                  aria-hidden={!trimesterOpen}
                >
                  <div>
                    <div
                      role="listbox"
                      aria-label="Select Trimester"
                      className="w-[190px] border-t border-white/[0.07] p-1"
                    >
                      {trimestersToShow.map((t) => (
                        <button
                          key={t}
                          type="button"
                          role="option"
                          tabIndex={trimesterOpen ? 0 : -1}
                          aria-selected={t === trimester}
                          onClick={() => {
                            if (t !== trimester) playTick();
                            switchTrimester(t);
                          }}
                          className={`flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left font-mono text-[12px] transition-colors ${
                            t === trimester
                              ? "bg-[#3B48F6]/20 font-bold text-white"
                              : "text-white/65 hover:bg-white/[0.06] hover:text-white"
                          }`}
                        >
                          <span
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-white/20 text-[9px] font-bold"
                            style={
                              t === trimester
                                ? { background: "#3B48F6", borderColor: "#3B48F6", color: "#ffffff" }
                                : undefined
                            }
                          >
                            {t}
                          </span>
                          <span>Trimester {t}</span>
                          {t === trimester && <span className="ml-auto text-[9px] text-white/40">active</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onMouseEnter={preloadAnalyticsModal}
              onFocus={preloadAnalyticsModal}
              onClick={(e) => {
                playTap();
                setAnalyticsOrigin(captureOriginRect(e.currentTarget));
                setAnalyticsOpen(true);
              }}
              className="btn-press inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-[#3B48F6]/60 bg-[#3B48F6] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#303CE0]"
            >
              <svg className="h-3.5 w-3.5 shrink-0 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              Analytics
            </button>
            <button
              type="button"
              onMouseEnter={preloadSyncModal}
              onFocus={preloadSyncModal}
              onClick={(e) => {
                playTap();
                setSyncOrigin(captureOriginRect(e.currentTarget));
                setSyncOpen(true);
              }}
              className="btn-press inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-white/10 bg-[#36353B] px-3.5 text-xs font-medium text-[#F4F4F6] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-[background-color,border-color,color,transform] hover:border-[#00C8FF]/45 hover:bg-[#3F3E45]"
            >
              <svg className="h-3.5 w-3.5 shrink-0 text-[#00C8FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              Sync device
            </button>
            <Link
              href="/subjects"
              onClick={() => playTap()}
              className="btn-press inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-white/10 bg-[#36353B] px-3 text-xs font-medium text-[#F4F4F6] transition-[background-color,border-color,color,transform] hover:border-[#9B6BFF]/50 hover:bg-[#3F3E45]"
            >
              <svg className="h-3.5 w-3.5 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
              Edit Subjects
            </Link>
            <button
              type="button"
              onClick={() => {
                const turningOn = !soundEnabled;
                toggleSound();
                if (turningOn) playTick();
              }}
              aria-pressed={soundEnabled}
              aria-label={soundEnabled ? "Mute UI sound effects" : "Enable UI sound effects"}
              title={soundEnabled ? "Sound effects: On" : "Sound effects: Off"}
              className={`btn-press inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] border px-2.5 font-mono text-[11px] font-medium transition-[background-color,border-color,color,transform] ${
                soundEnabled
                  ? "border-[#9B6BFF]/55 bg-[#9B6BFF]/22 text-white hover:bg-[#9B6BFF]/32"
                  : "border-white/10 bg-[#36353B] text-[#A8A8B3] hover:border-[#9B6BFF]/45 hover:bg-[#3F3E45] hover:text-white"
              }`}
            >
              {soundEnabled ? (
                <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                </svg>
              ) : (
                <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
                </svg>
              )}
              <span className="hidden sm:inline">{soundEnabled ? "Sound" : "Muted"}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Ruled divider under header, like the top rule of a mark sheet */}
      <div className="ledger-rule mb-6" />

      {(isOffline || saveState === "offline" || saveState === "auth_error" || saveState === "error" || syncNotice) && (
        <div
          role="status"
          className={`mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
            saveState === "auth_error" || (saveState === "error" && syncNotice)
              ? "border-rose-400/30 bg-rose-500/[0.08]"
              : "border-amber-400/25 bg-amber-500/[0.08]"
          }`}
        >
          <div className="min-w-0 flex-1">
            <p className={`text-xs font-medium ${saveState === "auth_error" || (saveState === "error" && syncNotice) ? "text-rose-100" : "text-amber-100"}`}>
              {saveState === "auth_error"
                ? "Session expired or revoked"
                : syncNotice
                ? syncNotice
                : saveState === "error"
                ? "Sync issue — retrying automatically"
                : "Offline — showing cached data"}
            </p>
            <p className="text-[11px] text-white/60">
              {saveState === "auth_error"
                ? "Recover your account to resume syncing marks across devices."
                : syncNotice
                ? "The rejected change was not saved. Check the value or retry syncing."
                : isOffline || saveState === "offline" || saveState === "error"
                ? "Edits are saved on this device and will sync automatically once connected."
                : "Please check the entered value and try again."}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {saveState === "auth_error" ? (
              <Link
                href="/recover?force=true"
                className="inline-flex h-8 items-center justify-center rounded-full border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-3 font-mono text-[11px] font-semibold text-white hover:bg-[#3B48F6]/35"
              >
                Recover
              </Link>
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

      {showPinNudge && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#9B6BFF]/35 bg-[#9B6BFF]/12 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-white">
              Protect your marks against browser data clears
            </p>
            <p className="text-[11px] text-white/65">
              Set a 4–6 digit Recovery PIN so you can restore your grades on any device.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onMouseEnter={preloadProfileModal}
              onFocus={preloadProfileModal}
              onClick={(e) => {
                playTap();
                openProfileModal(3, undefined, captureOriginRect(e.currentTarget));
              }}
              className="inline-flex h-8 items-center justify-center rounded-full border border-[#3B48F6]/60 bg-[#3B48F6] px-3.5 font-mono text-[11px] font-semibold text-white hover:bg-[#303CE0]"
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
            onClick={() => playTap()}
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
              trimester={trimester}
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
                          <span className="ml-2 shrink-0 font-mono text-xs font-semibold text-white">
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
                  onClick={(e) => {
                    playTap();
                    setAnalyticsOrigin(captureOriginRect(e.currentTarget));
                    setAnalyticsOpen(true);
                  }}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#9B6BFF]/45 hover:bg-[#3F3E45]"
                >
                  <svg className="h-4 w-4 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  <span className="text-xs font-medium text-[#F4F4F6]">View Analytics</span>
                </button>
                <button
                  type="button"
                  onMouseEnter={preloadSyncModal}
                  onFocus={preloadSyncModal}
                  onClick={(e) => {
                    playTap();
                    setSyncOrigin(captureOriginRect(e.currentTarget));
                    setSyncOpen(true);
                  }}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#00C8FF]/45 hover:bg-[#3F3E45]"
                >
                  <svg className="h-4 w-4 shrink-0 text-[#00C8FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  <span className="text-xs font-medium text-[#F4F4F6]">Sync Device</span>
                </button>
                <Link
                  href="/subjects"
                  onClick={() => playTap()}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#9B6BFF]/45 hover:bg-[#3F3E45]"
                >
                  <svg className="h-4 w-4 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                  </svg>
                  <span className="text-xs font-medium text-white">Edit Subjects</span>
                </Link>
                <button
                  type="button"
                  onMouseEnter={preloadProfileModal}
                  onFocus={preloadProfileModal}
                  onClick={(e) => {
                    playTap();
                    openProfileModal(1, undefined, captureOriginRect(e.currentTarget));
                  }}
                  className="btn-press flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#36353B]/80 px-3 text-left transition-colors hover:border-[#9B6BFF]/45 hover:bg-[#3F3E45]"
                >
                  <svg className="h-4 w-4 shrink-0 text-[#B794FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                  <span className="text-xs font-medium text-white">Edit Profile</span>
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

      {syncOpen && (
        <SyncModal
          hasRecoveryKey={hasRecoveryKey}
          hasSession={Boolean(profileId)}
          isOffline={isOffline}
          hasPendingEdits={hasPendingDrafts()}
          originRect={syncOrigin}
          onFlushPending={() => flushAllPending(false)}
          onLinked={cancelPendingSyncState}
          onClose={() => setSyncOpen(false)}
          onRecoveryKeyGenerated={() => setHasRecoveryKey(true)}
          onSynced={() => {
            window.location.reload();
          }}
        />
      )}

      {profileModalOpen && (
        <ProfileModal
          defaultName={profileName || ""}
          defaultRegNo={profileRegNo || ""}
          hasRecoveryPin={hasRecoveryPin}
          hasSession={Boolean(profileId)}
          isOffline={isOffline}
          mode={profileModalConfig.mode}
          initialStep={profileModalConfig.initialStep}
          originRect={profileOrigin}
          onClose={() => {
            if (!profileName && !profileRegNo) {
              localStorage.setItem(PROFILE_PROMPT_DISMISSED_KEY, "true");
            }
            setProfileModalOpen(false);
          }}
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

      {analyticsOpen && (
        <AnalyticsModal
          subjects={subjects}
          marks={marks}
          originRect={analyticsOrigin}
          onClose={() => setAnalyticsOpen(false)}
        />
      )}

      {/* Footer */}
      <footer className="mt-10 text-center">
        <p className="text-xs text-white/30 font-mono">
          Developed by Philip Samuel Rajan A Y, 1MBA J &copy; {new Date().getFullYear()}. All rights reserved.
        </p>
      </footer>
    </main>
  );
}
