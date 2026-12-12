"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Subject, Marks } from "@/types";
import {
  COMPS,
  CompKey,
  MultiSubjectRow,
  STACK_KEYS,
  SummaryStats,
  computeComponentAnalytics,
  computeOverviewAnalytics,
  fmt,
} from "@/lib/analytics";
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

function formatDelta(delta: number | null): { text: string; color: string } {
  if (delta == null) return { text: "—", color: "rgba(255,255,255,0.3)" };
  const rounded = Number(delta.toFixed(1));
  if (rounded === 0) return { text: "avg", color: "rgba(255,255,255,0.65)" };
  if (rounded > 0) return { text: `+${fmt(rounded)}`, color: "#34D399" };
  return { text: fmt(rounded), color: "#F87171" };
}

const MultiBarTooltip = ({
  active,
  payload,
  label,
  selectedMax,
}: {
  active?: boolean;
  payload?: any[];
  label?: string;
  selectedMax: number;
}) => {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  const total: number | null = row?.__total ?? null;
  const pct: number | null = row?.__pct ?? null;

  return (
    <div
      style={{
        background: "rgba(11,17,32,0.96)",
        border: "1px solid rgba(255,255,255,0.12)",
        borderRadius: 10,
        padding: "10px 12px",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 12,
        minWidth: 150,
        boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ color: "#ffffff", marginBottom: 6, fontWeight: 700, fontSize: 12 }}>
        {label}
      </p>
      {payload.map((p: any) => {
        const rawVal = row?.__orig ? row.__orig[p.dataKey as CompKey] : p.value;
        return (
          <div
            key={p.dataKey}
            style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}
          >
            <span style={{ color: p.fill, fontWeight: 700 }}>{p.name}</span>
            <span style={{ color: "#fff", fontWeight: 700 }}>
              {rawVal != null ? fmt(rawVal) : "—"}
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
          <span style={{ color: "#93C5FD", fontWeight: 700 }}>Total</span>
          <span style={{ color: "#fff", fontWeight: 700 }}>
            {fmt(total)}/{selectedMax}
            {pct != null ? ` (${fmt(pct)}%)` : ""}
          </span>
        </div>
      )}
    </div>
  );
};

// Renders the stacked total just above the full bar (attached to the topmost Bar)
const TotalLabel = (props: any) => {
  const { x, y, width, value } = props;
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
    </text>
  );
};

