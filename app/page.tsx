"use client";

import dynamic from "next/dynamic";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Count-up hook for the sidebar hero number (delight — rare/first-time) */
function useCountUp(target: number, duration = 600) {
  const [display, setDisplay] = useState(0);
  const rafRef = useRef<number>(0);
  const startRef = useRef<number | null>(null);
  const fromRef = useRef(0);

  useEffect(() => {
    fromRef.current = display;
    startRef.current = null;
    cancelAnimationFrame(rafRef.current);
    const from = fromRef.current;
    const delta = target - from;
    if (delta === 0) return;
    const tick = (now: number) => {
      if (!startRef.current) startRef.current = now;
      const elapsed = now - startRef.current;
      const progress = Math.min(elapsed / duration, 1);
      // ease-out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(from + delta * eased);
      if (progress < 1) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return display;
}

const SidebarOverallCard = memo(function SidebarOverallCard({
  trimester,
  overall,
  subjectCount,
}: {
  trimester: number;
  overall: number;
  subjectCount: number;
}) {
  const overallDisplay = useCountUp(overall);
  return (
    <div
      className="glass-card--static rounded-2xl p-5 sidebar-enter"
      style={{ ["--accent" as any]: "#93C5FD", ["--glow" as any]: "rgba(147,197,253,0.3)", ["--delay" as any]: "80ms" }}
    >
      <p className="mb-1 font-mono text-[10px] uppercase tracking-widest text-white/40">
        MBA · Trimester {trimester}
      </p>
      <p className="font-serif text-[13px] font-semibold text-white/60 mb-3">Overall Average</p>
      <div className="flex items-end gap-1 mb-3">
        <span className="font-mono text-4xl font-bold text-white leading-none">{overallDisplay.toFixed(1)}</span>
        <span className="font-mono text-lg text-white/40 mb-0.5">/100</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
        <div
          className="h-full rounded-full progress-bar"
          style={{
            width: `${Math.min(overall, 100)}%`,
            background: "linear-gradient(90deg, #60A5FA, #93C5FD)",
            boxShadow: "0 0 10px rgba(147,197,253,0.4)",
          }}
        />
      </div>
      <p className="mt-2 font-mono text-[10px] text-white/35">
        Across {subjectCount} subjects
      </p>
    </div>
  );
});

const TRIMESTER_KEY = "mba-tracker:trimester";
const SUBJECTS_CACHE_KEY = "mba-tracker:subjects-cache";
const SUBJECTS_CACHE_TTL = 86400000; // 24h
const STABLE_EMPTY_MARKS: Partial<Marks> = {};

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
  clearLocalSession,
  ensureSession,
  formatUserError,
  isAuthRejectionError,
  isNetworkError,
  loadDashboard,
  readDashboardCache,
  reconcileDashboardData,
  saveExtraMark,
  saveSubjectMarks,
  writeDashboardCache,
} from "@/lib/device";
import { Subject, Marks, EMPTY_MARKS } from "@/types";
import { computeGrade } from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import SubjectCard from "@/components/SubjectCard";
import ExtraMarkCard from "@/components/ExtraMarkCard";

const SyncModal = dynamic(() => import("@/components/SyncModal"), { ssr: false });
const ProfileModal = dynamic(() => import("@/components/ProfileModal"), { ssr: false });
const AnalyticsModal = dynamic(() => import("@/components/AnalyticsModal"), {
  ssr: false,
  loading: () => (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <span className="text-sm text-white/50">Loading analytics…</span>
    </div>
  ),
});

/** Extra marks items — these don't participate in analytics. */
const EXTRA_ITEMS = [
  { key: "mentoring", label: "Mentoring", shortLabel: "MEN", max: 50, accent: "#E879F9", glow: "rgba(232,121,249,0.45)" },
  { key: "aim", label: "Applied Immersion in Management (AIM)", shortLabel: "AIM", max: 100, accent: "#38BDF8", glow: "rgba(56,189,248,0.45)" },
] as const;

type ExtraKey = (typeof EXTRA_ITEMS)[number]["key"];
type ExtraMarksMap = Record<string, number | null>;
type MarksMap = Record<string, Partial<Marks>>;
type PendingMarksDrafts = Record<string, Partial<Marks>>;
type PendingExtraDrafts = Partial<Record<ExtraKey, number | null>>;
type SaveState = "idle" | "saving" | "saved" | "offline" | "error" | "auth_error";

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore storage quota errors */
  }
}

