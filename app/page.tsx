"use client";

import dynamic from "next/dynamic";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import {
  createEmptyExtraMarksMap,
  ExtraKey,
  getExtraItemsForTrimester,
} from "@/lib/extraMarks";
import { computeGrade, hasEnteredMarks } from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import SubjectCard from "@/components/SubjectCard";
import ExtraMarkCard from "@/components/ExtraMarkCard";

const SyncModal = dynamic(() => import("@/components/SyncModal"), { ssr: false });
const ProfileModal = dynamic(() => import("@/components/ProfileModal"), { ssr: false });
const AnalyticsModal = dynamic(() => import("@/components/AnalyticsModal"), {
  ssr: false,
  loading: () => (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <span className="text-sm leading-5 font-medium text-white/80">Loading analytics…</span>
    </div>
  ),
});

/** Count-up hook for the sidebar hero number */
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
      className="glass-card--static sidebar-enter rounded-2xl p-6"
      style={{ ["--accent" as any]: "#93C5FD", ["--glow" as any]: "rgba(147,197,253,0.3)", ["--delay" as any]: "80ms" }}
    >
      <p className="mb-2 font-mono text-xs leading-4 uppercase tracking-[0.06em] text-white/70">
        MBA · Trimester {trimester}
      </p>
      <p className="mb-3 font-sans text-sm leading-5 font-semibold text-white/85">Overall Average</p>
      <div className="mb-3 flex items-baseline gap-1">
        <span className="font-mono text-4xl leading-10 font-bold text-white tabular-nums">
          {overallDisplay.toFixed(1)}
        </span>
        <span className="font-mono text-base leading-6 text-white/70">/100</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
        <div
          className="progress-bar h-full rounded-full"
          style={{
            width: `${Math.min(overall, 100)}%`,
            background: "linear-gradient(90deg, #60A5FA, #93C5FD)",
            boxShadow: "0 0 10px rgba(147,197,253,0.4)",
          }}
        />
      </div>
      <p className="mt-3 font-mono text-xs leading-4 text-white/70 tabular-nums">
        Across {subjectCount} subjects
      </p>
    </div>
  );
});

const TRIMESTER_KEY = "mba-tracker:trimester";
const STABLE_EMPTY_MARKS: Partial<Marks> = {};

