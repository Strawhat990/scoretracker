"use client";

import { useMemo, useState } from "react";
import { Marks, Subject, SubjectComponent } from "@/types";
import { barTextColor, fmt } from "@/lib/analytics";
import {
  MCQ_FIELDS,
  computeGrade,
  computeTargetScore,
  computeTrimesterGoalSummary,
  getComponentRawValue,
  getComponentScaledValue,
  getDefaultSplitUp,
  getSubItemKeys,
  mergeWhatIfMarks,
} from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import MarkInput from "@/components/MarkInput";
import RubberSegment from "@/components/reactbits/RubberSegment";
import StatusMark from "@/components/reactbits/StatusMark";

const TARGET_PRESETS = [60, 70, 75, 80, 90] as const;
const QUICK_PCTS = [50, 75, 90] as const;

interface AnalyticsGoalViewProps {
  subjects: Subject[];
  marks: Record<string, Partial<Marks>>;
  targetPct?: number;
  onTargetPctChange?: (pct: number) => void;
}

function readRawField(m: Partial<Marks>, key: string): number | null {
  if (
    key === "cia1" ||
    key === "cia2" ||
    key === "class_participation" ||
    key === "cia3" ||
    key === "end_sem" ||
    (MCQ_FIELDS as readonly string[]).includes(key)
  ) {
    const val = (m as Record<string, unknown>)[key];
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  }
  const customVal = m.custom_marks?.[key];
  return typeof customVal === "number" && Number.isFinite(customVal) ? customVal : null;
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function roundHalf(val: number, max: number): number {
  const clamped = Math.max(0, Math.min(val, max));
  return Math.round(clamped * 2) / 2;
}

function targetStatusColor(status: "achieved" | "achievable" | "impossible" | "no_remaining"): string {
  if (status === "achieved") return "#2DD4A3";
  if (status === "impossible") return "#FB7185";
  if (status === "no_remaining") return "rgba(255,255,255,0.5)";
  return "#9B6BFF";
}

function statusMarkValue(status: "achieved" | "achievable" | "impossible" | "no_remaining") {
  if (status === "achieved") return "done" as const;
  if (status === "impossible") return "failed" as const;
  if (status === "no_remaining") return "cancelled" as const;
  return "pending" as const;
}

export default function AnalyticsGoalView({
  subjects,
  marks,
  targetPct: controlledTargetPct,
  onTargetPctChange,
}: AnalyticsGoalViewProps) {
  const [localTargetPct, setLocalTargetPct] = useState<number>(controlledTargetPct ?? 75);
  const [customInput, setCustomInput] = useState<string>("");
  const [selectedCode, setSelectedCode] = useState<string>("all");
  // Non-destructive sandbox overrides keyed by subjectCode -> fieldKey -> numeric | null
  const [draftsBySubject, setDraftsBySubject] = useState<
    Record<string, Record<string, number | null>>
  >({});
  const [expandedSubs, setExpandedSubs] = useState<Record<string, boolean>>({});

  const activePreset = controlledTargetPct ?? localTargetPct;
  const effectiveTargetPct = useMemo(() => {
    if (customInput.trim() !== "") {
      const parsed = Number(customInput);
      if (Number.isFinite(parsed)) {
        return Math.max(0, Math.min(parsed, 100));
      }
    }
    return Math.max(0, Math.min(activePreset, 100));
  }, [customInput, activePreset]);

  const handlePresetChange = (val: string) => {
    const pct = Number(val);
    if (!Number.isFinite(pct)) return;
    setCustomInput("");
    setLocalTargetPct(pct);
    onTargetPctChange?.(pct);
  };

  const handleCustomChange = (raw: string) => {
    const cleaned = raw.trim();
    if (cleaned === "") {
      setCustomInput("");
      return;
    }
    if (cleaned.length > 6 || !/^(?:\d+(?:\.\d*)?|\.\d*)$/.test(cleaned)) return;
    const num = Number(cleaned);
    if (cleaned !== "." && (!Number.isFinite(num) || num > 100)) return;
    setCustomInput(cleaned);
    if (
      cleaned !== "." &&
      (TARGET_PRESETS as readonly number[]).includes(num)
    ) {
      setLocalTargetPct(num);
      onTargetPctChange?.(num);
    }
  };

  const summary = useMemo(
    () => computeTrimesterGoalSummary(subjects, marks, effectiveTargetPct),
    [subjects, marks, effectiveTargetPct]
  );

  const selectedSubject = useMemo(() => {
    if (selectedCode === "all") return null;
    return subjects.find((s) => s.code === selectedCode) ?? null;
  }, [subjects, selectedCode]);

  const selectedSplitUp = useMemo(() => {
    if (!selectedSubject) return [];
    return Array.isArray(selectedSubject.split_up) && selectedSubject.split_up.length > 0
      ? selectedSubject.split_up
      : getDefaultSplitUp(selectedSubject.code);
  }, [selectedSubject]);

  const subjectDrafts = useMemo(() => {
    if (!selectedSubject) return {};
    return draftsBySubject[selectedSubject.code] ?? {};
  }, [selectedSubject, draftsBySubject]);

  const savedMarks = useMemo(() => {
    if (!selectedSubject) return {};
    return marks[selectedSubject.code] ?? {};
  }, [selectedSubject, marks]);

  const mergedMarks = useMemo(() => {
    if (!selectedSubject) return {};
    return mergeWhatIfMarks(savedMarks, subjectDrafts, selectedSplitUp);
  }, [selectedSubject, savedMarks, subjectDrafts, selectedSplitUp]);

  const savedGrade = useMemo(
    () => (selectedSubject ? computeGrade(savedMarks, selectedSplitUp) : null),
    [selectedSubject, savedMarks, selectedSplitUp]
  );

  const simGrade = useMemo(
    () => (selectedSubject ? computeGrade(mergedMarks, selectedSplitUp) : null),
    [selectedSubject, mergedMarks, selectedSplitUp]
  );

  const simTarget = useMemo(
    () => (simGrade ? computeTargetScore(simGrade, effectiveTargetPct) : null),
    [simGrade, effectiveTargetPct]
  );

  const draftCount = Object.keys(subjectDrafts).length;

  const setOverride = (comp: SubjectComponent, val: number | null) => {
    if (!selectedSubject) return;
    setDraftsBySubject((prev) => {
      const current = { ...(prev[selectedSubject.code] ?? {}) };
      if (comp.subItems?.count) {
        for (const sk of getSubItemKeys(comp)) {
          delete current[sk];
        }
      }
      current[comp.key] = val;
      return { ...prev, [selectedSubject.code]: current };
    });
  };

  const setSubOverride = (comp: SubjectComponent, subKey: string, val: number | null) => {
    if (!selectedSubject) return;
    setDraftsBySubject((prev) => {
      const current = { ...(prev[selectedSubject.code] ?? {}) };
      delete current[comp.key];
      current[subKey] = val;
      return { ...prev, [selectedSubject.code]: current };
    });
  };

  const resetSubjectDrafts = () => {
    if (!selectedSubject) return;
    setDraftsBySubject((prev) => {
      const next = { ...prev };
      delete next[selectedSubject.code];
      return next;
    });
  };

  const fillRemainingEvenly = () => {
    if (!selectedSubject || !simGrade || !simTarget) return;
    if (simTarget.status !== "achievable" || simTarget.neededPctOfRemaining == null) return;
    const neededFraction = Math.max(0, Math.min(simTarget.neededPctOfRemaining / 100, 1));
    setDraftsBySubject((prev) => {
      const current = { ...(prev[selectedSubject.code] ?? {}) };
      for (const comp of selectedSplitUp) {
        const currentVal = getComponentRawValue(mergedMarks, comp);
        if (currentVal != null) continue;
        if (comp.subItems?.count) {
          for (const sk of getSubItemKeys(comp)) {
            delete current[sk];
          }
        }
        current[comp.key] = roundHalf(comp.maxRaw * neededFraction, comp.maxRaw);
      }
      return { ...prev, [selectedSubject.code]: current };
    });
  };

  if (subjects.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-white/10 text-center text-xs font-semibold text-white/55">
        Add subjects to plan target scores and test combinations.
      </div>
    );
  }

  const presetMatches = (TARGET_PRESETS as readonly number[]).includes(effectiveTargetPct);
  const selectedColor = selectedSubject
    ? getSubjectColor(selectedSubject.code, selectedSubject.color_hex)
    : null;
  const deltaPoints =
    simGrade && savedGrade ? Number((simGrade.grandTotal - savedGrade.grandTotal).toFixed(1)) : 0;
  const hasEmptyRemaining = selectedSplitUp.some(
    (comp) => getComponentRawValue(mergedMarks, comp) == null
  );

  return (
    <div className="space-y-3.5">
      {/* ── Target % Controls (Presets + Custom %) ── */}
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2.5">
            <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-white/60">
              Target
            </span>
            <RubberSegment
              items={TARGET_PRESETS.map((pct) => ({
                value: String(pct),
                label: `${pct}%`,
              }))}
              value={String(presetMatches ? effectiveTargetPct : activePreset)}
              onChange={handlePresetChange}
              trackColor="#26252B"
              thumbColor="#9B6BFF"
              textColor="#d4d4dc"
              activeTextColor="#111114"
              size="sm"
              radius={999}
              inset={3}
              equalSlots
              draggable
              className="w-full max-w-full border border-white/[0.08] sm:w-auto"
              aria-label="Target percentage preset"
            />
          </div>

          <label className="flex items-center justify-between gap-2 sm:justify-end">
            <span className="text-[10px] font-bold uppercase tracking-wider text-white/50">
              Custom
            </span>
            <div className="relative w-24">
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-label="Custom target percentage"
                placeholder={String(effectiveTargetPct)}
                value={customInput}
                onChange={(e) => handleCustomChange(e.target.value)}
                className="glass-input h-8 w-full rounded-[10px] pr-6 text-right font-mono text-xs font-semibold tabular-nums"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-[11px] text-white/45"
              >
                %
              </span>
            </div>
          </label>
        </div>

        {/* ── Subject Selector Pills ── */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/[0.07] pt-2.5">
          <button
            type="button"
            onClick={() => setSelectedCode("all")}
            className={`inline-flex h-7 items-center rounded-full border px-2.5 font-mono text-[11px] font-bold transition-[background-color,border-color,color] ${
              !selectedSubject
                ? "border-transparent bg-[#3B48F6] text-white"
                : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/25 hover:text-white"
            }`}
          >
            All ({subjects.length})
          </button>
          {subjects.map((s) => {
            const c = getSubjectColor(s.code, s.color_hex);
            const active = selectedSubject?.code === s.code;
            const hasDraft = Object.keys(draftsBySubject[s.code] ?? {}).length > 0;
            return (
              <button
                key={s.code}
                type="button"
                onClick={() => setSelectedCode(s.code)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 font-mono text-[11px] font-bold transition-[background-color,border-color,color] ${
                  active
                    ? "border-transparent"
                    : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/25 hover:text-white"
                }`}
                style={
                  active
                    ? { backgroundColor: c.accent, color: barTextColor(c.accent) }
                    : undefined
                }
              >
                <span>{s.short_name}</span>
                {hasDraft && (
                  <span
                    aria-label="has sandbox changes"
                    className={`h-1.5 w-1.5 rounded-full ${active ? "bg-black/60" : "bg-[#9B6BFF]"}`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── MODE A: All Subjects Target Matrix ── */}
      {!selectedSubject ? (
        <div className="space-y-3">
          {/* Summary strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-white/50">
                Overall Need
              </p>
              <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-white">
                {summary.overallTarget.status === "achieved"
                  ? "Reached"
                  : summary.overallTarget.status === "no_remaining"
                    ? `${summary.totalMax > 0 ? ((summary.totalEarned / summary.totalMax) * 100).toFixed(1) : "0.0"}%`
                    : `${summary.overallTarget.neededPoints.toFixed(1)}/${formatNum(summary.overallTarget.remainingMax)}`}
              </p>
            </div>
            <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.07] px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-300/75">
                Reached
              </p>
              <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#2DD4A3]">
                {summary.achievedCount}
              </p>
            </div>
            <div className="rounded-xl border border-[#9B6BFF]/25 bg-[#9B6BFF]/[0.08] px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#C4A8FF]/80">
                Achievable
              </p>
              <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#C4A8FF]">
                {summary.achievableCount}
              </p>
            </div>
            <div className="rounded-xl border border-rose-400/20 bg-rose-500/[0.07] px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-rose-300/75">
                Out of Reach
              </p>
              <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#FB7185]">
                {summary.impossibleCount}
              </p>
            </div>
          </div>

          <p className="text-[11px] font-medium text-white/50">
            Tap any subject to test What-If component combinations for{" "}
            <span className="font-mono font-semibold text-white/80">
              {formatNum(effectiveTargetPct)}%
            </span>
            .
          </p>

          {/* Subject rows */}
          <div className="space-y-2">
            {summary.rows.map(({ subject, grade, target }) => {
              const sColor = getSubjectColor(subject.code, subject.color_hex);
              const barColor = targetStatusColor(target.status);
              const draftKeys = Object.keys(draftsBySubject[subject.code] ?? {}).length;

              return (
                <button
                  key={subject.code}
                  type="button"
                  onClick={() => setSelectedCode(subject.code)}
                  className="btn-press-subtle block w-full rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 text-left transition-colors hover:border-white/20 hover:bg-white/[0.05]"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: sColor.accent }}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] font-bold text-white/95">
                            {subject.code}
                          </span>
                          <span className="truncate font-mono text-[11px] text-white/60">
                            {subject.short_name}
                          </span>
                          {draftKeys > 0 && (
                            <span className="rounded-full bg-[#9B6BFF]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-[#C4A8FF]">
                              {draftKeys} sim
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-[10px] tabular-nums text-white/50">
                          Now {grade.grandTotal.toFixed(1)}/{formatNum(grade.evaluatedMax)}
                          {" · "}
                          {formatNum(target.remainingMax)} left
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 sm:justify-end">
                      <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                        <StatusMark
                          status={statusMarkValue(target.status)}
                          strike={false}
                          size={14}
                          color="#9B6BFF"
                          doneColor="#2DD4A3"
                          errorColor="#FB7185"
                          className="shrink-0"
                        />
                        {target.status === "achieved" ? (
                          <span className="font-semibold text-[#2DD4A3]">
                            Target reached
                          </span>
                        ) : target.status === "impossible" ? (
                          <span className="font-semibold text-[#FB7185]">
                            Max {target.maxPossiblePct.toFixed(1)}%
                          </span>
                        ) : target.status === "no_remaining" ? (
                          <span className="font-medium text-white/55">
                            Final {grade.percentage.toFixed(1)}%
                          </span>
                        ) : (
                          <span className="text-white/85">
                            Need{" "}
                            <span className="font-bold text-white">
                              {target.neededPoints.toFixed(1)}
                            </span>
                            <span className="text-white/45">
                              /{formatNum(target.remainingMax)}
                            </span>
                            {target.neededPctOfRemaining != null && (
                              <span className="ml-1.5 rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-semibold text-white/75">
                                {target.neededPctOfRemaining.toFixed(0)}%
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                      <span
                        aria-hidden="true"
                        className="font-mono text-xs text-white/35"
                      >
                        →
                      </span>
                    </div>
                  </div>

                  {/* Earned vs target tick bar */}
                  <div
                    className="relative mt-2 h-1.5 w-full rounded-full bg-white/[0.08]"
                    aria-hidden="true"
                  >
                    <div
                      className="h-full rounded-full progress-bar"
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(grade.percentage, 100)) / 100})`,
                        background: barColor,
                      }}
                    />
                    <span
                      className="pointer-events-none absolute -top-[2.5px] h-2.5 w-[2px] -translate-x-1/2 rounded-full bg-white/90"
                      style={{ left: `${Math.max(0, Math.min(effectiveTargetPct, 100))}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        /* ── MODE B: Per-Subject What-If Combination Simulator ── */
        simGrade &&
        savedGrade &&
        simTarget &&
        selectedColor && (
          <div className="space-y-3">
            {/* Sandbox header */}
            <div className="flex flex-col gap-2 rounded-xl border border-[#9B6BFF]/25 bg-[#9B6BFF]/[0.07] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-[#9B6BFF]"
                />
                <p className="text-[11px] font-semibold leading-snug text-[#E2D4FF]">
                  What-If Sandbox for{" "}
                  <span className="font-mono font-bold text-white">
                    {selectedSubject.code}
                  </span>{" "}
                  <span className="font-normal text-[#D4C2FF]/75">
                    — doesn&apos;t change saved marks
                  </span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {hasEmptyRemaining && simTarget.status === "achievable" && (
                  <button
                    type="button"
                    onClick={fillRemainingEvenly}
                    className="btn-press inline-flex h-7 items-center rounded-lg border border-white/15 bg-white/[0.08] px-2.5 font-mono text-[10px] font-bold text-white transition-colors hover:bg-white/15"
                  >
                    Fill evenly
                  </button>
                )}
                {draftCount > 0 && (
                  <button
                    type="button"
                    onClick={resetSubjectDrafts}
                    className="btn-press inline-flex h-7 items-center rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 font-mono text-[10px] font-bold text-rose-200 transition-colors hover:bg-rose-500/25"
                  >
                    Reset ({draftCount})
                  </button>
                )}
              </div>
            </div>

            {/* Live projected readout */}
            <div className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-3.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-white/50">
                    Projected Total
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                    <span className="font-mono text-2xl font-bold tabular-nums text-white">
                      {simGrade.grandTotal.toFixed(1)}
                      <span className="text-sm font-normal text-white/55">
                        /{formatNum(simGrade.totalMax)}
                      </span>
                    </span>
                    <span className="font-mono text-xs font-semibold tabular-nums text-white/75">
                      ({simGrade.percentage.toFixed(1)}%)
                    </span>
                    {Math.abs(deltaPoints) > 0.05 && (
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                          deltaPoints > 0
                            ? "bg-emerald-500/15 text-[#2DD4A3]"
                            : "bg-rose-500/15 text-[#FB7185]"
                        }`}
                      >
                        {deltaPoints > 0 ? `+${deltaPoints.toFixed(1)}` : deltaPoints.toFixed(1)} vs saved
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
                  <StatusMark
                    status={statusMarkValue(simTarget.status)}
                    strike={false}
                    size={16}
                    color="#9B6BFF"
                    doneColor="#2DD4A3"
                    errorColor="#FB7185"
                    className="shrink-0"
                  />
                  {simTarget.status === "achieved" ? (
                    <span className="font-bold text-[#2DD4A3]">
                      Target {formatNum(effectiveTargetPct)}% reached
                    </span>
                  ) : simTarget.status === "impossible" ? (
                    <span className="font-semibold text-[#FB7185]">
                      Max possible: {simTarget.maxPossibleTotal.toFixed(1)} ({simTarget.maxPossiblePct.toFixed(1)}%)
                    </span>
                  ) : simTarget.status === "no_remaining" ? (
                    <span className="font-semibold text-white/65">
                      Short by {simTarget.neededPoints.toFixed(1)} pts
                    </span>
                  ) : (
                    <span className="text-white/85">
                      Need{" "}
                      <span className="font-bold text-white">
                        {simTarget.neededPoints.toFixed(1)}
                      </span>
                      <span className="text-white/50">
                        /{formatNum(simTarget.remainingMax)} left
                      </span>
                      {simTarget.neededPctOfRemaining != null && (
                        <span className="ml-1.5 rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-semibold text-white/80">
                          {simTarget.neededPctOfRemaining.toFixed(1)}%
                        </span>
                      )}
                    </span>
                  )}
                </div>
              </div>

              {/* Dual-segment bar: solid saved + translucent simulated + target tick */}
              <div
                className="relative mt-3 h-2.5 w-full overflow-visible rounded-full bg-white/[0.08]"
                aria-hidden="true"
              >
                {/* Simulated total layer behind saved */}
                <div
                  className="absolute inset-y-0 left-0 rounded-full opacity-45 transition-[width] duration-200"
                  style={{
                    width: `${Math.max(0, Math.min(simGrade.percentage, 100))}%`,
                    background: targetStatusColor(simTarget.status),
                  }}
                />
                {/* Solid saved layer on top */}
                <div
                  className="relative h-full rounded-full progress-bar"
                  style={{
                    transform: `scaleX(${Math.max(0, Math.min(savedGrade.percentage, simGrade.percentage, 100)) / 100})`,
                    background: selectedColor.accent,
                  }}
                />
                {/* Target tick */}
                <span
                  className="pointer-events-none absolute -top-[3px] h-4 w-[2px] -translate-x-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.6)] transition-[left] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                  style={{ left: `${Math.max(0, Math.min(effectiveTargetPct, 100))}%` }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-white/45">
                <span>Saved {savedGrade.grandTotal.toFixed(1)}</span>
                <span>Target {formatNum(effectiveTargetPct)}% ({simTarget.targetPoints.toFixed(1)} pts)</span>
              </div>
            </div>

            {/* Component editor rows */}
            {(["internal", "end"] as const).map((group) => {
              const groupComps = selectedSplitUp.filter((c) => c.group === group);
              if (groupComps.length === 0) return null;
              return (
                <div key={group}>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-white/60">
                      {group === "internal" ? "Internals" : "End Exam"}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-white/50">
                      {group === "internal"
                        ? `${simGrade.internalTotal.toFixed(1)} / ${formatNum(simGrade.internalMax)}`
                        : `${simGrade.endSemScaled.toFixed(1)} / ${formatNum(simGrade.endMax)}`}
                    </span>
                  </div>
                  <div className="ledger-rule mb-2.5" />

                  <div className="space-y-2">
                    {groupComps.map((comp) => {
                      const hasSubs = Boolean(comp.subItems && comp.subItems.count > 0);
                      const subKeys = hasSubs ? getSubItemKeys(comp) : [];
                      const isOverridden =
                        comp.key in subjectDrafts ||
                        subKeys.some((sk) => sk in subjectDrafts);
                      const savedRaw = getComponentRawValue(savedMarks, comp);
                      const currentRaw = getComponentRawValue(mergedMarks, comp);
                      const currentScaled = getComponentScaledValue(mergedMarks, comp);
                      const subOpen = Boolean(expandedSubs[`${selectedSubject.code}:${comp.key}`]);

                      return (
                        <div
                          key={comp.key}
                          className={`rounded-xl border p-2.5 transition-colors ${
                            isOverridden
                              ? "border-[#9B6BFF]/35 bg-[#9B6BFF]/[0.06]"
                              : "border-white/[0.08] bg-white/[0.02]"
                          }`}
                        >
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-semibold text-white/90">
                                  {comp.label}
                                </span>
                                <span className="font-mono text-[10px] text-white/45">
                                  /{formatNum(comp.maxRaw)}
                                  {comp.weight !== comp.maxRaw &&
                                    ` → ${currentScaled != null ? currentScaled.toFixed(1) : "—"}/${formatNum(comp.weight)}`}
                                </span>
                                <span
                                  className={`rounded-full px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${
                                    isOverridden
                                      ? "bg-[#9B6BFF]/25 text-[#D8C7FF]"
                                      : savedRaw != null
                                        ? "bg-white/[0.08] text-white/60"
                                        : "bg-white/[0.04] text-white/35"
                                  }`}
                                >
                                  {isOverridden ? "what-if" : savedRaw != null ? "saved" : "open"}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              <div className="w-20 shrink-0">
                                <MarkInput
                                  ariaLabel={`Simulate ${selectedSubject.code} ${comp.label}`}
                                  className="glass-input h-8 w-full rounded-lg px-2 text-center font-mono text-xs font-semibold tabular-nums"
                                  value={currentRaw}
                                  max={comp.maxRaw}
                                  step={0.5}
                                  onChange={(val) => setOverride(comp, val)}
                                />
                              </div>
                              {hasSubs && comp.subItems && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedSubs((prev) => ({
                                      ...prev,
                                      [`${selectedSubject.code}:${comp.key}`]: !subOpen,
                                    }))
                                  }
                                  className="inline-flex h-8 shrink-0 items-center rounded-lg border border-white/10 bg-white/[0.03] px-2 font-mono text-[10px] font-bold text-white/65 transition-colors hover:border-white/25 hover:text-white"
                                >
                                  {subOpen ? "Hide" : `${comp.subItems.count} sub`}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Quick combination chips */}
                          <div className="mt-2 flex flex-wrap items-center gap-1">
                            {QUICK_PCTS.map((pct) => {
                              const presetVal = roundHalf((comp.maxRaw * pct) / 100, comp.maxRaw);
                              return (
                                <button
                                  key={pct}
                                  type="button"
                                  onClick={() => setOverride(comp, presetVal)}
                                  className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] font-semibold text-white/70 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                                >
                                  {pct}% ({fmt(presetVal)})
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              onClick={() => setOverride(comp, comp.maxRaw)}
                              className="rounded-md border border-emerald-400/20 bg-emerald-500/[0.08] px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/20"
                            >
                              Max
                            </button>
                            <button
                              type="button"
                              onClick={() => setOverride(comp, null)}
                              className="rounded-md border border-white/[0.06] bg-transparent px-2 py-0.5 font-mono text-[10px] font-semibold text-white/45 transition-colors hover:bg-white/[0.07] hover:text-white/80"
                            >
                              Clear
                            </button>
                          </div>

                          {/* Optional sub-item breakdown */}
                          {hasSubs && comp.subItems && subOpen && (
                            <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-white/[0.07] pt-2.5 sm:grid-cols-5">
                              {subKeys.map((sk, idx) => (
                                <label key={sk} className="flex flex-col text-center">
                                  <span className="mb-1 font-mono text-[9px] text-white/55">
                                    {comp.subItems?.labelPrefix ?? "#"}
                                    {idx + 1} /{formatNum(comp.subItems!.maxEach)}
                                  </span>
                                  <MarkInput
                                    ariaLabel={`Simulate ${selectedSubject.code} ${comp.label} ${idx + 1}`}
                                    className="glass-input h-7 rounded-lg px-1 text-center font-mono text-[11px] tabular-nums"
                                    value={readRawField(mergedMarks, sk)}
                                    max={comp.subItems!.maxEach}
                                    step={0.5}
                                    onChange={(val) => setSubOverride(comp, sk, val)}
                                  />
                                </label>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}