export default function DashboardPage() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadErrorIsNetwork, setLoadErrorIsNetwork] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [allSubjects, setAllSubjects] = useState<Subject[]>([]);
  const [marks, setMarks] = useState<MarksMap>({});
  const [extraMarks, setExtraMarks] = useState<ExtraMarksMap>({ mentoring: null, aim: null });
  const [syncOpen, setSyncOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [profileName, setProfileName] = useState<string | null>(null);
  const [profileRegNo, setProfileRegNo] = useState<string | null>(null);
  const [hasRecoveryPin, setHasRecoveryPin] = useState(false);
  const [hasRecoveryKey, setHasRecoveryKey] = useState(false);
  const [pinNudgeDismissed, setPinNudgeDismissed] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem(PIN_NUDGE_DISMISSED_KEY) === "true";
    }
    return false;
  });
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [trimester, setTrimester] = useState<number>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem(TRIMESTER_KEY);
      const parsed = saved ? Number(saved) : 1;
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
    }
    return 1;
  });
  const [trimesterOpen, setTrimesterOpen] = useState(false);
  const [openSubjects, setOpenSubjects] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      const saved = readJsonStorage<unknown>(OPEN_SUBJECTS_KEY, []);
      return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string") : [];
    }
    return [];
  });

  const subjects = useMemo(
    () => allSubjects.filter((s) => s.trimester === trimester),
    [allSubjects, trimester]
  );

  const pendingMarksRef = useRef<PendingMarksDrafts>({});
  const pendingExtraRef = useRef<PendingExtraDrafts>({});
  const saveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const retryCounts = useRef<Record<string, number>>({});
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const failedKeysRef = useRef<Record<string, "offline" | "error" | "auth_error">>({});
  const dashboardSnapshotRef = useRef<DashboardResponse | null>(null);
  const serverSyncedOnceRef = useRef(false);
  const reauthPromiseRef = useRef<Promise<boolean> | null>(null);

  const recomputeSaveState = useCallback((justSaved = false) => {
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
    if (failures.includes("error")) {
      setSaveState("error");
      return;
    }
    const hasPending =
      Object.keys(pendingMarksRef.current).length > 0 ||
      Object.keys(pendingExtraRef.current).length > 0;
    if (hasPending) {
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
  }, []);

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
        nextMarks[idx] = { ...nextMarks[idx], ...patch };
      } else {
        nextMarks.push({
          profile_id: snap.profileId,
          subject_code: subjectCode,
          ...EMPTY_MARKS,
          ...patch,
        } as Marks);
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

  const flushSubject = useCallback(
    async (subjectCode: string, keepalive = false) => {
      const patch = pendingMarksRef.current[subjectCode];
      if (!patch || Object.keys(patch).length === 0) return;

      if (typeof navigator !== "undefined" && navigator.onLine === false && !keepalive) {
        setIsOffline(true);
        failedKeysRef.current[subjectCode] = "offline";
        recomputeSaveState();
        return;
      }

      const snapshot = { ...patch };
      inFlightKeysRef.current.add(subjectCode);
      delete failedKeysRef.current[subjectCode];
      recomputeSaveState();

      try {
        await saveSubjectMarks(subjectCode, snapshot, keepalive);
        retryCounts.current[subjectCode] = 0;
        delete failedKeysRef.current[subjectCode];
        setIsOffline(false);
        setSyncNotice(null);

        // Clear only keys whose value still matches the snapshot sent
        const currentPending = pendingMarksRef.current[subjectCode];
        if (currentPending) {
          for (const [k, v] of Object.entries(snapshot)) {
            if (currentPending[k as keyof Marks] === v) {
              delete currentPending[k as keyof Marks];
            }
          }
          if (Object.keys(currentPending).length === 0) {
            delete pendingMarksRef.current[subjectCode];
          }
        }
        writeJsonStorage(PENDING_MARKS_KEY, pendingMarksRef.current);
        updateCachedSnapshotMarks(subjectCode, snapshot);
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 401 && !keepalive) {
            const recovered = await attemptReauth();
            if (recovered) {
              inFlightKeysRef.current.delete(subjectCode);
              void flushSubject(subjectCode, false);
              return;
            }
            failedKeysRef.current[subjectCode] = "auth_error";
          } else if (err.status === 429) {
            failedKeysRef.current[subjectCode] = "error";
            if (!keepalive) {
              clearTimeout(saveTimers.current[subjectCode]);
              saveTimers.current[subjectCode] = setTimeout(() => {
                flushSubject(subjectCode);
              }, 15000);
            }
          } else if (err.status >= 400 && err.status < 500) {
            // Quarantine invalid permanent 4xx patch so reloads don't retry forever
            const currentPending = pendingMarksRef.current[subjectCode];
            if (currentPending) {
              for (const [k, v] of Object.entries(snapshot)) {
                if (currentPending[k as keyof Marks] === v) {
                  delete currentPending[k as keyof Marks];
                }
              }
              if (Object.keys(currentPending).length === 0) {
                delete pendingMarksRef.current[subjectCode];
              }
              writeJsonStorage(PENDING_MARKS_KEY, pendingMarksRef.current);
            }
            failedKeysRef.current[subjectCode] = err.status === 403 ? "auth_error" : "error";
            setSyncNotice(err.message || "Some mark changes could not be saved.");
          } else {
            failedKeysRef.current[subjectCode] = "error";
            if (!keepalive) {
              const attempt = (retryCounts.current[subjectCode] ?? 0) + 1;
              retryCounts.current[subjectCode] = attempt;
              const delay = Math.min(2000 * Math.pow(2, attempt - 1), 30000);
              clearTimeout(saveTimers.current[subjectCode]);
              saveTimers.current[subjectCode] = setTimeout(() => {
                flushSubject(subjectCode);
              }, delay);
            }
          }
        } else {
          setIsOffline(true);
          failedKeysRef.current[subjectCode] = "offline";
          if (!keepalive && (typeof navigator === "undefined" || navigator.onLine !== false)) {
            const attempt = (retryCounts.current[subjectCode] ?? 0) + 1;
            retryCounts.current[subjectCode] = attempt;
            const delay = Math.min(2000 * Math.pow(2, attempt - 1), 30000);
            clearTimeout(saveTimers.current[subjectCode]);
            saveTimers.current[subjectCode] = setTimeout(() => {
              flushSubject(subjectCode);
            }, delay);
          }
        }
      } finally {
        inFlightKeysRef.current.delete(subjectCode);
        recomputeSaveState(true);
      }
    },
    [attemptReauth, recomputeSaveState, updateCachedSnapshotMarks]
  );

  const flushExtra = useCallback(
    async (key: ExtraKey, keepalive = false) => {
      if (!(key in pendingExtraRef.current)) return;
      const timerKey = `extra_${key}`;

      if (typeof navigator !== "undefined" && navigator.onLine === false && !keepalive) {
        setIsOffline(true);
        failedKeysRef.current[timerKey] = "offline";
        recomputeSaveState();
        return;
      }

      const val = pendingExtraRef.current[key] ?? null;
      inFlightKeysRef.current.add(timerKey);
      delete failedKeysRef.current[timerKey];
      recomputeSaveState();

      try {
        await saveExtraMark(key, val, keepalive);
        retryCounts.current[timerKey] = 0;
        delete failedKeysRef.current[timerKey];
        setIsOffline(false);
        setSyncNotice(null);

        if (pendingExtraRef.current[key] === val) {
          delete pendingExtraRef.current[key];
        }
        writeJsonStorage(PENDING_EXTRA_KEY, pendingExtraRef.current);
        updateCachedSnapshotExtra(key, val);
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 401 && !keepalive) {
            const recovered = await attemptReauth();
            if (recovered) {
              inFlightKeysRef.current.delete(timerKey);
              void flushExtra(key, false);
              return;
            }
            failedKeysRef.current[timerKey] = "auth_error";
          } else if (err.status === 429) {
            failedKeysRef.current[timerKey] = "error";
            if (!keepalive) {
              clearTimeout(saveTimers.current[timerKey]);
              saveTimers.current[timerKey] = setTimeout(() => {
                flushExtra(key);
              }, 15000);
            }
          } else if (err.status >= 400 && err.status < 500) {
            if (pendingExtraRef.current[key] === val) {
              delete pendingExtraRef.current[key];
              writeJsonStorage(PENDING_EXTRA_KEY, pendingExtraRef.current);
            }
            failedKeysRef.current[timerKey] = err.status === 403 ? "auth_error" : "error";
            setSyncNotice(err.message || "Could not save extra marks.");
          } else {
            failedKeysRef.current[timerKey] = "error";
            if (!keepalive) {
              const attempt = (retryCounts.current[timerKey] ?? 0) + 1;
              retryCounts.current[timerKey] = attempt;
              const delay = Math.min(2000 * Math.pow(2, attempt - 1), 30000);
              clearTimeout(saveTimers.current[timerKey]);
              saveTimers.current[timerKey] = setTimeout(() => {
                flushExtra(key);
              }, delay);
            }
          }
        } else {
          setIsOffline(true);
          failedKeysRef.current[timerKey] = "offline";
          if (!keepalive && (typeof navigator === "undefined" || navigator.onLine !== false)) {
            const attempt = (retryCounts.current[timerKey] ?? 0) + 1;
            retryCounts.current[timerKey] = attempt;
            const delay = Math.min(2000 * Math.pow(2, attempt - 1), 30000);
            clearTimeout(saveTimers.current[timerKey]);
            saveTimers.current[timerKey] = setTimeout(() => {
              flushExtra(key);
            }, delay);
          }
        }
      } finally {
        inFlightKeysRef.current.delete(timerKey);
        recomputeSaveState(true);
      }
    },
    [attemptReauth, recomputeSaveState, updateCachedSnapshotExtra]
  );

  const flushAllPending = useCallback(
    (keepalive = false) => {
      Object.values(saveTimers.current).forEach(clearTimeout);
      for (const code of Object.keys(pendingMarksRef.current)) {
        void flushSubject(code, keepalive);
      }
      for (const key of Object.keys(pendingExtraRef.current) as ExtraKey[]) {
        void flushExtra(key, keepalive);
      }
    },
    [flushExtra, flushSubject]
  );

  const applyDashboardSnapshot = useCallback(
    (
      dashboard: DashboardResponse,
      fallbackSubjects: Subject[],
      options: { fromServer: boolean }
    ) => {
      dashboardSnapshotRef.current = dashboard;
      setDeviceId(dashboard.deviceId);
      setProfileId(dashboard.profileId);
      setProfileName(dashboard.profile.name);
      setProfileRegNo(dashboard.profile.reg_no);
      setHasRecoveryPin(dashboard.profile.hasRecoveryPin);
      setHasRecoveryKey(dashboard.profile.hasRecoveryKey);

      const { subjects: resolvedSubjects, marksMap, extraMap } = reconcileDashboardData(
        dashboard,
        pendingMarksRef.current,
        pendingExtraRef.current,
        fallbackSubjects
      );

      setAllSubjects(resolvedSubjects);
      setMarks(marksMap);
      setExtraMarks(extraMap);

      if (resolvedSubjects.length > 0) {
        const available = [...new Set(resolvedSubjects.map((s) => s.trimester))].sort();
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
        writeDashboardCache(dashboard);
        writeJsonStorage(SUBJECTS_CACHE_KEY, {
          data: resolvedSubjects,
          ts: Date.now(),
        });

        const promptDismissed =
          localStorage.getItem(PROFILE_PROMPT_DISMISSED_KEY) === "true";
        const hasDraft = Boolean(readJsonStorage(PROFILE_DRAFT_KEY, null));
        if (!dashboard.profile.name && !dashboard.profile.reg_no && !promptDismissed && !hasDraft) {
          setProfileModalOpen(true);
        }
      }
    },
    []
  );

  const syncFromServer = useCallback(async () => {
    let cachedSubjects: Subject[] = [];
    try {
      const raw = localStorage.getItem(SUBJECTS_CACHE_KEY);
      if (raw) {
        const { data } = JSON.parse(raw);
        if (Array.isArray(data)) {
          cachedSubjects = data;
        }
      }
    } catch {
      /* ignore corrupt cache */
    }

    try {
      const dashboard = await loadDashboard();
      applyDashboardSnapshot(dashboard, cachedSubjects, { fromServer: true });
      if (
        Object.keys(pendingMarksRef.current).length > 0 ||
        Object.keys(pendingExtraRef.current).length > 0
      ) {
        flushAllPending(false);
      } else {
        recomputeSaveState();
      }
    } catch (err) {
      if (isAuthRejectionError(err)) {
        setIsOffline(false);
        setLoadError(formatUserError(err, "Device session expired or revoked."));
        setLoadErrorIsNetwork(false);
        return;
      }

      const networkFail = isNetworkError(err);
      if (dashboardSnapshotRef.current) {
        setIsOffline(true);
        if (
          Object.keys(pendingMarksRef.current).length > 0 ||
          Object.keys(pendingExtraRef.current).length > 0
        ) {
          setSaveState("offline");
        }
        return;
      }

      setLoadError(formatUserError(err, "Failed to load grade data."));
      setLoadErrorIsNetwork(networkFail);
    } finally {
      setLoading(false);
    }
  }, [applyDashboardSnapshot, flushAllPending, recomputeSaveState]);

  function switchTrimester(t: number) {
    setTrimester(t);
    localStorage.setItem(TRIMESTER_KEY, String(t));
    setTrimesterOpen(false);
    setAnalyticsOpen(false);
  }

  function toggleSubjectOpen(code: string) {
    setOpenSubjects((prev) => {
      const next = prev.includes(code)
        ? prev.filter((c) => c !== code)
        : [...prev, code];
      writeJsonStorage(OPEN_SUBJECTS_KEY, next);
      return next;
    });
  }

  useEffect(() => {
    // Load any un-synced local drafts first so hydration & edits never lose work
    pendingMarksRef.current = readJsonStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
    pendingExtraRef.current = readJsonStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});

    let staleSubjects: Subject[] = [];
    try {
      const raw = localStorage.getItem(SUBJECTS_CACHE_KEY);
      if (raw) {
        const { data, ts } = JSON.parse(raw);
        if (Array.isArray(data)) {
          staleSubjects = data;
          if (Date.now() - ts < SUBJECTS_CACHE_TTL) {
            setAllSubjects(data);
          }
        }
      }
    } catch {
      /* ignore corrupt cache */
    }

    const cachedSnapshot = readDashboardCache();
    if (cachedSnapshot) {
      applyDashboardSnapshot(cachedSnapshot.data, staleSubjects, { fromServer: false });
      setLoading(false);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setIsOffline(true);
        if (
          Object.keys(pendingMarksRef.current).length > 0 ||
          Object.keys(pendingExtraRef.current).length > 0
        ) {
          setSaveState("offline");
        }
      }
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
      } else if (e.key === DEVICE_ID_KEY || e.key === PROFILE_ID_KEY) {
        if (e.oldValue !== e.newValue) {
          void syncFromServer();
        }
      } else if (
        (e.key === PENDING_MARKS_KEY ||
          e.key === PENDING_EXTRA_KEY ||
          e.key === DASHBOARD_CACHE_KEY) &&
        dashboardSnapshotRef.current
      ) {
        pendingMarksRef.current = readJsonStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
        pendingExtraRef.current = readJsonStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});
        const latest = readDashboardCache()?.data ?? dashboardSnapshotRef.current;
        applyDashboardSnapshot(latest, staleSubjects, { fromServer: false });
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("storage", onStorage);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("storage", onStorage);
    };
  }, [applyDashboardSnapshot, flushAllPending, recomputeSaveState, syncFromServer]);

  useEffect(() => {
    if (!trimesterOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrimesterOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [trimesterOpen]);

  const handleBatchChange = useCallback(
    (subjectCode: string, patch: Partial<Marks>) => {
      const effectiveProfileId =
        profileId ?? (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
      if (!effectiveProfileId) return;

      setMarks((prev) => ({
        ...prev,
        [subjectCode]: { ...prev[subjectCode], ...patch },
      }));

      pendingMarksRef.current = {
        ...pendingMarksRef.current,
        [subjectCode]: {
          ...(pendingMarksRef.current[subjectCode] ?? {}),
          ...patch,
        },
      };
      writeJsonStorage(PENDING_MARKS_KEY, pendingMarksRef.current);

      clearTimeout(saveTimers.current[subjectCode]);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setIsOffline(true);
        failedKeysRef.current[subjectCode] = "offline";
        recomputeSaveState();
        return;
      }

      setSaveState("saving");
      saveTimers.current[subjectCode] = setTimeout(() => {
        void flushSubject(subjectCode);
      }, 400);
    },
    [profileId, flushSubject, recomputeSaveState]
  );

  const handleChange = useCallback(
    (subjectCode: string, field: keyof Marks, value: number | null) => {
      handleBatchChange(subjectCode, { [field]: value });
    },
    [handleBatchChange]
  );

  const availableTrimesters = useMemo(
    () => [...new Set(allSubjects.map((s) => s.trimester))].sort(),
    [allSubjects]
  );

  const overall = useMemo(() => {
    const totals = subjects.map((s) => computeGrade(marks[s.code] ?? {}));
    if (totals.length === 0) return 0;
    const sum = totals.reduce((acc, t) => acc + t.grandTotal, 0);
    return sum / totals.length;
  }, [subjects, marks]);

  const hasAnySavedMarks = useMemo(
    () =>
      Object.values(marks).some(
        (m) =>
          m.cia1 != null ||
          m.cia2 != null ||
          m.class_participation != null ||
          m.cia3 != null ||
          m.end_sem != null
      ),
    [marks]
  );

  const showPinNudge =
    !hasRecoveryPin &&
    !hasRecoveryKey &&
    !pinNudgeDismissed &&
    (Boolean(profileName || profileRegNo) || hasAnySavedMarks);

  if (loading) {
    return (
      <div className="mx-auto min-h-screen max-w-2xl px-4 pb-16 pt-8 sm:px-6 lg:max-w-6xl lg:px-8">
        <div className="mb-6 flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
          <div className="skeleton h-12 w-64 rounded-xl"></div>
          <div className="skeleton h-10 w-24 rounded-full"></div>
        </div>
        <div className="mb-8 skeleton h-32 w-full rounded-2xl"></div>
        <div className="flex flex-col gap-5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="skeleton h-48 w-full rounded-2xl"></div>
          ))}
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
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
            className="rounded-full border border-white/15 bg-white/[0.06] px-5 py-2 text-sm text-white/80 hover:bg-white/10"
          >
            Retry
          </button>
          <a
            href="/recover"
            className="rounded-full border border-sky-400/30 bg-sky-500/15 px-5 py-2 text-sm text-sky-300 hover:bg-sky-500/25"
          >
            Recover Account
          </a>
          {!loadErrorIsNetwork && !resetConfirm && (
            <button
              type="button"
              onClick={() => setResetConfirm(true)}
              className="rounded-full border border-white/10 bg-white/[0.03] px-4 py-2 text-xs text-white/55 hover:bg-white/10 hover:text-white/80"
            >
              Reset Browser Session
            </button>
          )}
        </div>
        {resetConfirm && (
          <div className="mt-4 rounded-xl border border-rose-400/25 bg-rose-500/10 p-3 text-xs text-rose-200">
            <p className="mb-2">
              This unlinks this browser and discards any unsynced local marks. Continue?
            </p>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => setResetConfirm(false)}
                className="rounded-full border border-white/15 px-3 py-1 text-white/75 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  clearLocalSession();
                  window.location.reload();
                }}
                className="rounded-full bg-rose-500/30 px-3 py-1 font-semibold text-rose-100 hover:bg-rose-500/45"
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
    <main className="mx-auto min-h-screen max-w-2xl px-4 pb-16 pt-6 sm:px-6 lg:max-w-6xl lg:px-8">
      {/* Top Author Badge */}
      <div className="mb-7 flex justify-center lg:justify-start">
        <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-2xl border border-white/15 bg-white/[0.05] px-3.5 py-1.5 shadow-lg backdrop-blur-md transition-all hover:border-white/25 hover:bg-white/[0.08] sm:rounded-full sm:px-4">
          <span className="flex h-2 w-2 relative">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400"></span>
          </span>
          <span className="text-[11px] font-medium uppercase tracking-wider text-white/50">Developed by</span>
          <span className="font-mono text-xs font-bold text-white tracking-tight">Philip Samuel Rajan A Y</span>
          <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-300">1MBA J</span>
          <span className="text-[10px] text-white/40">&copy; {new Date().getFullYear()}</span>
        </div>
      </div>

      {/* Two-column layout: main content left, sticky sidebar right (lg+) */}
      <div className="lg:grid lg:grid-cols-[1fr_300px] lg:gap-8 xl:grid-cols-[1fr_320px]">

        {/* ── LEFT COLUMN: header + cards ── */}
        <div className="min-w-0">
      {/* Header */}
      <header className="relative z-30 mb-6 flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="mb-1 font-mono text-xs uppercase tracking-widest text-white/40">
            MBA · Trimester {trimester}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1
              className="whitespace-nowrap font-serif text-[26px] font-bold leading-tight text-white sm:text-3xl"
              style={{ textShadow: "0 0 30px rgba(147,197,253,0.25)" }}
            >
              Grade Tracker
            </h1>
            <button
              type="button"
              onClick={() => setProfileModalOpen(true)}
              title={
                profileName || profileRegNo
                  ? `${profileName ?? ""}${profileRegNo ? ` (${profileRegNo})` : ""}`.trim()
                  : "Add your details"
              }
              className="max-w-full truncate rounded-full border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[10px] uppercase tracking-wide text-white/60 transition-colors hover:bg-white/10 hover:text-white sm:max-w-[260px]"
            >
              {profileName || profileRegNo ? (
                <>
                  {profileName} {profileRegNo && `(${profileRegNo})`}
                </>
              ) : (
                "+ Add Details"
              )}
            </button>
          </div>
          
          <div className="mt-3 flex items-center">
            {/* Trimester switcher */}
            <div className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={trimesterOpen}
                onClick={() => setTrimesterOpen((v) => !v)}
                className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-white/80 transition-all hover:bg-white/10 hover:text-white"
              >
                Trimester {trimester}
                <svg className={`h-3 w-3 transition-transform ${trimesterOpen ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {trimesterOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setTrimesterOpen(false)} />
                  <div
                    role="listbox"
                    aria-label="Select Trimester"
                    className="absolute left-0 top-full z-40 mt-1.5 min-w-[140px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-white/10 bg-[#0d1526]/95 shadow-2xl backdrop-blur-xl"
                  >
                    {(availableTrimesters.length > 0 ? availableTrimesters : [1, 2]).map((t) => (
                      <button
                        key={t}
                        type="button"
                        role="option"
                        aria-selected={t === trimester}
                        onClick={() => switchTrimester(t)}
                        className={`flex w-full items-center gap-2 px-3 py-2.5 text-left font-mono text-[12px] transition-colors ${
                          t === trimester
                            ? "bg-white/10 text-white font-bold"
                            : "text-white/55 hover:bg-white/5 hover:text-white/90"
                        }`}
                      >
                        <span className="w-5 h-5 flex items-center justify-center rounded-full border border-white/20 text-[9px] font-bold" style={t === trimester ? { background: "#93C5FD", borderColor: "#93C5FD", color: "#0a0e1a" } : {}}>{t}</span>
                        Trimester {t}
                        {t === trimester && <span className="ml-auto text-[9px] text-white/40">active</span>}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <p className="mt-3 text-sm text-white/50">
            Average across {subjects.length} subjects:{" "}
            <span className="font-mono font-semibold text-white">{overall.toFixed(1)}</span>
            <span className="text-white/40">/100</span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          <button
            type="button"
            onClick={() => setAnalyticsOpen(true)}
            className="btn-press glass-card flex shrink-0 items-center gap-1.5 rounded-[10px] px-3 py-2 text-xs font-medium text-white/80 hover:text-white"
            style={{ ["--accent" as any]: "#10B981", ["--glow" as any]: "rgba(16,185,129,0.4)" }}
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
            Analytics
          </button>
          <button
            type="button"
            onClick={() => setSyncOpen(true)}
            className="btn-press glass-card flex shrink-0 items-center gap-1.5 rounded-[10px] px-3 py-2 text-xs font-medium text-white/80 hover:text-white"
            style={{ ["--accent" as any]: "#93C5FD", ["--glow" as any]: "rgba(147,197,253,0.4)" }}
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            Sync device
          </button>
        </div>
      </header>

      {/* Ruled divider under header, like the top rule of a mark sheet */}
      <div className="ledger-rule mb-6" />

      {(isOffline || saveState === "offline" || saveState === "auth_error" || syncNotice) && (
        <div
          role="status"
          className={`mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
            saveState === "auth_error"
              ? "border-rose-400/30 bg-rose-500/[0.08]"
              : "border-amber-400/25 bg-amber-500/[0.08]"
          }`}
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-amber-100">
              {saveState === "auth_error"
                ? "Session expired or revoked"
                : syncNotice
                ? syncNotice
                : "Offline — showing cached data"}
            </p>
            <p className="text-[11px] text-white/60">
              {saveState === "auth_error"
                ? "Recover your account to resume syncing marks across devices."
                : "Edits are saved on this device and will sync automatically once connected."}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {saveState === "auth_error" ? (
              <a
                href="/recover"
                className="rounded-full border border-sky-400/35 bg-sky-500/20 px-3 py-1.5 font-mono text-[11px] font-semibold text-sky-200 hover:bg-sky-500/30"
              >
                Recover
              </a>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (!serverSyncedOnceRef.current) {
                    void syncFromServer();
                  } else {
                    flushAllPending(false);
                  }
                }}
                className="rounded-full border border-amber-300/30 bg-amber-500/15 px-3 py-1.5 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                Retry sync
              </button>
            )}
            {syncNotice && (
              <button
                type="button"
                onClick={() => setSyncNotice(null)}
                className="rounded-full px-2 py-1 font-mono text-[11px] text-white/50 hover:bg-white/5 hover:text-white"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {showPinNudge && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-400/20 bg-sky-500/[0.07] px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-sky-200">
              Protect your marks against browser data clears
            </p>
            <p className="text-[11px] text-white/50">
              Set a 4–6 digit Recovery PIN so you can restore your grades on any device.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setProfileModalOpen(true)}
              className="rounded-full border border-sky-400/30 bg-sky-500/20 px-3 py-1.5 font-mono text-[11px] font-semibold text-sky-200 hover:bg-sky-500/30"
            >
              Set PIN
            </button>
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(PIN_NUDGE_DISMISSED_KEY, "true");
                setPinNudgeDismissed(true);
              }}
              className="rounded-full px-2.5 py-1.5 font-mono text-[11px] text-white/40 hover:bg-white/5 hover:text-white/70"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Subject cards */}
      <div className="space-y-3">
        {subjects.map((s, i) => (
          <SubjectCard
            key={s.code}
            subject={s}
            marks={marks[s.code] ?? STABLE_EMPTY_MARKS}
            onChange={handleChange}
            onBatchChange={handleBatchChange}
            open={openSubjects.includes(s.code)}
            onToggle={() => toggleSubjectOpen(s.code)}
            index={i}
          />
        ))}
      </div>

      {/* Empty state when trimester has no subjects */}
      {subjects.length === 0 && !loading && (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 py-16 text-center">
          <p className="font-mono text-4xl text-white/10">📋</p>
          <p className="mt-3 font-serif text-lg font-semibold text-white/60">No subjects yet</p>
          <p className="mt-1 text-sm text-white/35">
            Trimester {trimester} subjects haven&apos;t been added to the database yet.
          </p>
        </div>
      )}

      {/* ── Extra marks (Mentoring & AIM) — Trimester 1 only, not in analytics ── */}
      {trimester === 1 && (
        <>
          <div
            className="my-5"
            style={{
              borderBottom: "2px dashed rgba(255,255,255,0.12)",
            }}
          />

          <div className="space-y-3">
            {EXTRA_ITEMS.map((item) => (
              <ExtraMarkCard
                key={item.key}
                label={item.label}
                shortLabel={item.shortLabel}
                maxMarks={item.max}
                value={extraMarks[item.key]}
                accent={item.accent}
                glow={item.glow}
                onChange={(val) => {
                  setExtraMarks((prev) => ({ ...prev, [item.key]: val }));
                  const effectiveProfileId =
                    profileId ??
                    (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
                  if (!effectiveProfileId) return;
                  pendingExtraRef.current = {
                    ...pendingExtraRef.current,
                    [item.key]: val,
                  };
                  writeJsonStorage(PENDING_EXTRA_KEY, pendingExtraRef.current);

                  const timerKey = `extra_${item.key}`;
                  clearTimeout(saveTimers.current[timerKey]);
                  if (typeof navigator !== "undefined" && navigator.onLine === false) {
                    setIsOffline(true);
                    failedKeysRef.current[timerKey] = "offline";
                    recomputeSaveState();
                    return;
                  }
                  setSaveState("saving");
                  saveTimers.current[timerKey] = setTimeout(() => {
                    void flushExtra(item.key);
                  }, 400);
                }}
              />
            ))}
          </div>
        </>
      )}

      {/* Save status, unobtrusive */}
      <div className="mt-6 text-center">
        <span
          className={`font-mono text-[11px] ${
            saveState === "auth_error"
              ? "text-rose-300/85"
              : saveState === "offline" || saveState === "error"
              ? "text-amber-300/80"
              : "text-white/35"
          }`}
        >
          {saveState === "saving" && "Saving…"}
          {saveState === "saved" && "All changes saved"}
          {saveState === "offline" && "Offline — saved locally, will sync when online"}
          {saveState === "error" && "Sync issue — saved locally, retrying…"}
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
                style={{ ["--accent" as any]: "#93C5FD", ["--glow" as any]: "rgba(147,197,253,0.2)", ["--delay" as any]: "140ms" }}
              >
                <p className="mb-3 font-mono text-[10px] uppercase tracking-widest text-white/40">Subject Scores</p>
                <div className="space-y-2.5">
                  {subjects.map((s) => {
                    const grade = computeGrade(marks[s.code] ?? {});
                    const color = getSubjectColor(s.code);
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
                          </span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                          <div className="h-full rounded-full progress-bar"
                            style={{
                              width: `${Math.min(grade.percentage, 100)}%`,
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
              style={{ ["--accent" as any]: "#93C5FD", ["--glow" as any]: "rgba(147,197,253,0.15)", ["--delay" as any]: "200ms" }}
            >
              <p className="mb-3 font-mono text-[10px] uppercase tracking-widest text-white/40">Quick Actions</p>
              <div className="space-y-2">
                <button
                  onClick={() => setAnalyticsOpen(true)}
                  className="btn-press flex w-full items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2.5 text-left transition-colors hover:bg-white/[0.08]"
                >
                  <svg className="h-4 w-4 text-emerald-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  <span className="text-xs font-medium text-white/70">View Analytics</span>
                </button>
                <button
                  onClick={() => setSyncOpen(true)}
                  className="btn-press flex w-full items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2.5 text-left transition-colors hover:bg-white/[0.08]"
                >
                  <svg className="h-4 w-4 text-sky-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  <span className="text-xs font-medium text-white/70">Sync Device</span>
                </button>
                <button
                  onClick={() => setProfileModalOpen(true)}
                  className="btn-press flex w-full items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2.5 text-left transition-colors hover:bg-white/[0.08]"
                >
                  <svg className="h-4 w-4 text-violet-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                  <span className="text-xs font-medium text-white/70">Edit Profile</span>
                </button>
              </div>
            </div>

            {/* Save status */}
            <div className="text-center">
              <span
                className={`font-mono text-[10px] ${
                  saveState === "auth_error"
                    ? "text-rose-300/85"
                    : saveState === "offline" || saveState === "error"
                    ? "text-amber-300/80"
                    : "text-white/30"
                }`}
              >
                {saveState === "saving" && "Saving…"}
                {saveState === "saved" && "All changes saved"}
                {saveState === "offline" && "Offline — saved locally"}
                {saveState === "error" && "Retrying sync…"}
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
          hasSession={Boolean(deviceId && profileId)}
          isOffline={isOffline}
          hasPendingEdits={
            Object.keys(pendingMarksRef.current).length > 0 ||
            Object.keys(pendingExtraRef.current).length > 0
          }
          onFlushPending={() => flushAllPending(false)}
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
          hasSession={Boolean(deviceId && profileId)}
          isOffline={isOffline}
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
          onClose={() => setAnalyticsOpen(false)}
        />
      )}

      {/* Footer */}
      <footer className="mt-12 text-center pb-4">
        <p className="text-xs text-white/30 font-mono">
          Developed by Philip Samuel Rajan A Y, 1MBA J &copy; {new Date().getFullYear()}. All rights reserved.
        </p>
      </footer>
    </main>
  );
}