/** Extra marks items — these don't participate in analytics. */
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
  const [profileId, setProfileId] = useState<string | null>(null);
  const [allSubjects, setAllSubjects] = useState<Subject[]>([]);
  const [marks, setMarks] = useState<MarksMap>({});
  const [extraMarks, setExtraMarks] = useState<ExtraMarksMap>(() => createEmptyExtraMarksMap());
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

  const [scrollProgress, setScrollProgress] = useState(0);
  const [navHidden, setNavHidden] = useState(false);
  const [hasScrolled, setHasScrolled] = useState(false);
  const [activeSubjectCode, setActiveSubjectCode] = useState<string | null>(null);

  const trimesterRef = useRef<HTMLDivElement>(null);
  const trimesterBtnRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  const subjects = useMemo(
    () => allSubjects.filter((s) => s.trimester === trimester),
    [allSubjects, trimester]
  );

  const extraItems = useMemo(
    () => getExtraItemsForTrimester(trimester),
    [trimester]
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

      inFlightKeysRef.current.add(key);
      delete failedKeysRef.current[key];
      recomputeSaveState();

      try {
        await perform();
        retryCounts.current[key] = 0;
        delete failedKeysRef.current[key];
        setIsOffline(false);
        setSyncNotice(null);
        onSuccess();
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 401 && !keepalive) {
            const recovered = await attemptReauth();
            if (recovered) {
              inFlightKeysRef.current.delete(key);
              retrySelf();
              return;
            }
            failedKeysRef.current[key] = "auth_error";
          } else if (err.status === 429) {
            failedKeysRef.current[key] = "error";
            if (!keepalive) {
              clearTimeout(saveTimers.current[key]);
              saveTimers.current[key] = setTimeout(retrySelf, 15000);
            }
          } else if (err.status >= 400 && err.status < 500) {
            onQuarantine();
            failedKeysRef.current[key] = err.status === 403 ? "auth_error" : "error";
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
        recomputeSaveState(true);
      }
    },
    [attemptReauth, recomputeSaveState]
  );

  const flushSubject = useCallback(
    async (subjectCode: string, keepalive = false) => {
      const patch = pendingMarksRef.current[subjectCode];
      if (!patch || Object.keys(patch).length === 0) return;
      const snapshot = { ...patch };

      const clearMatchingPending = () => {
        const currentPending = pendingMarksRef.current[subjectCode];
        if (!currentPending) return;
        for (const [k, v] of Object.entries(snapshot)) {
          if (currentPending[k as keyof Marks] === v) {
            delete currentPending[k as keyof Marks];
          }
        }
        if (Object.keys(currentPending).length === 0) {
          delete pendingMarksRef.current[subjectCode];
        }
        writeJsonStorage(PENDING_MARKS_KEY, pendingMarksRef.current);
      };

      await executeQueuedSave(
        subjectCode,
        keepalive,
        () => saveSubjectMarks(subjectCode, snapshot, keepalive),
        () => {
          clearMatchingPending();
          updateCachedSnapshotMarks(subjectCode, snapshot);
        },
        clearMatchingPending,
        () => {
          void flushSubject(subjectCode, false);
        },
        "Some mark changes could not be saved."
      );
    },
    [executeQueuedSave, updateCachedSnapshotMarks]
  );

  const flushExtra = useCallback(
    async (key: ExtraKey, keepalive = false) => {
      if (!(key in pendingExtraRef.current)) return;
      const val = pendingExtraRef.current[key] ?? null;
      const timerKey = `extra_${key}`;

      const clearMatchingExtra = () => {
        if (pendingExtraRef.current[key] === val) {
          delete pendingExtraRef.current[key];
        }
        writeJsonStorage(PENDING_EXTRA_KEY, pendingExtraRef.current);
      };

      await executeQueuedSave(
        timerKey,
        keepalive,
        () => saveExtraMark(key, val, keepalive),
        () => {
          clearMatchingExtra();
          updateCachedSnapshotExtra(key, val);
        },
        clearMatchingExtra,
        () => {
          void flushExtra(key, false);
        },
        "Could not save extra marks."
      );
    },
    [executeQueuedSave, updateCachedSnapshotExtra]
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
    (dashboard: DashboardResponse, options: { fromServer: boolean }) => {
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
    try {
      const dashboard = await loadDashboard();
      applyDashboardSnapshot(dashboard, { fromServer: true });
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
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const toggleSubjectOpen = useCallback((code?: string) => {
    if (!code) return;
    setOpenSubjects((prev) => {
      const next = prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code];
      writeJsonStorage(OPEN_SUBJECTS_KEY, next);
      return next;
    });
  }, []);

  const registerSectionRef = useCallback((code: string, el: HTMLElement | null) => {
    sectionRefs.current[code] = el;
  }, []);

  const jumpToSubject = useCallback((code: string) => {
    setOpenSubjects((prev) => {
      if (prev.includes(code)) return prev;
      const next = [...prev, code];
      writeJsonStorage(OPEN_SUBJECTS_KEY, next);
      return next;
    });
    setActiveSubjectCode(code);
    const el = sectionRefs.current[code];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  useEffect(() => {
    pendingMarksRef.current = readJsonStorage<PendingMarksDrafts>(PENDING_MARKS_KEY, {});
    pendingExtraRef.current = readJsonStorage<PendingExtraDrafts>(PENDING_EXTRA_KEY, {});

    const cachedSnapshot = readDashboardCache();
    if (cachedSnapshot) {
      applyDashboardSnapshot(cachedSnapshot.data, { fromServer: false });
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
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("storage", onStorage);
    };
  }, [applyDashboardSnapshot, flushAllPending, recomputeSaveState, syncFromServer]);

  // Outside tap + keyboard Escape handling for Trimester dropdown (single-tap friendly)
  useEffect(() => {
    if (!trimesterOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!trimesterRef.current?.contains(e.target as Node)) {
        setTrimesterOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTrimesterOpen(false);
        trimesterBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [trimesterOpen]);

  // Scroll progress bar, smart mobile hide-down/show-up sticky header, and active subject tracking
  useEffect(() => {
    let lastY = window.scrollY;
    let rafId = 0;

    const update = () => {
      rafId = 0;
      const y = window.scrollY;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      setScrollProgress(docHeight > 0 ? Math.min(1, Math.max(0, y / docHeight)) : 0);
      setHasScrolled(y > 48);

      const delta = y - lastY;
      if (y <= 64 || trimesterOpen || analyticsOpen || syncOpen || profileModalOpen) {
        setNavHidden(false);
      } else if (delta > 8) {
        setNavHidden(true);
      } else if (delta < -8) {
        setNavHidden(false);
      }
      lastY = y;

      // Highlight subject section nearest top bar
      let currentCode: string | null = null;
      for (const s of subjects) {
        const el = sectionRefs.current[s.code];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= 160) {
          currentCode = s.code;
        }
      }
      if (!currentCode && subjects[0]) {
        currentCode = subjects[0].code;
      }
      setActiveSubjectCode(currentCode);
    };

    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [subjects, trimesterOpen, analyticsOpen, syncOpen, profileModalOpen]);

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

  const handleExtraChange = useCallback(
    (val: number | null, key?: string) => {
      if (!key) return;
      const extraKey = key as ExtraKey;
      setExtraMarks((prev) => ({ ...prev, [extraKey]: val }));
      const effectiveProfileId =
        profileId ??
        (typeof window !== "undefined" ? localStorage.getItem(PROFILE_ID_KEY) : null);
      if (!effectiveProfileId) return;
      pendingExtraRef.current = {
        ...pendingExtraRef.current,
        [extraKey]: val,
      };
      writeJsonStorage(PENDING_EXTRA_KEY, pendingExtraRef.current);

      const timerKey = `extra_${extraKey}`;
      clearTimeout(saveTimers.current[timerKey]);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setIsOffline(true);
        failedKeysRef.current[timerKey] = "offline";
        recomputeSaveState();
        return;
      }
      setSaveState("saving");
      saveTimers.current[timerKey] = setTimeout(() => {
        void flushExtra(extraKey);
      }, 400);
    },
    [profileId, flushExtra, recomputeSaveState]
  );

  const availableTrimesters = useMemo(
    () => [...new Set(allSubjects.map((s) => s.trimester))].sort(),
    [allSubjects]
  );

  const trimesterOptions = availableTrimesters.length > 0 ? availableTrimesters : [1, 2];

  const overall = useMemo(() => {
    if (subjects.length === 0) return 0;
    let sum = 0;
    for (const s of subjects) {
      sum += computeGrade(marks[s.code] ?? {}).grandTotal;
    }
    return sum / subjects.length;
  }, [subjects, marks]);

  const showPinNudge = useMemo(() => {
    if (hasRecoveryPin || hasRecoveryKey || pinNudgeDismissed) return false;
    if (profileName || profileRegNo) return true;
    return Object.values(marks).some(hasEnteredMarks);
  }, [hasRecoveryPin, hasRecoveryKey, pinNudgeDismissed, profileName, profileRegNo, marks]);

  if (loading) {
    return (
      <main
        aria-busy="true"
        className="mx-auto min-h-[100dvh] max-w-2xl px-4 pb-16 pt-8 sm:px-6 lg:max-w-6xl lg:px-8"
      >
        <div className="sr-only">
          <h1>MBA Grade Tracker</h1>
          <p>
            Track your MBA marks across CIAs, class participation, and end semester exams with live grade calculation and subject-wise analytics.
          </p>
        </div>
        <div className="mb-6 space-y-4">
          <div className="skeleton h-12 w-full rounded-xl" />
          <div className="skeleton h-10 w-64 rounded-xl" />
        </div>
        <div className="mb-8 skeleton h-24 w-full rounded-2xl" />
        <div className="flex flex-col gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="skeleton h-28 w-full rounded-2xl" />
          ))}
        </div>
      </main>
    );
  }

  if (loadError) {
    return (
      <main className="mx-auto flex min-h-[100dvh] max-w-md flex-col items-center justify-center px-4 py-8 text-center">
        <div className="w-full rounded-2xl border border-rose-400/25 bg-white/[0.04] p-6">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-rose-400/30 bg-rose-500/15 text-rose-300">
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
          </div>
          <h1 className="font-sans text-xl leading-7 font-bold text-white">Unable to Load Data</h1>
          <p className="mt-2 font-mono text-sm leading-5 text-rose-300">{loadError}</p>
          <p className="mt-3 text-sm leading-5 text-white/75">
            {loadErrorIsNetwork
              ? "Check your internet connection and retry. Your saved local drafts stay safe."
              : "If this device session expired or mismatched, recover your existing profile or reset this browser."}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                setLoadError(null);
                void syncFromServer();
              }}
              className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] transition-opacity hover:opacity-90"
            >
              Retry
            </button>
            <a
              href="/recover"
              className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full border border-sky-400/35 bg-sky-500/15 px-5 py-2 text-sm leading-5 font-semibold text-sky-200 transition-colors hover:bg-sky-500/25"
            >
              Recover Account
            </a>
            {!loadErrorIsNetwork && !resetConfirm && (
              <button
                type="button"
                onClick={() => setResetConfirm(true)}
                className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full border border-white/20 bg-white/[0.04] px-5 py-2 text-sm leading-5 font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white"
              >
                Reset Browser
              </button>
            )}
          </div>
          {resetConfirm && (
            <div className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 p-4 text-left text-sm leading-5 text-rose-200">
              <p className="mb-3">
                This unlinks this browser and discards any unsynced local marks. Continue?
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetConfirm(false)}
                  className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full border border-white/20 px-4 py-2 text-sm leading-5 text-white/85 hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearLocalSession();
                    window.location.reload();
                  }}
                  className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full bg-rose-500/35 px-4 py-2 text-sm leading-5 font-semibold text-rose-100 hover:bg-rose-500/50"
                >
                  Confirm Reset
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    );
  }

  return (
    <>
      {/* ── Smart Sticky Navigation Bar (auto-hides on mobile scroll down, reveals on scroll up) ── */}
      <nav
        aria-label="Primary navigation"
        className={`sticky top-0 z-30 border-b border-white/10 bg-[#0a0e1a]/90 backdrop-blur-xl transition-transform duration-200 ${
          navHidden ? "-translate-y-full lg:translate-y-0" : "translate-y-0"
        }`}
      >
        {/* 4px GPU-accelerated Scroll Progress Indicator */}
        <div className="h-1 w-full bg-white/[0.06]" aria-hidden="true">
          <div
            className="h-full w-full origin-left bg-gradient-to-r from-sky-400 via-indigo-400 to-emerald-400 transition-transform duration-75"
            style={{ transform: `scaleX(${scrollProgress})` }}
          />
        </div>

        <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6 lg:max-w-6xl lg:px-8">
          {/* Left: Brand cue + Click-activated Trimester switcher */}
          <div className="flex items-center gap-3">
            <span className="hidden font-sans text-base leading-6 font-bold tracking-tight text-white md:inline">
              Grade Tracker
            </span>

            <div className="relative" ref={trimesterRef}>
              <button
                ref={trimesterBtnRef}
                type="button"
                aria-haspopup="listbox"
                aria-expanded={trimesterOpen}
                onClick={() => setTrimesterOpen((v) => !v)}
                className="btn-press inline-flex min-h-[44px] select-none items-center gap-2 rounded-xl border border-white/20 bg-white/[0.06] px-4 py-2 font-mono text-xs leading-4 font-semibold uppercase tracking-[0.05em] text-white transition-colors hover:border-white/30 hover:bg-white/10"
              >
                <span className="h-2 w-2 rounded-full bg-sky-300" aria-hidden="true" />
                <span>Trimester {trimester}</span>
                <svg
                  className={`h-4 w-4 shrink-0 text-white/80 transition-transform duration-200 ${
                    trimesterOpen ? "rotate-180" : ""
                  }`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2.5}
                  aria-hidden="true"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {trimesterOpen && (
                <div
                  role="listbox"
                  aria-label="Select Trimester"
                  onKeyDown={(e) => {
                    const count = trimesterOptions.length;
                    const focusedIdx = optionRefs.current.findIndex(
                      (el) => el === document.activeElement
                    );
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      const next = focusedIdx >= 0 ? (focusedIdx + 1) % count : 0;
                      optionRefs.current[next]?.focus();
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      const prev = focusedIdx >= 0 ? (focusedIdx - 1 + count) % count : count - 1;
                      optionRefs.current[prev]?.focus();
                    } else if (e.key === "Home") {
                      e.preventDefault();
                      optionRefs.current[0]?.focus();
                    } else if (e.key === "End") {
                      e.preventDefault();
                      optionRefs.current[count - 1]?.focus();
                    }
                  }}
                  className="menu-enter absolute left-0 top-full z-40 mt-2 min-w-[208px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-white/15 bg-[#0d1526]/95 p-1 shadow-2xl backdrop-blur-xl"
                >
                  {trimesterOptions.map((t, idx) => {
                    const isActive = t === trimester;
                    return (
                      <button
                        key={t}
                        ref={(el) => {
                          optionRefs.current[idx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        onClick={() => switchTrimester(t)}
                        className={`btn-press flex min-h-[44px] w-full select-none items-center gap-3 rounded-lg px-3 py-2 text-left font-mono text-sm leading-5 transition-colors ${
                          isActive
                            ? "bg-white/15 font-bold text-white"
                            : "text-white/80 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <span
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-white/25 text-xs leading-4 font-bold tabular-nums"
                          style={
                            isActive
                              ? { background: "#93C5FD", borderColor: "#93C5FD", color: "#0A0E1A" }
                              : {}
                          }
                        >
                          {t}
                        </span>
                        <span className="flex-1">Trimester {t}</span>
                        {isActive && (
                          <span className="rounded-full bg-sky-400/20 px-2 py-0 text-xs leading-4 font-semibold text-sky-200">
                            Active
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right: Secondary utilities + 1 High-contrast Primary CTA (Analytics) */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setTrimesterOpen(false);
                setProfileModalOpen(true);
              }}
              title={
                profileName || profileRegNo
                  ? `${profileName ?? ""}${profileRegNo ? ` (${profileRegNo})` : ""}`.trim()
                  : "Edit profile"
              }
              className="btn-press inline-flex min-h-[44px] select-none items-center gap-2 rounded-xl border border-white/20 bg-white/[0.04] px-4 py-2 text-sm leading-5 font-semibold text-white/90 transition-colors hover:border-white/30 hover:bg-white/10"
            >
              <svg className="h-4 w-4 shrink-0 text-violet-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
              <span className="max-w-[96px] truncate sm:max-w-[140px]">
                {profileName || "Profile"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTrimesterOpen(false);
                setSyncOpen(true);
              }}
              className="btn-press inline-flex min-h-[44px] select-none items-center gap-2 rounded-xl border border-white/20 bg-white/[0.04] px-4 py-2 text-sm leading-5 font-semibold text-white/90 transition-colors hover:border-white/30 hover:bg-white/10"
            >
              <svg className="h-4 w-4 shrink-0 text-sky-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              <span>Sync</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTrimesterOpen(false);
                setAnalyticsOpen(true);
              }}
              className="btn-press inline-flex min-h-[44px] select-none items-center gap-2 rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] shadow-[0_0_16px_rgba(147,197,253,0.35)] transition-opacity hover:opacity-90"
            >
              <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              <span>Analytics</span>
            </button>
          </div>
        </div>
      </nav>

      <main className="mx-auto flex min-h-[calc(100dvh-64px)] max-w-2xl flex-col px-4 pb-12 pt-6 sm:px-6 lg:max-w-6xl lg:px-8">
        {/* Top Author Badge */}
        <div className="mb-6 flex justify-center lg:justify-start">
          <div className="inline-flex max-w-full select-none flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-full border border-white/15 bg-white/[0.05] px-4 py-2 shadow-lg backdrop-blur-md">
            <span className="inline-flex items-center gap-2">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
              </span>
              <span className="text-xs leading-4 font-medium uppercase tracking-[0.06em] text-white/75">
                Developed by
              </span>
              <span className="font-mono text-xs leading-4 font-bold text-white">
                Philip Samuel Rajan A Y
              </span>
            </span>
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <span className="rounded-full bg-white/15 px-2 py-0 font-mono text-xs leading-4 font-semibold text-sky-200">
                1MBA J
              </span>
              <span className="text-xs leading-4 text-white/70">&copy; {new Date().getFullYear()}</span>
            </span>
          </div>
        </div>

        {/* Two-column layout: main content left, sticky sidebar right (lg+) */}
        <div className="lg:grid lg:grid-cols-[1fr_320px] lg:gap-8">
          {/* ── LEFT COLUMN: header + cards ── */}
          <div className="min-w-0">
            <header className="mb-6">
              <p className="mb-2 font-mono text-xs leading-4 uppercase tracking-[0.08em] text-white/70">
                MBA · Trimester {trimester}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <h1
                  className="font-sans text-[32px] leading-10 font-bold tracking-[-0.02em] text-white sm:text-4xl sm:leading-[44px]"
                  style={{ textShadow: "0 0 30px rgba(147,197,253,0.25)" }}
                >
                  Grade Tracker
                </h1>
                {(profileName || profileRegNo) && (
                  <span className="rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 font-mono text-xs leading-4 font-semibold text-white/85">
                    {profileName}
                    {profileRegNo ? ` (${profileRegNo})` : ""}
                  </span>
                )}
              </div>

              <p className="mt-3 max-w-[65ch] text-base leading-6 text-white/80">
                Average across {subjects.length} subjects:{" "}
                <span className="font-mono font-bold text-white tabular-nums">
                  {overall.toFixed(1)}
                </span>
                <span className="font-mono text-white/70">/100</span>
              </p>
            </header>

            <div className="ledger-rule mb-6" />

            {(isOffline || saveState === "offline" || saveState === "auth_error" || syncNotice) && (
              <div
                role="status"
                className={`mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-4 ${
                  saveState === "auth_error"
                    ? "border-rose-400/35 bg-rose-500/10"
                    : "border-amber-400/30 bg-amber-500/10"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <svg
                    className={`mt-1 h-5 w-5 shrink-0 ${
                      saveState === "auth_error" ? "text-rose-300" : "text-amber-300"
                    }`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                  </svg>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm leading-5 font-semibold text-white">
                      {saveState === "auth_error"
                        ? "Session expired or revoked"
                        : syncNotice
                        ? syncNotice
                        : "Offline — showing cached data"}
                    </p>
                    <p className="mt-1 text-xs leading-4 text-white/75">
                      {saveState === "auth_error"
                        ? "Recover your account to resume syncing marks across devices."
                        : "Edits are saved on this device and will sync automatically once connected."}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {saveState === "auth_error" ? (
                    <a
                      href="/recover"
                      className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full border border-sky-400/40 bg-sky-500/20 px-4 py-2 font-mono text-xs leading-4 font-semibold text-sky-200 hover:bg-sky-500/30"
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
                      className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full border border-amber-300/35 bg-amber-500/15 px-4 py-2 font-mono text-xs leading-4 font-semibold text-amber-200 hover:bg-amber-500/25"
                    >
                      Retry sync
                    </button>
                  )}
                  {syncNotice && (
                    <button
                      type="button"
                      onClick={() => setSyncNotice(null)}
                      className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 font-mono text-xs leading-4 text-white/75 hover:bg-white/10 hover:text-white"
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </div>
            )}

            {showPinNudge && (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-sky-400/25 bg-sky-500/10 p-4">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <svg className="mt-1 h-5 w-5 shrink-0 text-sky-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                  </svg>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm leading-5 font-semibold text-sky-100">
                      Protect your marks against browser data clears
                    </p>
                    <p className="mt-1 text-xs leading-4 text-white/75">
                      Set a 4–6 digit Recovery PIN so you can restore your grades on any device.
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setProfileModalOpen(true)}
                    className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full border border-sky-400/35 bg-sky-500/20 px-4 py-2 font-mono text-xs leading-4 font-semibold text-sky-100 hover:bg-sky-500/30"
                  >
                    Set PIN
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      localStorage.setItem(PIN_NUDGE_DISMISSED_KEY, "true");
                      setPinNudgeDismissed(true);
                    }}
                    className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 font-mono text-xs leading-4 text-white/75 hover:bg-white/10 hover:text-white"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Subject cards */}
            <section aria-label="Subjects">
              <h2 className="sr-only">Subjects</h2>
              <div className="space-y-4">
                {subjects.map((s, i) => (
                  <SubjectCard
                    key={s.code}
                    subject={s}
                    marks={marks[s.code] ?? STABLE_EMPTY_MARKS}
                    onChange={handleChange}
                    onBatchChange={handleBatchChange}
                    open={openSubjects.includes(s.code)}
                    onToggle={toggleSubjectOpen}
                    index={i}
                    registerSectionRef={registerSectionRef}
                  />
                ))}
              </div>
            </section>

            {/* Empty state when trimester has no subjects */}
            {subjects.length === 0 && !loading && (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/20 p-8 text-center">
                <h2 className="font-sans text-xl leading-7 font-bold text-white">No subjects yet</h2>
                <p className="mt-2 max-w-[65ch] text-base leading-6 text-white/75">
                  Trimester {trimester} subjects haven&apos;t been added yet.
                </p>
                <div className="mt-6 flex flex-wrap justify-center gap-3">
                  {trimesterOptions.some((t) => t !== trimester) ? (
                    <button
                      type="button"
                      onClick={() =>
                        switchTrimester(trimesterOptions.find((t) => t !== trimester) ?? 1)
                      }
                      className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] hover:opacity-90"
                    >
                      Switch to Trimester {trimesterOptions.find((t) => t !== trimester) ?? 1}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void syncFromServer()}
                      className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] hover:opacity-90"
                    >
                      Reload Subjects
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* ── Extra marks (per trimester, not in analytics) ── */}
            {extraItems.length > 0 && (
              <section aria-label="Extra marks" className="mt-8">
                <h2 className="sr-only">Extra Marks</h2>
                <div
                  className="mb-6"
                  style={{
                    borderBottom: "2px dashed rgba(255,255,255,0.16)",
                  }}
                />

                <div className="space-y-4">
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

            {/* Save status */}
            <div className="mt-6 text-center">
              <span
                className={`font-mono text-xs leading-4 font-medium ${
                  saveState === "auth_error"
                    ? "text-rose-300"
                    : saveState === "offline" || saveState === "error"
                    ? "text-amber-300"
                    : "text-white/70"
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
          </div>

          {/* ── RIGHT SIDEBAR (lg+ local subject navigation + overall summary) ── */}
          <aside className="hidden lg:block">
            <div className="dark-scroll sticky top-24 max-h-[calc(100dvh-7rem)] space-y-6 overflow-y-auto pr-1">
              <SidebarOverallCard
                trimester={trimester}
                overall={overall}
                subjectCount={subjects.length}
              />

              {/* Local Subject Navigation (scrolls & opens subject, tracks active scroll position) */}
              {subjects.length > 0 && (
                <div
                  className="glass-card--static sidebar-enter rounded-2xl p-6"
                  style={{ ["--accent" as any]: "#93C5FD", ["--glow" as any]: "rgba(147,197,253,0.2)", ["--delay" as any]: "140ms" }}
                >
                  <p className="mb-3 font-mono text-xs leading-4 uppercase tracking-[0.06em] text-white/70">
                    Subject Jump Menu
                  </p>
                  <div className="space-y-2">
                    {subjects.map((s) => {
                      const grade = computeGrade(marks[s.code] ?? {});
                      const color = getSubjectColor(s.code);
                      const isActive = activeSubjectCode === s.code;
                      return (
                        <button
                          key={s.code}
                          type="button"
                          onClick={() => jumpToSubject(s.code)}
                          className={`btn-press flex min-h-[44px] w-full flex-col justify-center rounded-xl border px-3 py-2 text-left transition-colors ${
                            isActive
                              ? "border-white/25 bg-white/10"
                              : "border-transparent bg-white/[0.03] hover:border-white/15 hover:bg-white/[0.06]"
                          }`}
                        >
                          <div className="mb-1 flex w-full items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <span
                                className="font-mono text-xs leading-4 font-semibold"
                                style={{ color: color.accent }}
                              >
                                {s.code}
                              </span>
                              <p className="truncate font-sans text-xs leading-4 text-white/80">
                                {s.full_name}
                              </p>
                            </div>
                            <span className="shrink-0 font-mono text-xs leading-4 font-bold text-white tabular-nums">
                              {grade.grandTotal.toFixed(1)}
                            </span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className="progress-bar h-full rounded-full"
                              style={{
                                width: `${Math.min(grade.percentage, 100)}%`,
                                background: color.accent,
                              }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quick actions */}
              <div
                className="glass-card--static sidebar-enter rounded-2xl p-6"
                style={{ ["--accent" as any]: "#93C5FD", ["--glow" as any]: "rgba(147,197,253,0.15)", ["--delay" as any]: "200ms" }}
              >
                <p className="mb-3 font-mono text-xs leading-4 uppercase tracking-[0.06em] text-white/70">
                  Quick Actions
                </p>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setAnalyticsOpen(true)}
                    className="btn-press flex min-h-[44px] w-full items-center gap-3 rounded-xl bg-[#93C5FD] px-4 py-2 text-left text-sm leading-5 font-bold text-[#0A0E1A] transition-opacity hover:opacity-90"
                  >
                    <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                    </svg>
                    <span>View Analytics</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSyncOpen(true)}
                    className="btn-press flex min-h-[44px] w-full items-center gap-3 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 text-left text-sm leading-5 font-medium text-white/90 transition-colors hover:border-white/25 hover:bg-white/10"
                  >
                    <svg className="h-4 w-4 shrink-0 text-sky-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    <span>Sync Device</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setProfileModalOpen(true)}
                    className="btn-press flex min-h-[44px] w-full items-center gap-3 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 text-left text-sm leading-5 font-medium text-white/90 transition-colors hover:border-white/25 hover:bg-white/10"
                  >
                    <svg className="h-4 w-4 shrink-0 text-violet-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                    </svg>
                    <span>Edit Profile</span>
                  </button>
                </div>
              </div>

              <div className="text-center">
                <span
                  className={`font-mono text-xs leading-4 ${
                    saveState === "auth_error"
                      ? "text-rose-300"
                      : saveState === "offline" || saveState === "error"
                      ? "text-amber-300"
                      : "text-white/70"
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
        </div>

        {/* Below-the-fold scroll cue on initial load */}
        {subjects.length >= 3 && !hasScrolled && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed bottom-4 left-1/2 z-20 -translate-x-1/2 transition-opacity duration-200 lg:hidden"
          >
            <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-[#0d1526]/90 px-4 py-2 font-mono text-xs leading-4 font-semibold text-white/90 shadow-xl backdrop-blur-md">
              <span>Scroll for subjects</span>
              <svg className="h-4 w-4 text-sky-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </div>
        )}

        {/* Footer navigation & copyright */}
        <footer className="mt-auto pt-12">
          <div className="ledger-rule mb-6" />
          <div className="flex flex-col items-center justify-between gap-4 sm:flex-row">
            <p className="font-mono text-xs leading-4 text-white/70">
              Developed by Philip Samuel Rajan A Y, 1MBA J &copy; {new Date().getFullYear()}.
            </p>
            <nav aria-label="Footer links" className="flex flex-wrap items-center gap-2">
              <a
                href="/recover"
                className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2 font-mono text-xs leading-4 font-medium text-white/75 transition-colors hover:bg-white/10 hover:text-white"
              >
                Recover Data
              </a>
              <a
                href="/admin"
                className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2 font-mono text-xs leading-4 font-medium text-white/75 transition-colors hover:bg-white/10 hover:text-white"
              >
                Admin
              </a>
            </nav>
          </div>
        </footer>
      </main>

      {syncOpen && (
        <SyncModal
          hasRecoveryKey={hasRecoveryKey}
          hasSession={Boolean(profileId)}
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
          hasSession={Boolean(profileId)}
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
    </>
  );
}