export default function AnalyticsModal({ subjects, marks, onClose }: AnalyticsModalProps) {
  const [selected, setSelected] = useState<CompKey[]>([]);
  const [view, setView] = useState<ViewKey>("table");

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

  const toggleComp = (key: CompKey) =>
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  const activeComps = useMemo(() => COMPS.filter((c) => selected.includes(c.key)), [selected]);
  const isOverview = selected.length === 0;
  const isSingle = activeComps.length === 1;
  const isMulti = activeComps.length >= 2;
  const singleComp = isSingle ? activeComps[0] : null;
  const accentColor = isMulti ? "#93C5FD" : (activeComps[0]?.color ?? "#93C5FD");

  const { overviewData, stackedData, overviewStats, hasOverviewMarks } = useMemo(
    () => computeOverviewAnalytics(subjects, marks),
    [subjects, marks]
  );

  const { multiData, compAvgs, singleStats, multiStats, selectedMax, hasComponentMarks } = useMemo(
    () => computeComponentAnalytics(subjects, marks, activeComps),
    [subjects, marks, activeComps]
  );

  // Coerce null components to 0 in multi-component bar stacking so top TotalLabel
  // anchors accurately on partial subjects while tooltips keep __orig nulls.
  const barMultiData = useMemo(() => {
    if (!isMulti) return multiData;
    return multiData.map((row) => {
      const stacked: MultiSubjectRow & { __orig?: MultiSubjectRow } = { ...row, __orig: row };
      for (const c of activeComps) {
        if (stacked[c.key] == null) {
          stacked[c.key] = 0;
        }
      }
      return stacked;
    });
  }, [multiData, activeComps, isMulti]);

  const headerSub = isOverview
    ? "Grand total across all components · out of 100 marks"
    : isSingle
      ? `${activeComps[0].label} · out of ${activeComps[0].max} marks`
      : `${activeComps.map((c) => c.shortLabel).join(" + ")} · out of ${selectedMax} marks`;

  const hasAnyChartData = isOverview ? hasOverviewMarks : hasComponentMarks;
  const statsObj: SummaryStats | null = isOverview
    ? overviewStats
    : isSingle
      ? singleStats
      : multiStats;
  const statColor = isOverview ? "#93C5FD" : (singleComp?.color ?? "#93C5FD");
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
  const modalWidthClass = activeComps.length >= 4 ? "max-w-[720px]" : "max-w-2xl";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
      <div className="absolute inset-0 bg-black/65 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="analytics-modal-title"
        className={`glass-card--static relative flex max-h-[92dvh] w-full ${modalWidthClass} flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0b1120]/95 shadow-2xl`}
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
            onClick={onClose}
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
                  onClick={() => setSelected([])}
                  className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-bold leading-none transition-all ${
                    isOverview
                      ? "border-transparent text-slate-950"
                      : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                  }`}
                  style={
                    isOverview
                      ? { backgroundColor: "#93C5FD", boxShadow: "0 0 10px #93C5FD55" }
                      : {}
                  }
                >
                  ALL
                </button>
                <span className="inline-flex h-4 select-none items-center text-[11px] text-white/20">
                  |
                </span>
                {COMPS.map((c) => {
                  const active = selected.includes(c.key);
                  return (
                    <button
                      type="button"
                      key={c.key}
                      onClick={() => toggleComp(c.key)}
                      className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-bold leading-none transition-all ${
                        active
                          ? "border-transparent text-slate-950"
                          : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                      }`}
                      style={
                        active
                          ? { backgroundColor: c.color, boxShadow: `0 0 10px ${c.color}55` }
                          : {}
                      }
                    >
                      {c.shortLabel}
                    </button>
                  );
                })}
                {selected.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelected([])}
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
              <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
                {viewTabs.map((vt) => (
                  <button
                    type="button"
                    key={vt.key}
                    onClick={() => setView(vt.key)}
                    className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-3 font-mono text-xs font-bold transition-all ${
                      activeView === vt.key
                        ? "bg-white/15 text-white"
                        : "text-white/55 hover:bg-white/[0.05] hover:text-white"
                    }`}
                  >
                    {vt.key === "table" && (
                      <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                      </svg>
                    )}
                    {vt.key === "bar" && (
                      <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M7 20V10m5 10V4m5 16v-7" />
                      </svg>
                    )}
                    {vt.key === "radar" && (
                      <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <circle cx="12" cy="12" r="8" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    )}
                    {vt.label}
                  </button>
                ))}
              </div>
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
                    /{statsObj.max}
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
                  {fmt(statsObj.best.score)}/{statsObj.max} · {fmt(statsObj.best.pct)}%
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
                  {fmt(statsObj.worst.score)}/{statsObj.max} · {fmt(statsObj.worst.pct)}%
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
                          /{c.max}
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
                          <th className="px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-sky-300 whitespace-nowrap">
                            Total<span className="font-semibold text-white/45 normal-case">/100</span>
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
                              <span className="font-semibold text-white/45 normal-case">/{c.max}</span>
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
                              <th className="border-l border-white/[0.07] bg-white/[0.025] px-3 py-2 text-right text-[11px] font-bold uppercase tracking-wider text-sky-300 whitespace-nowrap">
                                Total
                                <span className="font-semibold text-white/45 normal-case">
                                  /{selectedMax}
                                </span>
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
                          const delta =
                            overviewStats && d.hasMarks
                              ? d.percentage - overviewStats.avg
                              : null;
                          const deltaStyle = formatDelta(delta);
                          const isBest =
                            showExtremeBadges && d.subject === overviewStats!.best.subject;
                          const isWorst =
                            showExtremeBadges && d.subject === overviewStats!.worst.subject;

                          return (
                            <tr
                              key={d.subject}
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
                              <td className="px-3 py-2 text-right font-bold tabular-nums">
                                <span style={{ color: "#93C5FD" }}>{fmt(d.percentage)}</span>
                                <span className="text-xs font-semibold text-white/45">/100</span>
                              </td>
                              <td className="hidden px-3 py-2 sm:table-cell">
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${pct}%`,
                                      backgroundColor: "#93C5FD",
                                      opacity: 0.75,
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

                          const sScore = singleComp ? d[singleComp.key] ?? null : null;
                          const singlePct =
                            singleComp && sScore != null ? (sScore / singleComp.max) * 100 : null;
                          const deltaVal = isSingle
                            ? singleStats && sScore != null
                              ? sScore - singleStats.avg
                              : null
                            : multiStats && d.__total != null
                              ? d.__total - multiStats.avg
                              : null;
                          const deltaStyle = formatDelta(deltaVal);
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
                                const val = d[c.key];
                                return (
                                  <td
                                    key={c.key}
                                    className="px-2 py-2 text-right font-bold tabular-nums"
                                  >
                                    {val != null ? (
                                      <span style={{ color: c.color }}>{fmt(val)}</span>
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
                                            /{selectedMax}
                                          </span>
                                        </span>
                                        <span
                                          className={`text-[11px] font-bold ${
                                            isPartialRow ? "text-amber-300/90" : "text-sky-300/85"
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
                            style={{ color: "#93C5FD" }}
                          >
                            {fmt(overviewStats?.avg)}
                            <span className="text-xs font-semibold text-white/50">/100</span>
                          </td>
                          <td className="hidden px-3 py-2 sm:table-cell">
                            {overviewStats && (
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${Math.min(overviewStats.avg, 100)}%`,
                                    backgroundColor: "#93C5FD",
                                    opacity: 0.5,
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
                              className="px-2 py-2 text-right font-bold tabular-nums"
                              style={{ color: c.color }}
                            >
                              {fmt(compAvgs[i]?.avg)}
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
                                    <span>
                                      <span className="font-bold text-white">
                                        {fmt(multiStats.avg)}
                                      </span>
                                      <span className="text-xs font-semibold text-white/50">
                                        /{selectedMax}
                                      </span>
                                    </span>
                                    <span className="text-[11px] font-bold text-sky-300">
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
            </div>
          )}

          {/* ── BAR VIEW ── */}
          {activeView === "bar" && (
            <div>
              <p className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-white/65 sm:text-xs">
                {isOverview
                  ? "Component Breakdown per Subject"
                  : `${isSingle ? singleComp!.label : activeComps.map((c) => c.shortLabel).join(" + ")} per Subject`}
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
                            domain={[0, 100]}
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
                              stroke="#93C5FD"
                              strokeDasharray="4 3"
                              strokeOpacity={0.75}
                              label={{
                                value: `AVG ${fmt(overviewStats.avg)}`,
                                position: "insideTopRight",
                                fill: "#93C5FD",
                                fontSize: 10,
                                fontWeight: 700,
                                fontFamily: "var(--font-mono), monospace",
                              }}
                            />
                          )}
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "rgba(11,17,32,0.96)",
                              border: "1px solid rgba(255,255,255,0.12)",
                              borderRadius: 10,
                              fontFamily: "var(--font-mono), monospace",
                              fontSize: 12,
                              fontWeight: 700,
                            }}
                            labelStyle={{ color: "#ffffff", marginBottom: 4, fontWeight: 700 }}
                            cursor={{ fill: "rgba(255,255,255,0.05)" }}
                          />
                          {STACK_KEYS.map((sk) => (
                            <Bar
                              key={sk.key}
                              dataKey={sk.key}
                              name={sk.label}
                              stackId="a"
                              fill={sk.color}
                              fillOpacity={0.85}
                              radius={sk.key === "end" ? [4, 4, 0, 0] : undefined}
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
                            domain={[0, isSingle ? singleComp!.max : selectedMax]}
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
                                value: `AVG ${fmt(singleStats.avg)}`,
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
                              stroke="#93C5FD"
                              strokeDasharray="4 3"
                              strokeOpacity={0.8}
                              label={{
                                value: `AVG ${fmt(multiStats.avg)}`,
                                position: "insideTopRight",
                                fill: "#93C5FD",
                                fontSize: 10,
                                fontWeight: 700,
                                fontFamily: "var(--font-mono), monospace",
                              }}
                            />
                          )}
                          <Tooltip
                            content={<MultiBarTooltip selectedMax={selectedMax} />}
                            cursor={{ fill: "rgba(255,255,255,0.05)" }}
                          />
                          {isSingle ? (
                            <Bar
                              dataKey={singleComp!.key}
                              name={singleComp!.label}
                              radius={[4, 4, 0, 0]}
                              maxBarSize={40}
                            >
                              {multiData.map((d) => (
                                <Cell
                                  key={d.code}
                                  fill={singleComp!.color}
                                  fillOpacity={d[singleComp!.key] == null ? 0.15 : 0.85}
                                />
                              ))}
                              <LabelList
                                dataKey={singleComp!.key}
                                position="inside"
                                style={{
                                  fill: "#0a0e1a",
                                  fontSize: 11,
                                  fontFamily: "var(--font-mono), monospace",
                                  fontWeight: 700,
                                }}
                                formatter={(v: any) => (v != null ? fmt(v) : "")}
                              />
                            </Bar>
                          ) : (
                            activeComps.map((c, idx) => {
                              const isTop = idx === activeComps.length - 1;
                              return (
                                <Bar
                                  key={c.key}
                                  dataKey={c.key}
                                  name={c.label}
                                  fill={c.color}
                                  fillOpacity={0.88}
                                  stackId="multi"
                                  radius={isTop ? [4, 4, 0, 0] : undefined}
                                  maxBarSize={38}
                                >
                                  <LabelList
                                    dataKey={c.key}
                                    position="inside"
                                    style={{
                                      fill: "#0a0e1a",
                                      fontSize: 10,
                                      fontFamily: "var(--font-mono), monospace",
                                      fontWeight: 700,
                                    }}
                                    formatter={(v: any) =>
                                      v != null && Number(v) >= 2 ? fmt(v) : ""
                                    }
                                  />
                                  {isTop && (
                                    <LabelList
                                      dataKey={c.key}
                                      content={(props: any) => (
                                        <TotalLabel
                                          {...props}
                                          value={multiData[props.index]?.__total}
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
                      ? STACK_KEYS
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

          {/* ── RADAR VIEW (overview only) ── */}
          {activeView === "radar" && isOverview && (
            <div>
              <p className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-white/65 sm:text-xs">
                Radar — Grand Total per Subject
              </p>
              {subjects.length === 0 || !hasAnyChartData ? (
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
                        stroke="#93C5FD"
                        strokeWidth={2.5}
                        fill="#93C5FD"
                        fillOpacity={0.2}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "rgba(11,17,32,0.96)",
                          border: "1px solid rgba(255,255,255,0.12)",
                          borderRadius: 10,
                          fontFamily: "var(--font-mono), monospace",
                          fontSize: 12,
                          fontWeight: 700,
                        }}
                        itemStyle={{ color: "#93C5FD" }}
                        labelStyle={{ color: "#ffffff", marginBottom: 4, fontWeight: 700 }}
                        formatter={(v: any) => [`${v}/100`, "Grand Total"]}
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
