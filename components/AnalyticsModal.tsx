"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Subject, Marks } from "@/types";
import {
  DynamicCompDef,
  MultiSubjectRow,
  SummaryStats,
  computeComponentAnalytics,
  computeOverviewAnalytics,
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
import { getSubjectColor } from "@/lib/subjectColors";
import RubberSegment from "@/components/reactbits/RubberSegment";
import { useUiSound } from "@/lib/sounds/useUiSound";
import {
  ResponsiveContainer,
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
  Tooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Cell,
  ReferenceLine,
  LabelList,
} from "recharts";

interface AnalyticsModalProps {
  subjects: Subject[];
  marks: Record<string, Partial<Marks>>;
  onClose: () => void;
}

type ViewKey = "table" | "bar" | "radar";

interface BarChartRow extends MultiSubjectRow {
  __orig: MultiSubjectRow;
  [key: string]: unknown;
}

function barTextColor(hex: string): string {
  const h = hex.replace("#", "");
  if (h.length !== 6) return "#ffffff";
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.42 ? "#161618" : "#ffffff";
}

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

const OverviewBarTooltip = ({
  active,
  payload,
  label,
  isNormalized,
  overviewByShortName,
}: {
  active?: boolean;
  payload?: any[];
  label?: string;
  isNormalized: boolean;
  overviewByShortName: Map<string, { grandTotal?: number; totalMax?: number; percentage: number }>;
}) => {
  if (!active || !payload?.length) return null;
  const nonZero = payload.filter((p) => Number(p?.value ?? 0) > 0);
  const summary = label ? overviewByShortName.get(label) : undefined;

  return (
    <div
      style={{
        background: "rgba(22,22,24,0.96)",
        border: "1px solid rgba(200,30,50,0.3)",
        borderRadius: 10,
        padding: "10px 12px",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 12,
        minWidth: 160,
        boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ color: "#ffffff", marginBottom: 6, fontWeight: 700, fontSize: 12 }}>
        {label}
      </p>
      {nonZero.length > 0 ? (
        nonZero.map((p: any) => (
          <div
            key={p.dataKey}
            style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}
          >
            <span style={{ color: p.fill, fontWeight: 700 }}>{p.name}</span>
            <span style={{ color: "#fff", fontWeight: 700 }}>
              {fmt(Number(p.value))}
              {isNormalized ? "%" : ""}
            </span>
          </div>
        ))
      ) : (
        <p style={{ color: "rgba(255,255,255,0.5)", marginBottom: 3 }}>No marks entered</p>
      )}
      {summary && (
        <div
          style={{
            borderTop: "1px solid rgba(255,255,255,0.1)",
            marginTop: 6,
            paddingTop: 6,
            display: "flex",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span style={{ color: "#E03E52", fontWeight: 700 }}>Total</span>
          <span style={{ color: "#fff", fontWeight: 700 }}>
            {summary.grandTotal != null && summary.totalMax != null
              ? `${fmt(summary.grandTotal)}/${summary.totalMax}`
              : `${fmt(summary.percentage)}%`}
            {isNormalized ? ` (${fmt(summary.percentage)}%)` : ""}
          </span>
        </div>
      )}
    </div>
  );
};

const MultiBarTooltip = ({
  active,
  payload,
  label,
  activeComps,
  selectedMax,
  isNormalized,
}: {
  active?: boolean;
  payload?: any[];
  label?: string;
  activeComps: DynamicCompDef[];
  selectedMax: number;
  isNormalized: boolean;
}) => {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload as BarChartRow | undefined;
  const orig = row?.__orig;
  if (!orig) return null;

  const total = orig.__total;
  const pct = orig.__pct;
  const rowSelectedMax = orig.__selectedMax || selectedMax;

  return (
    <div
      style={{
        background: "rgba(22,22,24,0.96)",
        border: "1px solid rgba(200,30,50,0.3)",
        borderRadius: 10,
        padding: "10px 12px",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 12,
        minWidth: 165,
        boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ color: "#ffffff", marginBottom: 6, fontWeight: 700, fontSize: 12 }}>
        {label}
      </p>
      {activeComps.map((c) => {
        const subMax = orig.__compMaxes?.[c.key];
        if (subMax == null) return null;
        const rawVal = getComponentAnalyticsValue(orig, c.key);
        return (
          <div
            key={c.key}
            style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}
          >
            <span style={{ color: c.color, fontWeight: 700 }}>{c.label}</span>
            <span style={{ color: "#fff", fontWeight: 700 }}>
              {rawVal != null ? `${fmt(rawVal)}/${subMax}` : "—"}
            </span>
          </div>
        );
      })}
      {total != null && (
        <div
          style={{
            borderTop: "1px solid rgba(255,255,255,0.1)",
            marginTop: 6,
            paddingTop: 6,
            display: "flex",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span style={{ color: "#E03E52", fontWeight: 700 }}>Total</span>
          <span style={{ color: "#fff", fontWeight: 700 }}>
            {fmt(total)}/{rowSelectedMax}
            {pct != null ? ` (${fmt(pct)}%)` : isNormalized ? "" : ""}
          </span>
        </div>
      )}
    </div>
  );
};

// Renders the stacked total just above the full bar (attached to the topmost Bar)
const TotalLabel = (props: any) => {
  const { x, y, width, value, suffix = "" } = props;
  if (value == null || value === 0) return null;
  return (
    <text
      x={x + width / 2}
      y={y - 5}
      textAnchor="middle"
      fill="#ffffff"
      fontSize={11}
      fontFamily="var(--font-mono), monospace"
      fontWeight={700}
    >
      {fmt(value)}
      {suffix}
    </text>
  );
};

export default function AnalyticsModal({ subjects, marks, onClose }: AnalyticsModalProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState<ViewKey>("table");
  const [radarSubjectCode, setRadarSubjectCode] = useState<string>("all");
  const { playTap, playTick } = useUiSound();

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const trimesterComps = useMemo(() => getTrimesterComponents(subjects), [subjects]);

  const validSelected = useMemo(
    () => selected.filter((key) => trimesterComps.some((c) => c.key === key)),
    [selected, trimesterComps]
  );

  const toggleComp = (key: string) => {
    playTick();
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
  const accentColor = isMulti ? "#C81E32" : (activeComps[0]?.color ?? "#C81E32");

  const {
    overviewData,
    stackedData,
    overviewStats,
    hasOverviewMarks,
    stackComponents,
    isNormalized: isOverviewNormalized,
    uniformTotalMax,
  } = useMemo(() => computeOverviewAnalytics(subjects, marks), [subjects, marks]);

  const {
    multiData,
    compAvgs,
    singleStats,
    multiStats,
    selectedMax,
    hasComponentMarks,
    isNormalized: isCompNormalized = false,
  } = useMemo(
    () => computeComponentAnalytics(subjects, marks, activeComps),
    [subjects, marks, activeComps]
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
    return subjects.find((s) => s.code === radarSubjectCode) ?? null;
  }, [subjects, radarSubjectCode]);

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
        color: comp.color ?? color.accent,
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

  const headerSub = isOverview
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
  const statColor = isOverview ? "#E03E52" : (singleComp?.color ?? "#E03E52");
  const showExtremeBadges =
    statsObj != null && statsObj.best.subject !== statsObj.worst.subject;

  const viewTabs: { key: ViewKey; label: string }[] = isOverview
    ? [
        { key: "table", label: "Table" },
        { key: "bar", label: "Bar" },
        { key: "radar", label: "Radar" },
      ]
    : [
        { key: "table", label: "Table" },
        { key: "bar", label: "Bar" },
      ];

  const activeView: ViewKey = !isOverview && view === "radar" ? "table" : view;
  const modalWidthClass = activeComps.length >= 4 ? "max-w-[740px]" : "max-w-2xl";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
      <div className="absolute inset-0 bg-black/65 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="analytics-modal-title"
        className={`glass-card--static relative flex max-h-[92dvh] w-full ${modalWidthClass} flex-col overflow-hidden rounded-2xl border border-[#C81E32]/25 bg-[#161618]/95 shadow-2xl`}
        style={{ "--accent": accentColor, "--glow": `${accentColor}55` } as any}
      >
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
              playTap();
              onClose();
            }}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="space-y-3.5 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">
          {/* ── Controls: Component pills + View switcher ── */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/55">
                Component
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    playTick();
                    setSelected([]);
                  }}
                  className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-bold leading-none transition-all ${
                    isOverview
                      ? "border-transparent text-white"
                      : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                  }`}
                  style={
                    isOverview
                      ? { backgroundColor: "#C81E32", boxShadow: "0 0 10px rgba(200,30,50,0.45)" }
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
                      className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-bold leading-none transition-all ${
                        active
                          ? "border-transparent"
                          : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                      }`}
                      style={
                        active
                          ? { backgroundColor: c.color, color: barTextColor(c.color), boxShadow: `0 0 10px ${c.color}55` }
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
                      playTick();
                      setSelected([]);
                    }}
                    className="inline-flex h-8 items-center justify-center rounded-full px-2 font-mono text-[11px] font-bold text-white/55 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    clear
                  </button>
                )}
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/55">
                View
              </p>
              <RubberSegment
                items={viewTabs.map((vt) => ({
                  value: vt.key,
                  label: vt.label,
                  icon:
                    vt.key === "table" ? (
                      <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                      </svg>
                    ) : vt.key === "bar" ? (
                      <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M7 20V10m5 10V4m5 16v-7" />
                      </svg>
                    ) : (
                      <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <circle cx="12" cy="12" r="8" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    ),
                }))}
                value={activeView}
                onChange={(val) => {
                  const next = val as ViewKey;
                  if (next !== activeView) {
                    playTick();
                    setView(next);
                  }
                }}
                trackColor="#1E1E22"
                thumbColor="#C81E32"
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
                aria-label="Analytics view mode"
              />
            </div>
          </div>

          {/* ── Tier 1: Overall / Primary Stat Cards (Overview, Single & Multi) ── */}
          {statsObj && (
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
          {isMulti && (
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
                          <th className="px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-[#FCA5A5] whitespace-nowrap">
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
                              <th className="border-l border-white/[0.07] bg-white/[0.025] px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-[#FCA5A5] whitespace-nowrap">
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
                                  playTick();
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
                                <span style={{ color: "#FCA5A5" }}>{fmt(displayScore)}</span>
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
                                      backgroundColor: "#C81E32",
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
                                            isPartialRow ? "text-amber-300/90" : "text-[#FCA5A5]"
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
                            style={{ color: "#FCA5A5" }}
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
                                    backgroundColor: "#C81E32",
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
                                    <span className="text-[11px] font-bold text-[#FCA5A5]">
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
              {subjects.length === 0 || !hasAnyChartData ? (
                <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-white/10 text-center text-xs font-semibold text-white/55">
                  Enter marks on any subject card to visualize bar comparisons.
                </div>
              ) : (
                <>
                  <div className="h-56 w-full sm:h-60">
                    <ResponsiveContainer width="100%" height="100%">
                      {isOverview ? (
                        <BarChart
                          data={stackedData}
                          margin={{ top: 18, right: 12, left: -14, bottom: 2 }}
                          barCategoryGap="24%"
                        >
                          <XAxis
                            dataKey="subject"
                            interval={0}
                            tick={{
                              fill: "rgba(255,255,255,0.8)",
                              fontSize: 11,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono), monospace",
                            }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            domain={[0, isOverviewNormalized ? 100 : overviewDenominator]}
                            tick={{
                              fill: "rgba(255,255,255,0.55)",
                              fontSize: 10,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono), monospace",
                            }}
                            axisLine={false}
                            tickLine={false}
                          />
                          {overviewStats && (
                            <ReferenceLine
                              y={overviewStats.avg}
                              stroke="#E03E52"
                              strokeDasharray="4 3"
                              strokeOpacity={0.85}
                              label={{
                                value: `AVG ${fmt(overviewStats.avg)}${isOverviewNormalized ? "%" : ""}`,
                                position: "insideTopRight",
                                fill: "#FCA5A5",
                                fontSize: 10,
                                fontWeight: 700,
                                fontFamily: "var(--font-mono), monospace",
                              }}
                            />
                          )}
                          <Tooltip
                            content={
                              <OverviewBarTooltip
                                isNormalized={isOverviewNormalized}
                                overviewByShortName={overviewByShortName}
                              />
                            }
                            cursor={{ fill: "rgba(255,255,255,0.05)" }}
                          />
                          {stackComponents.map((sk, idx) => (
                            <Bar
                              key={sk.key}
                              dataKey={sk.key}
                              name={sk.label}
                              stackId="a"
                              fill={sk.color}
                              fillOpacity={0.85}
                              radius={idx === stackComponents.length - 1 ? [4, 4, 0, 0] : undefined}
                              maxBarSize={38}
                            />
                          ))}
                        </BarChart>
                      ) : (
                        <BarChart
                          data={barMultiData}
                          margin={{ top: 20, right: 12, left: -14, bottom: 2 }}
                          barCategoryGap={isSingle ? "28%" : "24%"}
                        >
                          <XAxis
                            dataKey="subject"
                            interval={0}
                            tick={{
                              fill: "rgba(255,255,255,0.8)",
                              fontSize: 11,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono), monospace",
                            }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            domain={[
                              0,
                              isCompNormalized
                                ? 100
                                : isSingle
                                  ? singleComp!.max
                                  : selectedMax,
                            ]}
                            tick={{
                              fill: "rgba(255,255,255,0.55)",
                              fontSize: 10,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono), monospace",
                            }}
                            axisLine={false}
                            tickLine={false}
                          />
                          {isSingle && singleStats && (
                            <ReferenceLine
                              y={singleStats.avg}
                              stroke={singleComp!.color}
                              strokeDasharray="4 3"
                              strokeOpacity={0.8}
                              label={{
                                value: `AVG ${fmt(singleStats.avg)}${isCompNormalized ? "%" : ""}`,
                                position: "insideTopRight",
                                fill: singleComp!.color,
                                fontSize: 10,
                                fontWeight: 700,
                                fontFamily: "var(--font-mono), monospace",
                              }}
                            />
                          )}
                          {isMulti && multiStats && (
                            <ReferenceLine
                              y={multiStats.avg}
                              stroke="#E03E52"
                              strokeDasharray="4 3"
                              strokeOpacity={0.85}
                              label={{
                                value: `AVG ${fmt(multiStats.avg)}${isCompNormalized ? "%" : ""}`,
                                position: "insideTopRight",
                                fill: "#FCA5A5",
                                fontSize: 10,
                                fontWeight: 700,
                                fontFamily: "var(--font-mono), monospace",
                              }}
                            />
                          )}
                          <Tooltip
                            content={
                              <MultiBarTooltip
                                activeComps={activeComps}
                                selectedMax={selectedMax}
                                isNormalized={isCompNormalized}
                              />
                            }
                            cursor={{ fill: "rgba(255,255,255,0.05)" }}
                          />
                          {isSingle ? (
                            <Bar
                              dataKey={`__bar_${singleComp!.key}`}
                              name={singleComp!.label}
                              radius={[4, 4, 0, 0]}
                              maxBarSize={40}
                            >
                              {barMultiData.map((d) => (
                                <Cell
                                  key={d.code}
                                  fill={singleComp!.color}
                                  fillOpacity={
                                    getComponentAnalyticsValue(d.__orig, singleComp!.key) == null
                                      ? 0.15
                                      : 0.85
                                  }
                                />
                              ))}
                              <LabelList
                                dataKey={`__bar_${singleComp!.key}`}
                                position="inside"
                                style={{
                                  fill: barTextColor(singleComp!.color),
                                  fontSize: 11,
                                  fontFamily: "var(--font-mono), monospace",
                                  fontWeight: 700,
                                }}
                                formatter={(v: any) =>
                                  v != null ? `${fmt(Number(v))}${isCompNormalized ? "%" : ""}` : ""
                                }
                              />
                            </Bar>
                          ) : (
                            activeComps.map((c, idx) => {
                              const isTop = idx === activeComps.length - 1;
                              return (
                                <Bar
                                  key={c.key}
                                  dataKey={`__bar_${c.key}`}
                                  name={c.label}
                                  fill={c.color}
                                  fillOpacity={0.88}
                                  stackId="multi"
                                  radius={isTop ? [4, 4, 0, 0] : undefined}
                                  maxBarSize={38}
                                >
                                  <LabelList
                                    dataKey={`__bar_${c.key}`}
                                    position="inside"
                                    style={{
                                      fill: barTextColor(c.color),
                                      fontSize: 10,
                                      fontFamily: "var(--font-mono), monospace",
                                      fontWeight: 700,
                                    }}
                                    formatter={(v: any) =>
                                      v != null && Number(v) >= (isCompNormalized ? 4 : 2)
                                        ? `${fmt(Number(v))}${isCompNormalized ? "%" : ""}`
                                        : ""
                                    }
                                  />
                                  {isTop && (
                                    <LabelList
                                      dataKey={`__bar_${c.key}`}
                                      content={(props: any) => (
                                        <TotalLabel
                                          {...props}
                                          value={
                                            isCompNormalized
                                              ? multiData[props.index]?.__pct
                                              : multiData[props.index]?.__total
                                          }
                                          suffix={isCompNormalized ? "%" : ""}
                                        />
                                      )}
                                    />
                                  )}
                                </Bar>
                              );
                            })
                          )}
                        </BarChart>
                      )}
                    </ResponsiveContainer>
                  </div>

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
                {subjects.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        playTick();
                        setRadarSubjectCode("all");
                      }}
                      className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold transition-all ${
                        !deepDiveData
                          ? "border-transparent bg-[#C81E32] text-white"
                          : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/25 hover:text-white"
                      }`}
                    >
                      All
                    </button>
                    {subjects.map((s) => {
                      const sColor = getSubjectColor(s.code, s.color_hex);
                      const active = deepDiveData?.subject.code === s.code;
                      return (
                        <button
                          key={s.code}
                          type="button"
                          onClick={() => {
                            playTick();
                            setRadarSubjectCode(s.code);
                          }}
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold transition-all ${
                            active
                              ? "border-transparent"
                              : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/25 hover:text-white"
                          }`}
                          style={
                            active
                              ? {
                                  backgroundColor: sColor.accent,
                                  color: barTextColor(sColor.accent),
                                  boxShadow: `0 0 8px ${sColor.glow}`,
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
                    <div className="h-56 w-full sm:h-60">
                      <ResponsiveContainer width="100%" height="100%">
                        <RadarChart cx="50%" cy="50%" outerRadius="72%" data={deepDiveData.points}>
                          <PolarGrid stroke="rgba(255,255,255,0.1)" />
                          <PolarAngleAxis
                            dataKey="component"
                            tick={{
                              fill: "rgba(255,255,255,0.8)",
                              fontSize: 11,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono), monospace",
                            }}
                          />
                          <PolarRadiusAxis angle={90} domain={[0, 100]} tick={false} axisLine={false} />
                          <Radar
                            name={deepDiveData.subject.short_name}
                            dataKey="percentage"
                            stroke={deepDiveData.color.accent}
                            strokeWidth={2.5}
                            fill={deepDiveData.color.accent}
                            fillOpacity={0.22}
                          />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "rgba(22,22,24,0.96)",
                              border: "1px solid rgba(200,30,50,0.3)",
                              borderRadius: 10,
                              fontFamily: "var(--font-mono), monospace",
                              fontSize: 12,
                              fontWeight: 700,
                            }}
                            itemStyle={{ color: deepDiveData.color.accent }}
                            labelStyle={{ color: "#ffffff", marginBottom: 4, fontWeight: 700 }}
                            formatter={(v: any, _name: any, entry: any) => {
                              const p = entry?.payload;
                              if (p?.scaled != null) {
                                return [`${fmt(p.scaled)}/${p.weight} (${fmt(Number(v))}%)`, p.label];
                              }
                              return [`${fmt(Number(v))}%`, p?.label ?? "Component"];
                            }}
                          />
                        </RadarChart>
                      </ResponsiveContainer>
                    </div>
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
              ) : subjects.length === 0 || !hasAnyChartData ? (
                <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-white/10 text-center text-xs font-semibold text-white/55">
                  Enter marks on any subject card to visualize the radar chart.
                </div>
              ) : (
                <div className="h-56 w-full sm:h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <RadarChart cx="50%" cy="50%" outerRadius="72%" data={overviewData}>
                      <PolarGrid stroke="rgba(255,255,255,0.1)" />
                      <PolarAngleAxis
                        dataKey="subject"
                        tick={{
                          fill: "rgba(255,255,255,0.8)",
                          fontSize: 11,
                          fontWeight: 700,
                          fontFamily: "var(--font-mono), monospace",
                        }}
                      />
                      <PolarRadiusAxis angle={90} domain={[0, 100]} tick={false} axisLine={false} />
                      <Radar
                        name="Total"
                        dataKey="percentage"
                        stroke="#C81E32"
                        strokeWidth={2.5}
                        fill="#C81E32"
                        fillOpacity={0.28}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "rgba(22,22,24,0.96)",
                          border: "1px solid rgba(200,30,50,0.3)",
                          borderRadius: 10,
                          fontFamily: "var(--font-mono), monospace",
                          fontSize: 12,
                          fontWeight: 700,
                        }}
                        itemStyle={{ color: "#E03E52" }}
                        labelStyle={{ color: "#ffffff", marginBottom: 4, fontWeight: 700 }}
                        formatter={(v: any, _name: any, entry: any) => {
                          const p = entry?.payload;
                          if (p?.grandTotal != null && p?.totalMax != null) {
                            return [`${fmt(p.grandTotal)}/${p.totalMax} (${fmt(Number(v))}%)`, "Score"];
                          }
                          return [`${fmt(Number(v))}%`, "Score"];
                        }}
                      />
                    </RadarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
