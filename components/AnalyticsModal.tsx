"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Subject, Marks } from "@/types";
import type { ExtraKey } from "@/lib/extraMarks";
import { buildStudentMarksCsv, downloadCsvFile } from "@/lib/csv";
import StatusMark from "@/components/reactbits/StatusMark";
import {
  BarChartRow,
  SummaryStats,
  TrimesterMetricMode,
  barTextColor,
  computeComponentAnalytics,
  computeOverviewAnalytics,
  computeTrimesterComparison,
  fmt,
  getComponentAnalyticsValue,
  getTrimesterComponents,
} from "@/lib/analytics";
import {
  computeGrade,
  getComponentRawValue,
  getComponentScaledValue,
  getDefaultSplitUp,
} from "@/lib/grading";
import { getSubjectColor, isValidHexColor } from "@/lib/subjectColors";
import RubberSegment from "@/components/reactbits/RubberSegment";
import AnalyticsGoalView from "@/components/AnalyticsGoalView";
import { OriginRect, useOriginTransition } from "@/components/useOriginTransition";

const ChartLoadingFallback = () => (
  <div className="h-56 w-full animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.025] sm:h-60" />
);

const AnalyticsBarChart = dynamic(() => import("@/components/AnalyticsBarChart"), {
  ssr: false,
  loading: ChartLoadingFallback,
});

const AnalyticsRadarChart = dynamic(() => import("@/components/AnalyticsRadarChart"), {
  ssr: false,
  loading: ChartLoadingFallback,
});

const AnalyticsTrimesterChart = dynamic(() => import("@/components/AnalyticsTrimesterChart"), {
  ssr: false,
  loading: ChartLoadingFallback,
});

interface AnalyticsModalProps {
  subjects: Subject[];
  marks: Record<string, Partial<Marks>>;
  allSubjects?: Subject[];
  activeTrimester?: number;
  extraMarks?: Partial<Record<ExtraKey, number | null>>;
  profileName?: string | null;
  profileRegNo?: string | null;
  targetPct?: number;
  onTargetPctChange?: (pct: number) => void;
  originRect?: OriginRect | null;
  embedded?: boolean;
  onClose: () => void;
}

type ScopeKey = "trimester" | "allTrimesters";
type ViewKey = "table" | "bar" | "radar" | "goal";
type TrimesterViewKey = "table" | "bar";

function formatDelta(
  delta: number | null,
  suffix = ""
): { text: string; color: string } {
  if (delta == null) return { text: "—", color: "rgba(255,255,255,0.3)" };
  const rounded = Number(delta.toFixed(1));
  if (rounded === 0) return { text: "avg", color: "rgba(255,255,255,0.65)" };
  if (rounded > 0) return { text: `+${fmt(rounded)}${suffix}`, color: "#34D399" };
  return { text: `${fmt(rounded)}${suffix}`, color: "#F87171" };
}

