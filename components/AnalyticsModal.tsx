"use client";

import { useEffect, useMemo, useState } from "react";
import { Subject, Marks } from "@/types";
import {
  COMPS,
  CompKey,
  STACK_KEYS,
  SummaryStats,
  computeComponentAnalytics,
  computeOverviewAnalytics,
  fmt,
} from "@/lib/analytics";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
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
  if (delta == null) return { text: "—", color: "rgba(255,255,255,0.65)" };
  const rounded = Number(delta.toFixed(1));
  if (rounded === 0) return { text: "avg", color: "rgba(255,255,255,0.8)" };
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
        border: "1px solid rgba(255,255,255,0.16)",
        borderRadius: 12,
        padding: "12px 16px",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 12,
        lineHeight: "16px",
        minWidth: 160,
        boxShadow: "0 12px 24px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ color: "#ffffff", marginBottom: 8, fontWeight: 700, fontSize: 14, lineHeight: "20px" }}>
        {label}
      </p>
      {payload.map((p: any) => (
        <div
          key={p.dataKey}
          style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 4 }}
        >
          <span style={{ color: p.fill, fontWeight: 700 }}>{p.name}</span>
          <span style={{ color: "#fff", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
            {p.value != null ? fmt(p.value) : "—"}
          </span>
        </div>
      ))}
      {total != null && (
        <div
          style={{
            borderTop: "1px solid rgba(255,255,255,0.14)",
            marginTop: 8,
            paddingTop: 8,
            display: "flex",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span style={{ color: "#93C5FD", fontWeight: 700 }}>Total</span>
          <span style={{ color: "#fff", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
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
      y={y - 6}
      textAnchor="middle"
      fill="#ffffff"
      fontSize={12}
      fontFamily="var(--font-mono), monospace"
      fontWeight={700}
    >
      {fmt(value)}
    </text>
  );
};

export default function AnalyticsModal({ subjects, marks, onClose }: AnalyticsModalProps) {
  useBodyScrollLock(true);

  const [selected, setSelected] = useState<CompKey[]>([]);
  const [view, setView] = useState<ViewKey>("table");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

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
  const modalWidthClass = activeComps.length >= 4 ? "max-w-3xl" : "max-w-2xl";

  const emptyStateBlock = (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/20 p-6 text-center">
      <p className="font-sans text-base leading-6 font-semibold text-white">
        {subjects.length === 0 ? "No subjects available" : "No marks entered for selection"}
      </p>
      <p className="mt-1 max-w-[65ch] text-sm leading-5 text-white/75">
        {subjects.length === 0
          ? "Add subjects to this trimester to view analytics."
          : "Enter marks on any subject card or switch components above to inspect results."}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {!isOverview && (
          <button
            type="button"
            onClick={() => setSelected([])}
            className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] hover:opacity-90"
          >
            Show All Components
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-white/20 bg-white/[0.04] px-6 py-2 text-sm leading-5 font-semibold text-white/90 hover:bg-white/10"
        >
          Close
        </button>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
      <div
        className="modal-backdrop-enter absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="analytics-modal-title"
        className={`glass-card--static modal-panel-enter relative flex max-h-[92dvh] w-full ${modalWidthClass} flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0b1120]/95 shadow-2xl`}
        style={{ "--accent": accentColor, "--glow": `${accentColor}55` } as any}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-white/10 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h2
              id="analytics-modal-title"
              className="font-sans text-2xl leading-8 font-bold tracking-[-0.02em] text-white"
            >
              Performance Analytics
            </h2>
            <p className="mt-1 truncate text-sm leading-5 font-medium text-white/75">
              {headerSub}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="btn-press inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="dark-scroll space-y-5 overflow-y-auto overscroll-contain p-4 sm:p-6">
          {/* ── Controls: Component pills + View switcher ── */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="mb-2 text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/75">
                Component
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelected([])}
                  className={`btn-press inline-flex min-h-[44px] select-none items-center justify-center rounded-full border px-4 py-2 font-mono text-xs leading-4 font-bold transition-all ${
                    isOverview
                      ? "border-transparent text-[#0A0E1A]"
                      : "border-white/20 bg-white/[0.04] text-white/85 hover:border-white/30 hover:text-white"
                  }`}
                  style={
                    isOverview
                      ? { backgroundColor: "#93C5FD", boxShadow: "0 0 12px #93C5FD55" }
                      : {}
                  }
                >
                  ALL
                </button>
                <span className="inline-flex h-6 select-none items-center text-sm text-white/30" aria-hidden="true">
                  |
                </span>
                {COMPS.map((c) => {
                  const active = selected.includes(c.key);
                  return (
                    <button
                      type="button"
                      key={c.key}
                      onClick={() => toggleComp(c.key)}
                      className={`btn-press inline-flex min-h-[44px] select-none items-center justify-center rounded-full border px-4 py-2 font-mono text-xs leading-4 font-bold transition-all ${
                        active
                          ? "border-transparent text-[#0A0E1A]"
                          : "border-white/20 bg-white/[0.04] text-white/85 hover:border-white/30 hover:text-white"
                      }`}
                      style={
                        active
                          ? { backgroundColor: c.color, boxShadow: `0 0 12px ${c.color}55` }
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
                    className="btn-press inline-flex min-h-[44px] select-none items-center justify-center rounded-full px-4 py-2 font-mono text-xs leading-4 font-bold text-white/75 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/75">
                View
              </p>
              <div className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/[0.03] p-1">
                {viewTabs.map((vt) => (
                  <button
                    type="button"
                    key={vt.key}
                    onClick={() => setView(vt.key)}
                    className={`btn-press inline-flex min-h-[44px] select-none items-center justify-center gap-2 rounded-lg px-4 py-2 font-mono text-xs leading-4 font-bold transition-all ${
                      activeView === vt.key
                        ? "bg-white/15 text-white"
                        : "text-white/75 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {vt.key === "table" && (
                      <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                      </svg>
                    )}
                    {vt.key === "bar" && (
                      <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M7 20V10m5 10V4m5 16v-7" />
                      </svg>
                    )}
                    {vt.key === "radar" && (
                      <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                        <circle cx="12" cy="12" r="8" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    )}
                    <span>{vt.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* ── Tier 1: Overall / Primary Stat Cards ── */}
          {statsObj && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {/* Overall Avg Card */}
              <div className="col-span-2 flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-white/10 bg-white/[0.04] p-4 sm:col-span-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-xs leading-4 font-bold uppercase tracking-[0.06em]"
                    style={{ color: statColor }}
                  >
                    {isOverview ? "Avg Total" : isSingle ? `${singleComp!.shortLabel} Avg` : "Overall Avg"}
                  </span>
                  <span
                    className="rounded-full px-2 py-0 font-mono text-xs leading-4 font-bold tabular-nums"
                    style={{ backgroundColor: `${statColor}22`, color: statColor }}
                  >
                    {fmt(statsObj.pct)}%
                  </span>
                </div>
                <div className="mt-2 flex items-baseline gap-1">
                  <span className="font-mono text-2xl leading-8 font-bold tabular-nums text-white">
                    {fmt(statsObj.avg)}
                  </span>
                  <span className="font-mono text-sm leading-5 font-semibold text-white/70">
                    /{statsObj.max}
                  </span>
                </div>
                <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/10">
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
              <div className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-emerald-400/20 bg-emerald-400/[0.04] p-4">
                <span className="text-xs leading-4 font-bold uppercase tracking-[0.06em] text-emerald-300">
                  Highest
                </span>
                <div className="mt-1 min-w-0">
                  <span className="block truncate font-mono text-xl leading-7 font-bold text-white">
                    {statsObj.best.subject}
                  </span>
                  <span className="block truncate text-xs leading-4 font-medium text-white/70">
                    {statsObj.best.fullName}
                  </span>
                </div>
                <div className="mt-2 font-mono text-xs leading-4 font-bold tabular-nums text-emerald-300">
                  {fmt(statsObj.best.score)}/{statsObj.max} · {fmt(statsObj.best.pct)}%
                </div>
              </div>

              {/* Lowest Subject Card */}
              <div className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-rose-400/20 bg-rose-400/[0.04] p-4">
                <span className="text-xs leading-4 font-bold uppercase tracking-[0.06em] text-rose-300">
                  Lowest
                </span>
                <div className="mt-1 min-w-0">
                  <span className="block truncate font-mono text-xl leading-7 font-bold text-white">
                    {statsObj.worst.subject}
                  </span>
                  <span className="block truncate text-xs leading-4 font-medium text-white/70">
                    {statsObj.worst.fullName}
                  </span>
                </div>
                <div className="mt-2 font-mono text-xs leading-4 font-bold tabular-nums text-rose-300">
                  {fmt(statsObj.worst.score)}/{statsObj.max} · {fmt(statsObj.worst.pct)}%
                </div>
              </div>
            </div>
          )}

          {/* ── Tier 2: Individual Test Averages (Multi-Component mode) ── */}
          {isMulti && (
            <div>
              <p className="mb-2 text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/75">
                Individual Test Averages
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(120px,1fr))]">
                {activeComps.map((c, i) => {
                  const ca = compAvgs[i];
                  return (
                    <div
                      key={c.key}
                      className="min-w-0 overflow-hidden rounded-xl border border-white/10 bg-white/[0.03] p-3 text-center"
                      style={{ borderTopWidth: 2, borderTopColor: `${c.color}99` }}
                    >
                      <span
                        className="mb-1 block text-xs leading-4 font-bold uppercase tracking-[0.05em]"
                        style={{ color: c.color }}
                      >
                        {c.shortLabel} Avg
                      </span>
                      <div className="flex items-baseline justify-center gap-1">
                        <span className="font-mono text-xl leading-7 font-bold tabular-nums text-white">
                          {fmt(ca?.avg)}
                        </span>
                        <span className="font-mono text-xs leading-4 font-semibold text-white/70">
                          /{c.max}
                        </span>
                      </div>
                      <span className="mt-1 block font-mono text-xs leading-4 font-semibold text-white/75 tabular-nums">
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
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/80">
                  {isOverview
                    ? "Grand Total per Subject"
                    : `Marks — ${activeComps.map((c) => c.shortLabel).join(" · ")}`}
                </p>
                {isSingle && singleStats?.notEntered != null && singleStats.notEntered > 0 && (
                  <span className="rounded-full bg-white/10 px-3 py-1 font-mono text-xs leading-4 font-semibold text-white/80">
                    {singleStats.notEntered} not entered
                  </span>
                )}
                {isMulti && multiStats?.partialCount != null && multiStats.partialCount > 0 && (
                  <span className="rounded-full bg-amber-400/15 px-3 py-1 font-mono text-xs leading-4 font-semibold text-amber-200">
                    {multiStats.partialCount} partial entry
                  </span>
                )}
              </div>

              {subjects.length === 0 || !hasAnyChartData ? (
                emptyStateBlock
              ) : (
                <div className="dark-scroll overflow-hidden overflow-x-auto overscroll-x-contain rounded-xl border border-white/10 bg-white/[0.02]">
                  <table className="w-full font-mono text-sm leading-5 tabular-nums">
                    <thead>
                      <tr className="border-b border-white/10 bg-white/[0.04]">
                        <th className="px-3 py-3 text-left text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/80">
                          Subject
                        </th>
                        {isOverview ? (
                          <>
                            <th className="px-3 py-3 text-right text-xs leading-4 font-bold uppercase tracking-[0.06em] text-sky-300 whitespace-nowrap">
                              Total<span className="font-semibold text-white/65 normal-case">/100</span>
                            </th>
                            <th className="hidden w-24 px-3 py-3 sm:table-cell" />
                            <th className="px-3 py-3 text-right text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/80 whitespace-nowrap">
                              vs avg
                            </th>
                          </>
                        ) : (
                          <>
                            {activeComps.map((c) => (
                              <th
                                key={c.key}
                                className="px-2 py-3 text-right text-xs leading-4 font-bold uppercase tracking-[0.05em] whitespace-nowrap"
                                style={{ color: c.color }}
                              >
                                {c.shortLabel}
                                <span className="font-semibold text-white/65 normal-case">/{c.max}</span>
                              </th>
                            ))}
                            {isSingle ? (
                              <>
                                <th className="hidden w-24 px-3 py-3 sm:table-cell" />
                                <th className="px-3 py-3 text-right text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/80 whitespace-nowrap">
                                  vs avg
                                </th>
                              </>
                            ) : (
                              <>
                                <th className="border-l border-white/10 bg-white/[0.03] px-3 py-3 text-right text-xs leading-4 font-bold uppercase tracking-[0.06em] text-sky-300 whitespace-nowrap">
                                  Total
                                  <span className="font-semibold text-white/65 normal-case">
                                    /{selectedMax}
                                  </span>
                                </th>
                                <th className="px-3 py-3 text-right text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/80 whitespace-nowrap">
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
                                className="border-b border-white/[0.06] transition-colors last:border-0 hover:bg-white/[0.04]"
                              >
                                <td className="px-3 py-2">
                                  <div className="flex items-center gap-2" title={d.full_name}>
                                    <span
                                      className="h-2 w-2 shrink-0 rounded-full"
                                      style={{ backgroundColor: d.color }}
                                    />
                                    <span className="font-bold text-white">{d.subject}</span>
                                    {isBest && (
                                      <span className="rounded-full bg-emerald-400/15 px-2 py-0 text-xs leading-4 font-bold uppercase text-emerald-300">
                                        top
                                      </span>
                                    )}
                                    {isWorst && (
                                      <span className="rounded-full bg-rose-400/15 px-2 py-0 text-xs leading-4 font-bold uppercase text-rose-300">
                                        low
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-3 py-2 text-right font-bold tabular-nums">
                                  <span style={{ color: "#93C5FD" }}>{fmt(d.percentage)}</span>
                                  <span className="text-xs font-semibold text-white/65">/100</span>
                                </td>
                                <td className="hidden px-3 py-2 sm:table-cell">
                                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                                    <div
                                      className="h-full rounded-full"
                                      style={{
                                        width: `${pct}%`,
                                        backgroundColor: "#93C5FD",
                                        opacity: 0.8,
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
                                className="border-b border-white/[0.06] transition-colors last:border-0 hover:bg-white/[0.04]"
                              >
                                <td className="px-3 py-2">
                                  <div className="flex items-center gap-2" title={d.full_name}>
                                    <span
                                      className="h-2 w-2 shrink-0 rounded-full"
                                      style={{ backgroundColor: d.color }}
                                    />
                                    <span className="font-bold text-white">{d.subject}</span>
                                    {isBest && (
                                      <span className="rounded-full bg-emerald-400/15 px-2 py-0 text-xs leading-4 font-bold uppercase text-emerald-300">
                                        top
                                      </span>
                                    )}
                                    {isWorst && (
                                      <span className="rounded-full bg-rose-400/15 px-2 py-0 text-xs leading-4 font-bold uppercase text-rose-300">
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
                                        <span className="text-white/65">—</span>
                                      )}
                                    </td>
                                  );
                                })}

                                {isSingle ? (
                                  <>
                                    <td className="hidden px-3 py-2 sm:table-cell">
                                      <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                                        {singlePct != null && (
                                          <div
                                            className="h-full rounded-full"
                                            style={{
                                              width: `${Math.min(singlePct, 100)}%`,
                                              backgroundColor: singleComp!.color,
                                              opacity: 0.85,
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
                                    <td className="border-l border-white/10 bg-white/[0.03] px-3 py-2 text-right tabular-nums whitespace-nowrap">
                                      {d.__total != null ? (
                                        <div className="inline-flex items-baseline gap-2">
                                          <span>
                                            <span className="font-bold text-white">
                                              {fmt(d.__total)}
                                            </span>
                                            <span className="text-xs font-semibold text-white/65">
                                              /{selectedMax}
                                            </span>
                                          </span>
                                          <span
                                            className={`text-xs leading-4 font-bold ${
                                              isPartialRow ? "text-amber-300" : "text-sky-300"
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
                                        <span className="font-bold text-white/65">—</span>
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
                      <tr className="border-t border-white/15 bg-white/[0.04]">
                        <td className="px-3 py-3 text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/90">
                          Class Avg
                        </td>
                        {isOverview ? (
                          <>
                            <td
                              className="px-3 py-3 text-right font-bold tabular-nums"
                              style={{ color: "#93C5FD" }}
                            >
                              {fmt(overviewStats?.avg)}
                              <span className="text-xs font-semibold text-white/65">/100</span>
                            </td>
                            <td className="hidden px-3 py-3 sm:table-cell">
                              {overviewStats && (
                                <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${Math.min(overviewStats.avg, 100)}%`,
                                      backgroundColor: "#93C5FD",
                                      opacity: 0.6,
                                    }}
                                  />
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right text-xs leading-4 font-bold text-white/85 tabular-nums">
                              {overviewStats ? `${fmt(overviewStats.pct)}%` : "—"}
                            </td>
                          </>
                        ) : (
                          <>
                            {activeComps.map((c, i) => (
                              <td
                                key={c.key}
                                className="px-2 py-3 text-right font-bold tabular-nums"
                                style={{ color: c.color }}
                              >
                                {fmt(compAvgs[i]?.avg)}
                              </td>
                            ))}
                            {isSingle ? (
                              <>
                                <td className="hidden px-3 py-3 sm:table-cell">
                                  {singleStats && (
                                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                                      <div
                                        className="h-full rounded-full"
                                        style={{
                                          width: `${Math.min(singleStats.pct, 100)}%`,
                                          backgroundColor: singleComp!.color,
                                          opacity: 0.6,
                                        }}
                                      />
                                    </div>
                                  )}
                                </td>
                                <td className="px-3 py-3 text-right text-xs leading-4 font-bold text-white/85 tabular-nums">
                                  {singleStats ? `${fmt(singleStats.pct)}%` : "—"}
                                </td>
                              </>
                            ) : (
                              <>
                                <td className="border-l border-white/10 bg-white/[0.03] px-3 py-3 text-right tabular-nums whitespace-nowrap">
                                  {multiStats ? (
                                    <div className="inline-flex items-baseline gap-2">
                                      <span>
                                        <span className="font-bold text-white">
                                          {fmt(multiStats.avg)}
                                        </span>
                                        <span className="text-xs font-semibold text-white/65">
                                          /{selectedMax}
                                        </span>
                                      </span>
                                      <span className="text-xs leading-4 font-bold text-sky-300">
                                        {fmt(multiStats.pct)}%
                                      </span>
                                    </div>
                                  ) : (
                                    <span className="font-bold text-white/65">—</span>
                                  )}
                                </td>
                                <td className="px-3 py-3 text-right text-xs leading-4 font-bold text-white/75">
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
              )}
            </div>
          )}

          {/* ── BAR VIEW ── */}
          {activeView === "bar" && (
            <div>
              <p className="mb-3 text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/80">
                {isOverview
                  ? "Component Breakdown per Subject"
                  : `${isSingle ? singleComp!.label : activeComps.map((c) => c.shortLabel).join(" + ")} per Subject`}
              </p>
              {subjects.length === 0 || !hasAnyChartData ? (
                emptyStateBlock
              ) : (
                <>
                  <div className="h-56 w-full sm:h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      {isOverview ? (
                        <BarChart
                          data={stackedData}
                          margin={{ top: 20, right: 12, left: -12, bottom: 4 }}
                          barCategoryGap="24%"
                        >
                          <XAxis
                            dataKey="subject"
                            interval={0}
                            tick={{
                              fill: "rgba(255,255,255,0.85)",
                              fontSize: 12,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono), monospace",
                            }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            domain={[0, 100]}
                            tick={{
                              fill: "rgba(255,255,255,0.7)",
                              fontSize: 12,
                              fontWeight: 600,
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
                              strokeOpacity={0.8}
                              label={{
                                value: `AVG ${fmt(overviewStats.avg)}`,
                                position: "insideTopRight",
                                fill: "#93C5FD",
                                fontSize: 12,
                                fontWeight: 700,
                                fontFamily: "var(--font-mono), monospace",
                              }}
                            />
                          )}
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "rgba(11,17,32,0.96)",
                              border: "1px solid rgba(255,255,255,0.16)",
                              borderRadius: 12,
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
                              fillOpacity={0.88}
                              radius={sk.key === "end" ? [4, 4, 0, 0] : undefined}
                              maxBarSize={40}
                            />
                          ))}
                        </BarChart>
                      ) : (
                        <BarChart
                          data={multiData}
                          margin={{ top: 20, right: 12, left: -12, bottom: 4 }}
                          barCategoryGap={isSingle ? "28%" : "24%"}
                        >
                          <XAxis
                            dataKey="subject"
                            interval={0}
                            tick={{
                              fill: "rgba(255,255,255,0.85)",
                              fontSize: 12,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono), monospace",
                            }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            domain={[0, isSingle ? singleComp!.max : selectedMax]}
                            tick={{
                              fill: "rgba(255,255,255,0.7)",
                              fontSize: 12,
                              fontWeight: 600,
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
                              strokeOpacity={0.85}
                              label={{
                                value: `AVG ${fmt(singleStats.avg)}`,
                                position: "insideTopRight",
                                fill: singleComp!.color,
                                fontSize: 12,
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
                              strokeOpacity={0.85}
                              label={{
                                value: `AVG ${fmt(multiStats.avg)}`,
                                position: "insideTopRight",
                                fill: "#93C5FD",
                                fontSize: 12,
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
                                  fillOpacity={d[singleComp!.key] == null ? 0.15 : 0.88}
                                />
                              ))}
                              <LabelList
                                dataKey={singleComp!.key}
                                position="inside"
                                style={{
                                  fill: "#0a0e1a",
                                  fontSize: 12,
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
                                  fillOpacity={0.9}
                                  stackId="multi"
                                  radius={isTop ? [4, 4, 0, 0] : undefined}
                                  maxBarSize={40}
                                >
                                  <LabelList
                                    dataKey={c.key}
                                    position="inside"
                                    style={{
                                      fill: "#0a0e1a",
                                      fontSize: 12,
                                      fontFamily: "var(--font-mono), monospace",
                                      fontWeight: 700,
                                    }}
                                    formatter={(v: any) =>
                                      v != null && Number(v) >= 4 ? fmt(v) : ""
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
                  <div className="mt-3 flex flex-wrap justify-center gap-4">
                    {(isOverview
                      ? STACK_KEYS
                      : activeComps.map((c) => ({
                          key: c.key,
                          label: c.shortLabel,
                          color: c.color,
                        }))
                    ).map((item) => (
                      <div key={item.key} className="flex items-center gap-2">
                        <span
                          className="h-3 w-3 rounded"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="font-mono text-xs leading-4 font-bold text-white/85">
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
              <p className="mb-3 text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/80">
                Radar — Grand Total per Subject
              </p>
              {subjects.length === 0 || !hasAnyChartData ? (
                emptyStateBlock
              ) : (
                <div className="h-56 w-full sm:h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <RadarChart cx="50%" cy="50%" outerRadius="72%" data={overviewData}>
                      <PolarGrid stroke="rgba(255,255,255,0.12)" />
                      <PolarAngleAxis
                        dataKey="subject"
                        tick={{
                          fill: "rgba(255,255,255,0.85)",
                          fontSize: 12,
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
                          border: "1px solid rgba(255,255,255,0.16)",
                          borderRadius: 12,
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