export default function AnalyticsModal({
  subjects,
  marks,
  allSubjects,
  activeTrimester,
  extraMarks,
  profileName,
  profileRegNo,
  targetPct,
  onTargetPctChange,
  originRect = null,
  embedded = false,
  onClose,
}: AnalyticsModalProps) {
  const [scope, setScope] = useState<ScopeKey>("trimester");
  const [exported, setExported] = useState(false);
  const exportTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (exportTimerRef.current != null) window.clearTimeout(exportTimerRef.current);
    };
  }, []);
  const [inspectedTrimester, setInspectedTrimester] = useState<number | null>(null);
  const [trimesterMode, setTrimesterMode] = useState<TrimesterMetricMode>("total");
  const [trimesterView, setTrimesterView] = useState<TrimesterViewKey>("table");
  const [showSplitBars, setShowSplitBars] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState<ViewKey>("table");
  const [radarSubjectCode, setRadarSubjectCode] = useState<string>("all");
  const { panelRef, contentRef, backdropRef, requestClose } = useOriginTransition({
    originRect,
    onClose,
    lockBodyScroll: !embedded,
    handleEscape: !embedded,
  });

  const resolvedAllSubjects = useMemo(
    () => (allSubjects ?? subjects).filter((s) => !s.is_archived),
    [allSubjects, subjects]
  );

  const trimesterComparison = useMemo(
    () => computeTrimesterComparison(resolvedAllSubjects, marks, trimesterMode),
    [resolvedAllSubjects, marks, trimesterMode]
  );

  const canCompareTrimesters = trimesterComparison.canCompare;
  const effectiveScope: ScopeKey =
    canCompareTrimesters && scope === "allTrimesters" ? "allTrimesters" : "trimester";
  const isAllTrimesters = effectiveScope === "allTrimesters";

  const currentTrimesterNumber = useMemo(() => {
    if (inspectedTrimester != null) return inspectedTrimester;
    if (typeof activeTrimester === "number" && Number.isInteger(activeTrimester)) {
      return activeTrimester;
    }
    return subjects[0]?.trimester ?? null;
  }, [inspectedTrimester, activeTrimester, subjects]);

  const scopedSubjects = useMemo(() => {
    if (inspectedTrimester != null) {
      return resolvedAllSubjects.filter((s) => s.trimester === inspectedTrimester);
    }
    return subjects;
  }, [inspectedTrimester, resolvedAllSubjects, subjects]);

  const trimesterComps = useMemo(() => getTrimesterComponents(scopedSubjects), [scopedSubjects]);

  const validSelected = useMemo(
    () => selected.filter((key) => trimesterComps.some((c) => c.key === key)),
    [selected, trimesterComps]
  );

  const toggleComp = (key: string) => {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const activeComps = useMemo(
    () => trimesterComps.filter((c) => validSelected.includes(c.key)),
    [trimesterComps, validSelected]
  );

  const isOverview = activeComps.length === 0;
  const isSingle = activeComps.length === 1;
  const isMulti = activeComps.length >= 2;
  const singleComp = isSingle ? activeComps[0] : null;
  const accentColor = isAllTrimesters
    ? "#9B6BFF"
    : isMulti
      ? "#9B6BFF"
      : (activeComps[0]?.color ?? "#9B6BFF");

  const {
    overviewData,
    stackedData,
    overviewStats,
    hasOverviewMarks,
    stackComponents,
    isNormalized: isOverviewNormalized,
    uniformTotalMax,
  } = useMemo(() => computeOverviewAnalytics(scopedSubjects, marks), [scopedSubjects, marks]);

  const {
    multiData,
    compAvgs,
    singleStats,
    multiStats,
    selectedMax,
    hasComponentMarks,
    isNormalized: isCompNormalized = false,
  } = useMemo(
    () => computeComponentAnalytics(scopedSubjects, marks, activeComps),
    [scopedSubjects, marks, activeComps]
  );

  const overviewByShortName = useMemo(() => {
    const map = new Map<string, { grandTotal?: number; totalMax?: number; percentage: number }>();
    for (const row of overviewData) {
      map.set(row.subject, {
        grandTotal: row.grandTotal,
        totalMax: row.totalMax,
        percentage: row.percentage,
      });
    }
    return map;
  }, [overviewData]);

  // Flatten component values onto dedicated `__bar_<key>` fields so Recharts works
  // identically for legacy and custom component keys, normalized when weights vary.
  const barMultiData: BarChartRow[] = useMemo(() => {
    if (isOverview) return [];
    return multiData.map((row) => {
      const flat: BarChartRow = { ...row, __orig: row };
      for (const c of activeComps) {
        const raw = getComponentAnalyticsValue(row, c.key);
        if (isCompNormalized) {
          const denom = isSingle ? (row.__compMaxes?.[c.key] ?? c.max) : row.__selectedMax;
          const pctVal =
            raw != null && denom > 0 ? Number(((raw / denom) * 100).toFixed(2)) : null;
          flat[`__bar_${c.key}`] = pctVal ?? (isMulti ? 0 : null);
        } else {
          flat[`__bar_${c.key}`] = raw ?? (isMulti ? 0 : null);
        }
      }
      return flat;
    });
  }, [multiData, activeComps, isOverview, isCompNormalized, isSingle, isMulti]);

  // Subject Deep-Dive radar data (when a specific subject is selected inside Radar view)
  const resolvedRadarSubject = useMemo(() => {
    if (radarSubjectCode === "all") return null;
    return scopedSubjects.find((s) => s.code === radarSubjectCode) ?? null;
  }, [scopedSubjects, radarSubjectCode]);

  const deepDiveData = useMemo(() => {
    if (!resolvedRadarSubject) return null;
    const m = marks[resolvedRadarSubject.code] ?? {};
    const splitUp =
      Array.isArray(resolvedRadarSubject.split_up) && resolvedRadarSubject.split_up.length > 0
        ? resolvedRadarSubject.split_up
        : getDefaultSplitUp(resolvedRadarSubject.code);
    const grade = computeGrade(m, splitUp);
    const color = getSubjectColor(resolvedRadarSubject.code, resolvedRadarSubject.color_hex);

    const points = splitUp.map((comp) => {
      const raw = getComponentRawValue(m, comp);
      const scaled = getComponentScaledValue(m, comp);
      const pct =
        scaled != null && comp.weight > 0
          ? Number(((scaled / comp.weight) * 100).toFixed(1))
          : 0;
      return {
        key: comp.key,
        component: comp.shortLabel,
        label: comp.label,
        percentage: pct,
        raw,
        maxRaw: comp.maxRaw,
        scaled,
        weight: comp.weight,
        hasMark: raw != null,
        color: isValidHexColor(comp.color) ? comp.color! : color.accent,
      };
    });

    return {
      subject: resolvedRadarSubject,
      grade,
      color,
      points,
      hasAny: points.some((p) => p.hasMark),
    };
  }, [resolvedRadarSubject, marks]);

  const overviewDenominator = uniformTotalMax ?? 100;

  const headerSub = isAllTrimesters
    ? trimesterMode === "evaluated"
      ? "Overall pace across trimesters · evaluated marks only · excludes Mentoring, AIM & SCP"
      : "Overall comparison across trimesters · subject marks only · excludes Mentoring, AIM & SCP"
    : view === "goal"
      ? "Target goal planner & what-if simulator · non-destructive"
      : isOverview
      ? isOverviewNormalized
        ? "Normalized % across mixed mark totals · out of 100%"
        : `Grand total across all components · out of ${overviewDenominator} marks`
      : isSingle
        ? isCompNormalized
          ? `${singleComp!.label} · normalized % across differing weights`
          : `${singleComp!.label} · out of ${singleComp!.max} marks`
        : isCompNormalized
          ? `${activeComps.map((c) => c.shortLabel).join(" + ")} · normalized % across differing totals`
          : `${activeComps.map((c) => c.shortLabel).join(" + ")} · out of ${selectedMax} marks`;

  const hasAnyChartData = isOverview ? hasOverviewMarks : hasComponentMarks;
  const statsObj: SummaryStats | null = isOverview
    ? overviewStats
    : isSingle
      ? singleStats
      : multiStats;
  const statColor = isOverview ? "#B794FF" : (singleComp?.color ?? "#B794FF");
  const showExtremeBadges =
    statsObj != null && statsObj.best.subject !== statsObj.worst.subject;

  const viewTabs: { key: ViewKey; label: string }[] = isOverview
    ? [
        { key: "table", label: "Table" },
        { key: "bar", label: "Bar" },
        { key: "radar", label: "Radar" },
        { key: "goal", label: "Goal" },
      ]
    : [
        { key: "table", label: "Table" },
        { key: "bar", label: "Bar" },
        { key: "goal", label: "Goal" },
      ];

  const activeView: ViewKey = !isOverview && view === "radar" ? "table" : view;
  const modalWidthClass = !isAllTrimesters && activeComps.length >= 4 ? "max-w-[740px]" : "max-w-2xl";
  const trimesterSummary = trimesterComparison.summary;
  const showTrimesterExtremeBadges =
    trimesterSummary != null &&
    trimesterSummary.best.trimester !== trimesterSummary.worst.trimester;

  const bodyContent = (
        <div className={embedded ? "space-y-3.5" : "space-y-3.5 overflow-y-auto overscroll-contain px-4 py-3.5 sm:px-5 sm:py-4"}>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-[11px] font-semibold leading-relaxed text-white/55 sm:truncate sm:text-xs">
              {embedded ? headerSub : ""}
            </p>
            <button
              type="button"
              onClick={() => {
                const exportScope = effectiveScope;
                const exportSubjects =
                  exportScope === "allTrimesters" ? resolvedAllSubjects : scopedSubjects;
                const csv = buildStudentMarksCsv({
                  subjects: exportSubjects,
                  marks,
                  extraMarks,
                  profileName,
                  profileRegNo,
                  scope: exportScope,
                  activeTrimester: inspectedTrimester ?? activeTrimester,
                });
                const stamp = new Date().toISOString().slice(0, 10);
                const slug =
                  exportScope === "allTrimesters"
                    ? "all-trimesters"
                    : `trimester-${inspectedTrimester ?? activeTrimester ?? 1}`;
                downloadCsvFile(`scoretracker-${slug}-${stamp}.csv`, csv);
                setExported(true);
                if (exportTimerRef.current != null) window.clearTimeout(exportTimerRef.current);
                exportTimerRef.current = window.setTimeout(() => setExported(false), 1800);
              }}
              className="btn-press inline-flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-emerald-400/25 bg-emerald-500/10 px-3 font-mono text-[11px] font-semibold text-emerald-200 transition-colors hover:border-emerald-400/40 hover:bg-emerald-500/20 sm:h-8 sm:w-auto"
            >
              {exported ? (
                <StatusMark status="done" strike={false} size={14} doneColor="#2DD4A3" className="shrink-0" />
              ) : (
                <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
                </svg>
              )}
              <span>{exported ? "Exported" : "Export CSV"}</span>
            </button>
          </div>
          {/* ── Optional Scope toggle (only when 2+ trimesters exist) ── */}
          {canCompareTrimesters && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <RubberSegment
                items={[
                  {
                    value: "trimester",
                    label:
                      currentTrimesterNumber != null
                        ? `Trimester ${currentTrimesterNumber}`
                        : "Current",
                  },
                  { value: "allTrimesters", label: "All Trimesters" },
                ]}
                value={effectiveScope}
                onChange={(val) => {
                  const next = val as ScopeKey;
                  if (next !== effectiveScope) {
                    setScope(next);
                    if (next === "allTrimesters") {
                      setInspectedTrimester(null);
                      setRadarSubjectCode("all");
                    }
                  }
                }}
                trackColor="#26252B"
                thumbColor="#3B48F6"
                textColor="#ffffff"
                activeTextColor="#ffffff"
                size="sm"
                radius={999}
                inset={3}
                stretch={90}
                squash={3}
                speed={1}
                glide={75}
                draggable
                disabled={false}
                className="border border-white/10"
                aria-label="Analytics scope"
              />
              {!isAllTrimesters && inspectedTrimester != null && (
                <button
                  type="button"
                  onClick={() => {
                    setInspectedTrimester(null);
                    setSelected([]);
                    setRadarSubjectCode("all");
                    setScope("allTrimesters");
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-2.5 font-mono text-[11px] font-bold text-white/75 transition-colors hover:border-white/25 hover:text-white"
                >
                  <span aria-hidden="true">←</span>
                  <span>All Trimesters</span>
                </button>
              )}
            </div>
          )}

          {isAllTrimesters ? (
            <>
              {/* ── All Trimesters controls: Basis + View ── */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/55">
                    Basis
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { key: "total", label: "Total %" },
                        { key: "evaluated", label: "Evaluated %" },
                      ] as const
                    ).map((opt) => {
                      const active = trimesterMode === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            if (trimesterMode !== opt.key) {
                              setTrimesterMode(opt.key);
                            }
                          }}
                          className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-bold leading-none transition-[background-color,border-color,color] ${
                            active
                              ? "border-transparent bg-[#3B48F6] text-white"
                              : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/55">
                    View
                  </p>
                  <RubberSegment
                    items={[
                      {
                        value: "table",
                        label: "Table",
                        icon: (
                          <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                          </svg>
                        ),
                      },
                      {
                        value: "bar",
                        label: "Bar",
                        icon: (
                          <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M7 20V10m5 10V4m5 16v-7" />
                          </svg>
                        ),
                      },
                    ]}
                    value={trimesterView}
                    onChange={(val) => {
                      const next = val as TrimesterViewKey;
                      if (next !== trimesterView) {
                        setTrimesterView(next);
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
                    aria-label="Trimester comparison view mode"
                  />
                </div>
              </div>

              {/* ── Partial coverage hint (Total % basis only) ── */}
              {trimesterMode === "total" && trimesterSummary?.hasPartialCoverage && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-[11px] text-amber-200/90">
                  <span>
                    Some trimesters are still in progress. Switch to{" "}
                    <strong className="font-bold text-amber-100">Evaluated %</strong> to compare
                    pace fairly.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTrimesterMode("evaluated");
                    }}
                    className="rounded-full bg-amber-400/20 px-2.5 py-0.5 font-mono text-[10px] font-bold text-amber-100 transition-colors hover:bg-amber-400/30"
                  >
                    Switch
                  </button>
                </div>
              )}

              {/* ── Tier 1 Summary Cards ── */}
              {trimesterSummary && (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  <div className="col-span-2 flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.035] p-3 sm:col-span-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#B794FF]">
                        Overall Avg
                      </span>
                      <span className="rounded-full bg-[#B794FF]/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#B794FF]">
                        {trimesterSummary.evaluatedTrimesterCount}/{trimesterSummary.totalTrimesterCount}
                      </span>
                    </div>
                    <div className="mt-1 flex items-baseline gap-1">
                      <span className="font-mono text-xl font-bold tabular-nums text-white sm:text-2xl">
                        {fmt(trimesterSummary.avgPct)}
                      </span>
                      <span className="font-mono text-xs font-bold text-white/55 sm:text-sm">%</span>
                    </div>
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(trimesterSummary.avgPct, 100)}%`,
                          backgroundColor: "#B794FF",
                        }}
                      />
                    </div>
                  </div>

                  <div className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-emerald-400/15 bg-emerald-400/[0.035] p-3">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                      Best Trimester
                    </span>
                    <div className="mt-0.5 min-w-0">
                      <span className="block truncate font-mono text-[17px] font-bold text-white sm:text-lg">
                        {trimesterSummary.best.shortLabel}
                      </span>
                      <span className="block truncate text-[10px] font-medium text-white/55">
                        {trimesterSummary.best.evaluatedSubjectCount}/
                        {trimesterSummary.best.subjectCount} subj ·{" "}
                        {fmt(trimesterSummary.best.coveragePct)}% graded
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-xs font-bold tabular-nums text-emerald-300">
                      {fmt(trimesterSummary.best.pct)}%
                    </div>
                  </div>

                  {trimesterSummary.trendDelta != null ? (
                    <div className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.035] p-3">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-white/60">
                        Trend
                      </span>
                      <div className="mt-0.5 min-w-0">
                        <span className="block truncate font-mono text-[17px] font-bold text-white sm:text-lg">
                          {trimesterSummary.trendFromLabel} → {trimesterSummary.trendToLabel}
                        </span>
                        <span className="block truncate text-[10px] font-medium text-white/55">
                          Lowest: {trimesterSummary.worst.shortLabel} ({fmt(trimesterSummary.worst.pct)}%)
                        </span>
                      </div>
                      <div
                        className="mt-1 font-mono text-xs font-bold tabular-nums"
                        style={{
                          color:
                            trimesterSummary.trendDelta > 0
                              ? "#34D399"
                              : trimesterSummary.trendDelta < 0
                                ? "#F87171"
                                : "rgba(255,255,255,0.65)",
                        }}
                      >
                        {trimesterSummary.trendDelta > 0
                          ? `+${fmt(trimesterSummary.trendDelta)}%`
                          : trimesterSummary.trendDelta < 0
                            ? `${fmt(trimesterSummary.trendDelta)}%`
                            : "No change"}
                      </div>
                    </div>
                  ) : (
                    <div className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-rose-400/15 bg-rose-400/[0.035] p-3">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-rose-400">
                        Lowest
                      </span>
                      <div className="mt-0.5 min-w-0">
                        <span className="block truncate font-mono text-[17px] font-bold text-white sm:text-lg">
                          {trimesterSummary.worst.shortLabel}
                        </span>
                        <span className="block truncate text-[10px] font-medium text-white/55">
                          {trimesterSummary.worst.evaluatedSubjectCount}/
                          {trimesterSummary.worst.subjectCount} subj
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-xs font-bold tabular-nums text-rose-300">
                        {fmt(trimesterSummary.worst.pct)}%
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="ledger-rule" />

              {trimesterView === "table" ? (
                <div>
                  <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-white/65 sm:text-xs">
                    Overall by Trimester ({trimesterMode === "evaluated" ? "Evaluated Pace" : "Total %"})
                  </p>
                  <div className="overflow-hidden overflow-x-auto rounded-xl border border-white/[0.08] bg-white/[0.02]">
                    <table className="w-full font-mono text-[13px] sm:text-sm">
                      <thead>
                        <tr className="border-b border-white/[0.08] bg-white/[0.03]">
                          <th className="px-3 py-2 text-left text-[11px] font-bold uppercase tracking-wider text-white/65">
                            Trimester
                          </th>
                          <th className="px-2.5 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-[#00C8FF] whitespace-nowrap">
                            Internal
                          </th>
                          <th className="px-2.5 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-white/60 whitespace-nowrap">
                            End Sem
                          </th>
                          <th className="border-l border-white/[0.07] bg-white/[0.025] px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-[#B794FF] whitespace-nowrap">
                            Overall
                          </th>
                          <th className="px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-white/65 whitespace-nowrap">
                            Δ Prev
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {trimesterComparison.rows.map((row) => {
                          const isBest =
                            showTrimesterExtremeBadges &&
                            row.hasMarks &&
                            row.trimester === trimesterSummary!.best.trimester;
                          const isWorst =
                            showTrimesterExtremeBadges &&
                            row.hasMarks &&
                            row.trimester === trimesterSummary!.worst.trimester;
                          const deltaStyle = formatDelta(
                            row.hasMarks && row.deltaFromPrev != null ? row.deltaFromPrev : null,
                            "%"
                          );
                          return (
                            <tr
                              key={row.trimester}
                              onClick={() => {
                                setInspectedTrimester(row.trimester);
                                setSelected([]);
                                setRadarSubjectCode("all");
                                setScope("trimester");
                              }}
                              title={`Inspect ${row.label} subjects`}
                              className="cursor-pointer border-b border-white/[0.05] transition-colors last:border-0 hover:bg-white/[0.04]"
                            >
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-white">{row.shortLabel}</span>
                                  {isBest && (
                                    <span className="rounded-full bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-emerald-300">
                                      top
                                    </span>
                                  )}
                                  {isWorst && (
                                    <span className="rounded-full bg-rose-400/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-rose-300">
                                      low
                                    </span>
                                  )}
                                </div>
                                <p className="mt-0.5 text-[10px] font-medium text-white/45 whitespace-nowrap">
                                  {row.evaluatedSubjectCount}/{row.subjectCount} subj ·{" "}
                                  {fmt(row.coveragePct)}% graded
                                </p>
                              </td>
                              <td className="px-2.5 py-2 text-right font-bold tabular-nums whitespace-nowrap">
                                {row.activeInternalPct != null ? (
                                  <span className="text-[#00C8FF]">
                                    {fmt(row.activeInternalPct)}%
                                  </span>
                                ) : (
                                  <span className="text-white/25">—</span>
                                )}
                              </td>
                              <td className="px-2.5 py-2 text-right font-bold tabular-nums whitespace-nowrap">
                                {row.activeEndPct != null ? (
                                  <span className="text-white/75">
                                    {fmt(row.activeEndPct)}%
                                  </span>
                                ) : (
                                  <span className="text-white/25">—</span>
                                )}
                              </td>
                              <td className="border-l border-white/[0.07] bg-white/[0.025] px-3 py-2 text-right font-bold tabular-nums whitespace-nowrap">
                                {row.hasMarks ? (
                                  <span>
                                    <span style={{ color: "#B794FF" }}>
                                      {fmt(row.activePct)}%
                                    </span>
                                    {trimesterMode === "total" &&
                                      row.avgRawScore != null &&
                                      row.uniformTotalMax != null && (
                                        <span className="ml-1.5 text-[11px] font-medium text-white/40">
                                          ({fmt(row.avgRawScore)}/{row.uniformTotalMax})
                                        </span>
                                      )}
                                  </span>
                                ) : (
                                  <span className="text-white/25">—</span>
                                )}
                              </td>
                              <td
                                className="px-3 py-2 text-right font-bold tabular-nums whitespace-nowrap"
                                style={{ color: deltaStyle.color }}
                              >
                                {row.deltaFromPrev === 0 && row.hasMarks ? "flat" : deltaStyle.text}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="border-t border-white/10 bg-white/[0.04]">
                          <td className="px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-white/80">
                            Cumulative
                          </td>
                          <td className="px-2.5 py-2 text-right font-bold tabular-nums text-[#00C8FF]">
                            {trimesterSummary?.avgInternalPct != null
                              ? `${fmt(trimesterSummary.avgInternalPct)}%`
                              : "—"}
                          </td>
                          <td className="px-2.5 py-2 text-right font-bold tabular-nums text-white/75">
                            {trimesterSummary?.avgEndPct != null
                              ? `${fmt(trimesterSummary.avgEndPct)}%`
                              : "—"}
                          </td>
                          <td className="border-l border-white/[0.07] bg-white/[0.03] px-3 py-2 text-right font-bold tabular-nums text-[#B794FF]">
                            {trimesterSummary ? `${fmt(trimesterSummary.avgPct)}%` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right text-xs font-bold text-white/55">
                            avg
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <p className="mt-2 font-mono text-[10px] text-white/35">
                    Tip: click any trimester row to inspect its subjects. Extra marks (Mentoring, AIM, SCP) are excluded.
                  </p>
                </div>
              ) : (
                <div>
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-white/65 sm:text-xs">
                      {showSplitBars
                        ? "Internal vs End Sem vs Overall (%)"
                        : `Overall % per Trimester (${trimesterMode === "evaluated" ? "Evaluated Pace" : "Total %"})`}
                    </p>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (showSplitBars) {
                            setShowSplitBars(false);
                          }
                        }}
                        className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold transition-[background-color,border-color,color] ${
                          !showSplitBars
                            ? "border-transparent bg-[#3B48F6] text-white"
                            : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/25 hover:text-white"
                        }`}
                      >
                        Overall
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!showSplitBars) {
                            setShowSplitBars(true);
                          }
                        }}
                        className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold transition-[background-color,border-color,color] ${
                          showSplitBars
                            ? "border-transparent bg-[#3B48F6] text-white"
                            : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/25 hover:text-white"
                        }`}
                      >
                        Split
                      </button>
                    </div>
                  </div>
                  {!trimesterComparison.hasAnyMarks ? (
                    <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-white/10 text-center text-xs font-semibold text-white/55">
                      Enter marks on any subject card to compare trimesters.
                    </div>
                  ) : (
                    <>
                      <AnalyticsTrimesterChart
                        rows={trimesterComparison.rows}
                        summary={trimesterSummary}
                        mode={trimesterMode}
                        showSplit={showSplitBars}
                      />
                      {showSplitBars && (
                        <div className="mt-2.5 flex flex-wrap justify-center gap-3.5">
                          {[
                            { key: "internal", label: "Internal", color: "#00C8FF" },
                            { key: "end", label: "End Sem", color: "#6E6E76" },
                            { key: "overall", label: "Overall", color: "#9B6BFF" },
                          ].map((item) => (
                            <div key={item.key} className="flex items-center gap-1.5">
                              <span
                                className="h-2.5 w-2.5 rounded-sm"
                                style={{ backgroundColor: item.color }}
                              />
                              <span className="font-mono text-[11px] font-bold text-white/75">
                                {item.label}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
          {/* ── Controls: Component pills + View switcher ── */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            {activeView !== "goal" ? (
              <div>
                <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/55">
                  Component
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelected([]);
                    }}
                    className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-bold leading-none transition-[background-color,border-color,color] ${
                      isOverview
                        ? "border-transparent text-white"
                        : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                    }`}
                    style={
                      isOverview
                        ? { backgroundColor: "#3B48F6" }
                        : {}
                    }
                  >
                    ALL
                  </button>
                  <span className="inline-flex h-4 select-none items-center text-[11px] text-white/20">
                    |
                  </span>
                  {trimesterComps.map((c) => {
                    const active = validSelected.includes(c.key);
                    return (
                      <button
                        type="button"
                        key={c.key}
                        onClick={() => toggleComp(c.key)}
                        className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-bold leading-none transition-[background-color,border-color,color] ${
                          active
                            ? "border-transparent"
                            : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                        }`}
                        style={
                          active
                            ? { backgroundColor: c.color, color: barTextColor(c.color) }
                            : {}
                        }
                      >
                        {c.shortLabel}
                      </button>
                    );
                  })}
                  {validSelected.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelected([]);
                      }}
                      className="inline-flex h-8 items-center justify-center rounded-full px-2 font-mono text-[11px] font-bold text-white/55 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      clear
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="hidden sm:block" />
            )}

            <div className={activeView === "goal" ? "w-full sm:w-auto" : ""}>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/55">
                View
              </p>
              <RubberSegment
                items={viewTabs.map((vt) => ({
                  value: vt.key,
                  label: vt.label,
                  icon: (
                    <span className="hidden sm:inline-flex">
                      {vt.key === "table" ? (
                        <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                        </svg>
                      ) : vt.key === "bar" ? (
                        <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M7 20V10m5 10V4m5 16v-7" />
                        </svg>
                      ) : vt.key === "radar" ? (
                        <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                          <circle cx="12" cy="12" r="8" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      ) : (
                        <svg aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v3m0 12v3m9-9h-3M6 12H3m13.95-4.95l-2.12 2.12M9.17 14.83l-2.12 2.12m9.9 0l-2.12-2.12M9.17 9.17L7.05 7.05" />
                        </svg>
                      )}
                    </span>
                  ),
                }))}
                value={activeView}
                onChange={(val) => {
                  const next = val as ViewKey;
                  if (next !== activeView) {
                    setView(next);
                  }
                }}
                trackColor="#26252B"
                thumbColor="#3B48F6"
                textColor="#ffffff"
                activeTextColor="#ffffff"
                size="sm"
                radius={999}
                inset={3}
                equalSlots
                stretch={100}
                squash={3}
                speed={1}
                glide={75}
                draggable
                disabled={false}
                className="w-full max-w-full border border-white/10 sm:w-auto"
                aria-label="Analytics view mode"
              />
            </div>
          </div>

          {/* ── Tier 1: Overall / Primary Stat Cards (Overview, Single & Multi) ── */}
          {activeView !== "goal" && statsObj && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {/* Overall Avg Card */}
              <div className="col-span-2 flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.035] p-3 sm:col-span-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: statColor }}
                  >
                    {isOverview ? "Avg Total" : isSingle ? `${singleComp!.shortLabel} Avg` : "Overall Avg"}
                  </span>
                  <span
                    className="rounded-full px-1.5 py-0.5 font-mono text-[11px] font-bold"
                    style={{ backgroundColor: `${statColor}20`, color: statColor }}
                  >
                    {fmt(statsObj.pct)}%
                  </span>
                </div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span className="font-mono text-xl font-bold tabular-nums text-white sm:text-2xl">
                    {fmt(statsObj.avg)}
                  </span>
                  <span className="font-mono text-xs font-bold text-white/55 sm:text-sm">
                    {statsObj.isNormalized ? "%" : `/${statsObj.max}`}
                  </span>
                </div>
                <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.min(statsObj.pct, 100)}%`,
                      backgroundColor: statColor,
                    }}
                  />
                </div>
              </div>

              {/* Highest Subject Card */}
              <div className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-emerald-400/15 bg-emerald-400/[0.035] p-3">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                  Highest
                </span>
                <div className="mt-0.5 min-w-0">
                  <span className="block truncate font-mono text-[17px] font-bold text-white sm:text-lg">
                    {statsObj.best.subject}
                  </span>
                  <span className="block truncate text-[10px] font-medium text-white/55">
                    {statsObj.best.fullName}
                  </span>
                </div>
                <div className="mt-1 font-mono text-xs font-bold tabular-nums text-emerald-300">
                  {statsObj.isNormalized
                    ? `${fmt(statsObj.best.pct)}%`
                    : `${fmt(statsObj.best.score)}/${statsObj.max} · ${fmt(statsObj.best.pct)}%`}
                </div>
              </div>

              {/* Lowest Subject Card */}
              <div className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-rose-400/15 bg-rose-400/[0.035] p-3">
                <span className="text-[10px] font-bold uppercase tracking-wider text-rose-400">
                  Lowest
                </span>
                <div className="mt-0.5 min-w-0">
                  <span className="block truncate font-mono text-[17px] font-bold text-white sm:text-lg">
                    {statsObj.worst.subject}
                  </span>
                  <span className="block truncate text-[10px] font-medium text-white/55">
                    {statsObj.worst.fullName}
                  </span>
                </div>
                <div className="mt-1 font-mono text-xs font-bold tabular-nums text-rose-300">
                  {statsObj.isNormalized
                    ? `${fmt(statsObj.worst.pct)}%`
                    : `${fmt(statsObj.worst.score)}/${statsObj.max} · ${fmt(statsObj.worst.pct)}%`}
                </div>
              </div>
            </div>
          )}

          {/* ── Tier 2: Individual Test Averages (Multi-Component mode) ── */}
          {activeView !== "goal" && isMulti && (
            <div>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/55">
                Individual Test Averages
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fit,minmax(110px,1fr))]">
                {activeComps.map((c, i) => {
                  const ca = compAvgs[i];
                  return (
                    <div
                      key={c.key}
                      className="min-w-0 overflow-hidden rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2.5 text-center"
                      style={{ borderTopWidth: 2, borderTopColor: `${c.color}99` }}
                    >
                      <span
                        className="mb-0.5 block text-[10px] font-bold uppercase tracking-wider"
                        style={{ color: c.color }}
                      >
                        {c.shortLabel} Avg
                      </span>
                      <div className="flex items-baseline justify-center gap-0.5">
                        <span className="font-mono text-lg font-bold tabular-nums text-white sm:text-xl">
                          {fmt(ca?.avg)}
                        </span>
                        <span className="font-mono text-xs font-bold text-white/50">
                          {ca?.hasMixedMax ? " avg" : `/${c.max}`}
                        </span>
                      </div>
                      <span className="block font-mono text-[11px] font-bold text-white/60">
                        {ca?.pct != null ? `${fmt(ca.pct)}%` : "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="ledger-rule" />

          {/* ── GOAL & WHAT-IF VIEW ── */}
          {activeView === "goal" && (
            <AnalyticsGoalView
              subjects={scopedSubjects}
              marks={marks}
              targetPct={targetPct}
              onTargetPctChange={onTargetPctChange}
            />
          )}

          {/* ── TABLE VIEW ── */}
          {activeView === "table" && (
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-white/65 sm:text-xs">
                  {isOverview
                    ? "Grand Total per Subject"
                    : `Marks — ${activeComps.map((c) => c.shortLabel).join(" · ")}`}
                </p>
                {isSingle && singleStats?.notEntered != null && singleStats.notEntered > 0 && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[11px] font-bold text-white/70">
                    {singleStats.notEntered} not entered
                  </span>
                )}
                {isMulti && multiStats?.partialCount != null && multiStats.partialCount > 0 && (
                  <span className="rounded-full bg-amber-400/15 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-300">
                    {multiStats.partialCount} partial entry
                  </span>
                )}
              </div>

              <div className="overflow-hidden overflow-x-auto rounded-xl border border-white/[0.08] bg-white/[0.02]">
                <table className="w-full font-mono text-[13px] sm:text-sm">
                  <thead>
                    <tr className="border-b border-white/[0.08] bg-white/[0.03]">
                      <th className="px-3 py-2 text-left text-[11px] font-bold uppercase tracking-wider text-white/65">
                        Subject
                      </th>
                      {isOverview ? (
                        <>
                          <th className="px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-[#B794FF] whitespace-nowrap">
                            {isOverviewNormalized ? (
                              <>
                                Score<span className="font-semibold text-white/45 normal-case"> /%</span>
                              </>
                            ) : (
                              <>
                                Total<span className="font-semibold text-white/45 normal-case">/{overviewDenominator}</span>
                              </>
                            )}
                          </th>
                          <th className="hidden w-24 px-3 py-2 sm:table-cell" />
                          <th className="px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-white/65 whitespace-nowrap">
                            vs avg
                          </th>
                        </>
                      ) : (
                        <>
                          {activeComps.map((c) => (
                            <th
                              key={c.key}
                              className="px-2 py-2 text-right text-[11px] font-bold uppercase tracking-wider whitespace-nowrap"
                              style={{ color: c.color }}
                            >
                              {c.shortLabel}
                              <span className="font-semibold text-white/45 normal-case">
                                /{c.max}
                                {c.hasMixedMax ? "*" : ""}
                              </span>
                            </th>
                          ))}
                          {isSingle ? (
                            <>
                              <th className="hidden w-20 px-3 py-2 sm:table-cell" />
                              <th className="px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-white/65 whitespace-nowrap">
                                vs avg
                              </th>
                            </>
                          ) : (
                            <>
                              <th className="border-l border-white/[0.07] bg-white/[0.025] px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-[#B794FF] whitespace-nowrap">
                                Total
                                {!isCompNormalized && (
                                  <span className="font-semibold text-white/45 normal-case">
                                    /{selectedMax}
                                  </span>
                                )}
                              </th>
                              <th className="px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-white/65 whitespace-nowrap">
                                vs avg
                              </th>
                            </>
                          )}
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {isOverview
                      ? overviewData.map((d) => {
                          const pct = Math.min(d.percentage, 100);
                          const displayScore = isOverviewNormalized
                            ? d.percentage
                            : (d.grandTotal ?? d.percentage);
                          const delta =
                            overviewStats && d.hasMarks
                              ? displayScore - overviewStats.avg
                              : null;
                          const deltaStyle = formatDelta(
                            delta,
                            isOverviewNormalized ? "%" : ""
                          );
                          const isBest =
                            showExtremeBadges && d.subject === overviewStats!.best.subject;
                          const isWorst =
                            showExtremeBadges && d.subject === overviewStats!.worst.subject;

                          return (
                            <tr
                              key={d.code ?? d.subject}
                              onClick={() => {
                                if (d.code) {
                                  setRadarSubjectCode(d.code);
                                  setView("radar");
                                }
                              }}
                              title={d.code ? `Inspect ${d.full_name} radar` : d.full_name}
                              className="cursor-pointer border-b border-white/[0.05] transition-colors last:border-0 hover:bg-white/[0.04]"
                            >
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-2">
                                  <span
                                    className="h-2 w-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: d.color }}
                                  />
                                  <span className="font-bold text-white">{d.subject}</span>
                                  {isBest && (
                                    <span className="rounded-full bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-emerald-300">
                                      top
                                    </span>
                                  )}
                                  {isWorst && (
                                    <span className="rounded-full bg-rose-400/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-rose-300">
                                      low
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-right font-bold tabular-nums whitespace-nowrap">
                                <span style={{ color: "#B794FF" }}>{fmt(displayScore)}</span>
                                <span className="text-xs font-semibold text-white/45">
                                  {isOverviewNormalized
                                    ? "%"
                                    : `/${d.totalMax ?? overviewDenominator}`}
                                </span>
                                {isOverviewNormalized &&
                                  d.grandTotal != null &&
                                  d.totalMax != null && (
                                    <span className="ml-1.5 text-[11px] font-medium text-white/40">
                                      ({fmt(d.grandTotal)}/{d.totalMax})
                                    </span>
                                  )}
                              </td>
                              <td className="hidden px-3 py-2 sm:table-cell">
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${pct}%`,
                                      backgroundColor: "#9B6BFF",
                                      opacity: 0.88,
                                    }}
                                  />
                                </div>
                              </td>
                              <td
                                className="px-3 py-2 text-right font-bold tabular-nums"
                                style={{ color: deltaStyle.color }}
                              >
                                {deltaStyle.text}
                              </td>
                            </tr>
                          );
                        })
                      : multiData.map((d) => {
                          const activeStats = isSingle ? singleStats : multiStats;
                          const isBest =
                            showExtremeBadges && d.subject === activeStats!.best.subject;
                          const isWorst =
                            showExtremeBadges && d.subject === activeStats!.worst.subject;

                          const sScore = singleComp
                            ? getComponentAnalyticsValue(d, singleComp.key)
                            : null;
                          const sMax = singleComp
                            ? (d.__compMaxes?.[singleComp.key] ?? singleComp.max)
                            : 0;
                          const singlePct =
                            singleComp && sScore != null && sMax > 0
                              ? (sScore / sMax) * 100
                              : null;

                          const deltaVal = isSingle
                            ? singleStats && sScore != null
                              ? isCompNormalized
                                ? (singlePct ?? 0) - singleStats.avg
                                : sScore - singleStats.avg
                              : null
                            : multiStats && d.__total != null
                              ? isCompNormalized
                                ? (d.__pct ?? 0) - multiStats.avg
                                : d.__total - multiStats.avg
                              : null;
                          const deltaStyle = formatDelta(
                            deltaVal,
                            isCompNormalized ? "%" : ""
                          );
                          const isPartialRow =
                            d.__total != null && d.__enteredMax < d.__selectedMax;

                          return (
                            <tr
                              key={d.code}
                              className="border-b border-white/[0.05] transition-colors last:border-0 hover:bg-white/[0.04]"
                            >
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-2" title={d.full_name}>
                                  <span
                                    className="h-2 w-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: d.color }}
                                  />
                                  <span className="font-bold text-white">{d.subject}</span>
                                  {isBest && (
                                    <span className="rounded-full bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-emerald-300">
                                      top
                                    </span>
                                  )}
                                  {isWorst && (
                                    <span className="rounded-full bg-rose-400/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-rose-300">
                                      low
                                    </span>
                                  )}
                                </div>
                              </td>

                              {activeComps.map((c) => {
                                const subMax = d.__compMaxes?.[c.key];
                                const val = getComponentAnalyticsValue(d, c.key);
                                return (
                                  <td
                                    key={c.key}
                                    className="px-2 py-2 text-right font-bold tabular-nums whitespace-nowrap"
                                  >
                                    {subMax == null ? (
                                      <span className="text-[11px] font-medium text-white/20">
                                        n/a
                                      </span>
                                    ) : val != null ? (
                                      <span>
                                        <span style={{ color: c.color }}>{fmt(val)}</span>
                                        {c.hasMixedMax && (
                                          <span className="text-[10px] font-medium text-white/40">
                                            /{subMax}
                                          </span>
                                        )}
                                      </span>
                                    ) : (
                                      <span className="text-white/25">—</span>
                                    )}
                                  </td>
                                );
                              })}

                              {isSingle ? (
                                <>
                                  <td className="hidden px-3 py-2 sm:table-cell">
                                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                      {singlePct != null && (
                                        <div
                                          className="h-full rounded-full"
                                          style={{
                                            width: `${Math.min(singlePct, 100)}%`,
                                            backgroundColor: singleComp!.color,
                                            opacity: 0.8,
                                          }}
                                        />
                                      )}
                                    </div>
                                  </td>
                                  <td
                                    className="px-3 py-2 text-right font-bold tabular-nums"
                                    style={{ color: deltaStyle.color }}
                                  >
                                    {deltaStyle.text}
                                  </td>
                                </>
                              ) : (
                                <>
                                  <td className="border-l border-white/[0.07] bg-white/[0.025] px-3 py-2 text-right tabular-nums whitespace-nowrap">
                                    {d.__total != null ? (
                                      <div className="inline-flex items-baseline gap-1.5">
                                        <span>
                                          <span className="font-bold text-white">
                                            {fmt(d.__total)}
                                          </span>
                                          <span className="text-xs font-semibold text-white/45">
                                            /{d.__selectedMax || selectedMax}
                                          </span>
                                        </span>
                                        <span
                                          className={`text-[11px] font-bold ${
                                            isPartialRow ? "text-amber-300/90" : "text-[#B794FF]"
                                          }`}
                                          title={
                                            isPartialRow
                                              ? `${fmt(d.__total)} out of ${d.__enteredMax} entered`
                                              : undefined
                                          }
                                        >
                                          {isPartialRow
                                            ? `${fmt(d.__enteredPct)}%*`
                                            : `${fmt(d.__pct)}%`}
                                        </span>
                                      </div>
                                    ) : (
                                      <span className="font-bold text-white/25">—</span>
                                    )}
                                  </td>
                                  <td
                                    className="px-3 py-2 text-right font-bold tabular-nums whitespace-nowrap"
                                    style={{ color: deltaStyle.color }}
                                  >
                                    {deltaStyle.text}
                                  </td>
                                </>
                              )}
                            </tr>
                          );
                        })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-white/10 bg-white/[0.04]">
                      <td className="px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-white/80">
                        Class Avg
                      </td>
                      {isOverview ? (
                        <>
                          <td
                            className="px-3 py-2 text-right font-bold tabular-nums"
                            style={{ color: "#B794FF" }}
                          >
                            {fmt(overviewStats?.avg)}
                            <span className="text-xs font-semibold text-white/50">
                              {isOverviewNormalized ? "%" : `/${overviewDenominator}`}
                            </span>
                          </td>
                          <td className="hidden px-3 py-2 sm:table-cell">
                            {overviewStats && (
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${Math.min(overviewStats.pct, 100)}%`,
                                    backgroundColor: "#9B6BFF",
                                    opacity: 0.7,
                                  }}
                                />
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right text-xs font-bold text-white/75 tabular-nums">
                            {overviewStats ? `${fmt(overviewStats.pct)}%` : "—"}
                          </td>
                        </>
                      ) : (
                        <>
                          {activeComps.map((c, i) => (
                            <td
                              key={c.key}
                              className="px-2 py-2 text-right font-bold tabular-nums whitespace-nowrap"
                              style={{ color: c.color }}
                            >
                              {compAvgs[i]?.hasMixedMax && compAvgs[i]?.pct != null
                                ? `${fmt(compAvgs[i].pct)}%`
                                : fmt(compAvgs[i]?.avg)}
                            </td>
                          ))}
                          {isSingle ? (
                            <>
                              <td className="hidden px-3 py-2 sm:table-cell">
                                {singleStats && (
                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                    <div
                                      className="h-full rounded-full"
                                      style={{
                                        width: `${Math.min(singleStats.pct, 100)}%`,
                                        backgroundColor: singleComp!.color,
                                        opacity: 0.55,
                                      }}
                                    />
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right text-xs font-bold text-white/75 tabular-nums">
                                {singleStats ? `${fmt(singleStats.pct)}%` : "—"}
                              </td>
                            </>
                          ) : (
                            <>
                              <td className="border-l border-white/[0.07] bg-white/[0.03] px-3 py-2 text-right tabular-nums whitespace-nowrap">
                                {multiStats ? (
                                  <div className="inline-flex items-baseline gap-1.5">
                                    {!isCompNormalized && (
                                      <span>
                                        <span className="font-bold text-white">
                                          {fmt(multiStats.avg)}
                                        </span>
                                        <span className="text-xs font-semibold text-white/50">
                                          /{selectedMax}
                                        </span>
                                      </span>
                                    )}
                                    <span className="text-[11px] font-bold text-[#B794FF]">
                                      {fmt(multiStats.pct)}%
                                    </span>
                                  </div>
                                ) : (
                                  <span className="font-bold text-white/30">—</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right text-xs font-bold text-white/55">
                                avg
                              </td>
                            </>
                          )}
                        </>
                      )}
                    </tr>
                  </tfoot>
                </table>
              </div>
              {isOverview && overviewData.length > 0 && (
                <p className="mt-2 text-[10px] font-mono text-white/35">
                  Tip: click any subject row to inspect its component radar deep-dive.
                </p>
              )}
            </div>
          )}

          {/* ── BAR VIEW ── */}
          {activeView === "bar" && (
            <div>
              <p className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-white/65 sm:text-xs">
                {isOverview
                  ? isOverviewNormalized
                    ? "Normalized Component Breakdown per Subject (%)"
                    : "Component Breakdown per Subject"
                  : `${isSingle ? singleComp!.label : activeComps.map((c) => c.shortLabel).join(" + ")} per Subject${isCompNormalized ? " (%)" : ""}`}
              </p>
              {scopedSubjects.length === 0 || !hasAnyChartData ? (
                <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-white/10 text-center text-xs font-semibold text-white/55">
                  Enter marks on any subject card to visualize bar comparisons.
                </div>
              ) : (
                <>
                  <AnalyticsBarChart
                    isOverview={isOverview}
                    isSingle={isSingle}
                    isMulti={isMulti}
                    isOverviewNormalized={isOverviewNormalized}
                    isCompNormalized={isCompNormalized}
                    overviewDenominator={overviewDenominator}
                    selectedMax={selectedMax}
                    singleComp={singleComp}
                    activeComps={activeComps}
                    stackedData={stackedData}
                    stackComponents={stackComponents}
                    overviewStats={overviewStats}
                    singleStats={singleStats}
                    multiStats={multiStats}
                    overviewByShortName={overviewByShortName}
                    barMultiData={barMultiData}
                    multiData={multiData}
                  />

                  {/* Legend */}
                  <div className="mt-2.5 flex flex-wrap justify-center gap-3.5">
                    {(isOverview
                      ? stackComponents.map((sk) => ({
                          key: sk.key,
                          label: sk.label,
                          color: sk.color,
                        }))
                      : activeComps.map((c) => ({
                          key: c.key,
                          label: c.shortLabel,
                          color: c.color,
                        }))
                    ).map((item) => (
                      <div key={item.key} className="flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 rounded-sm"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="font-mono text-[11px] font-bold text-white/75">
                          {item.label}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── RADAR VIEW (Overview All Subjects & Subject Deep-Dive) ── */}
          {activeView === "radar" && isOverview && (
            <div>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-white/65 sm:text-xs">
                  {deepDiveData
                    ? `Subject Deep-Dive — ${deepDiveData.subject.short_name}`
                    : "Radar — Normalized % per Subject"}
                </p>
                {scopedSubjects.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setRadarSubjectCode("all");
                      }}
                      className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold transition-[background-color,border-color,color] ${
                        !deepDiveData
                          ? "border-transparent bg-[#3B48F6] text-white"
                          : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/25 hover:text-white"
                      }`}
                    >
                      All
                    </button>
                    {scopedSubjects.map((s) => {
                      const sColor = getSubjectColor(s.code, s.color_hex);
                      const active = deepDiveData?.subject.code === s.code;
                      return (
                        <button
                          key={s.code}
                          type="button"
                          onClick={() => {
                            setRadarSubjectCode(s.code);
                          }}
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold transition-[background-color,border-color,color] ${
                            active
                              ? "border-transparent"
                              : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/25 hover:text-white"
                          }`}
                          style={
                            active
                              ? {
                                  backgroundColor: sColor.accent,
                                  color: barTextColor(sColor.accent),
                                  boxShadow: "none",
                                }
                              : {}
                          }
                        >
                          {s.short_name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {deepDiveData ? (
                !deepDiveData.hasAny ? (
                  <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-white/10 text-center text-xs font-semibold text-white/55">
                    Enter marks on {deepDiveData.subject.short_name} to inspect its component radar.
                  </div>
                ) : (
                  <div>
                    <AnalyticsRadarChart
                      mode="deepDive"
                      shortName={deepDiveData.subject.short_name}
                      accentColor={deepDiveData.color.accent}
                      points={deepDiveData.points}
                    />
                    <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {deepDiveData.points.map((p) => (
                        <div
                          key={p.key}
                          className="rounded-lg border border-white/[0.07] bg-white/[0.03] px-2.5 py-2 font-mono text-xs"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate font-bold" style={{ color: p.color }}>
                              {p.component}
                            </span>
                            <span className="text-[11px] text-white/55">
                              {p.hasMark ? `${fmt(p.percentage)}%` : "—"}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] font-semibold text-white">
                            {p.scaled != null ? `${fmt(p.scaled)}/${p.weight}` : `—/${p.weight}`}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              ) : scopedSubjects.length === 0 || !hasAnyChartData ? (
                <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-white/10 text-center text-xs font-semibold text-white/55">
                  Enter marks on any subject card to visualize the radar chart.
                </div>
              ) : (
                <AnalyticsRadarChart mode="overview" overviewData={overviewData} />
              )}
            </div>
          )}
            </>
          )}
        </div>
  );

  if (embedded) return bodyContent;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
      <div
        ref={backdropRef}
        className="absolute inset-0 bg-black/70"
        onClick={() => requestClose()}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="analytics-modal-title"
        className={`glass-card--static relative flex max-h-[92dvh] w-full ${modalWidthClass} flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#2C2B30]/98 shadow-2xl`}
        style={{ "--accent": accentColor, "--glow": `${accentColor}55` } as any}
      >
        <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2
              id="analytics-modal-title"
              className="font-serif text-lg font-bold tracking-tight text-white"
            >
              Performance Analytics
            </h2>
            <p className="mt-0.5 truncate text-[11px] font-semibold text-white/55 sm:text-xs">
              {headerSub}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => {
              requestClose();
            }}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {bodyContent}
        </div>
      </div>
    </div>
  );
}
