"use client";

import { memo, useEffect, useMemo, useRef, useState, CSSProperties } from "react";
import { Subject, SubjectComponent, Marks } from "@/types";
import {
  LEGACY_MARK_KEYS,
  MCQ_FIELDS,
  computeGrade,
  computeSubItemsScore,
  computeTargetScore,
  getComponentRawValue,
  getComponentScaledValue,
  getDefaultSplitUp,
  getSubItemKeys,
} from "@/lib/grading";
import { barTextColor } from "@/lib/analytics";
import { getSubjectColor } from "@/lib/subjectColors";
import RubberSegment from "@/components/reactbits/RubberSegment";
import StatusMark from "@/components/reactbits/StatusMark";
import MarkInput from "./MarkInput";
import ProgressSeal from "./ProgressSeal";

const TARGET_PRESETS = [60, 70, 75, 80, 90] as const;

interface SubjectCardProps {
  subject: Subject;
  marks: Partial<Marks>;
  onChange: (subjectCode: string, field: keyof Marks, value: number | null) => void;
  onBatchChange?: (subjectCode: string, patch: Partial<Marks>) => void;
  onMcqChange?: (subjectCode: string, mcqField: keyof Marks, value: number | null) => void;
  targetPct?: number;
  onTargetPctChange?: (pct: number) => void;
  open?: boolean;
  onToggle?: (code?: string) => void;
  defaultOpen?: boolean;
  index?: number;
}

function isLegacyMarkKey(key: string): key is keyof Marks {
  return LEGACY_MARK_KEYS.has(key) || (MCQ_FIELDS as readonly string[]).includes(key);
}

function readMarkValue(marks: Partial<Marks>, key: string): number | null {
  if (isLegacyMarkKey(key)) {
    const val = marks[key];
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  }
  const customVal = marks.custom_marks?.[key];
  return typeof customVal === "number" && Number.isFinite(customVal) ? customVal : null;
}

function formatNum(value: number): string {
  return Number.isInteger(value) ? String(value) : Number(value.toFixed(1)).toString();
}

const STAGGER_CARD_STYLES: CSSProperties[] = [0, 50, 100, 150].map(
  (ms) =>
    ({
      "--accent": "#9B6BFF",
      "--glow": "rgba(155,107,255,0.36)",
      "--delay": `${ms}ms`,
    }) as CSSProperties
);

function SubjectCard({
  subject,
  marks,
  onChange,
  onBatchChange,
  onMcqChange,
  targetPct: controlledTargetPct,
  onTargetPctChange,
  open: controlledOpen,
  onToggle,
  defaultOpen,
  index = 0,
}: SubjectCardProps) {
  const [internalOpen, setInternalOpen] = useState(!!defaultOpen);
  const [internalTargetPct, setInternalTargetPct] = useState<number>(75);
  const targetPct = controlledTargetPct ?? internalTargetPct;
  const setTargetPct = (next: number) => {
    if (onTargetPctChange) onTargetPctChange(next);
    else setInternalTargetPct(next);
  };
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const handleToggle = () => {
    if (onToggle) onToggle(subject.code);
    else setInternalOpen((v) => !v);
  };
  const accordionBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = accordionBodyRef.current;
    if (!el) return;
    if (open) el.removeAttribute("inert");
    else el.setAttribute("inert", "");
  }, [open]);

  const splitUp = useMemo(
    () =>
      Array.isArray(subject.split_up) && subject.split_up.length > 0
        ? subject.split_up
        : getDefaultSplitUp(subject.code),
    [subject.split_up, subject.code]
  );
  const internalComps = useMemo(() => splitUp.filter((c) => c.group === "internal"), [splitUp]);
  const endComps = useMemo(() => splitUp.filter((c) => c.group === "end"), [splitUp]);

  const grade = useMemo(() => computeGrade(marks, splitUp), [marks, splitUp]);
  const target = useMemo(
    () => computeTargetScore(grade, targetPct),
    [grade, targetPct]
  );
  const color = useMemo(
    () => getSubjectColor(subject.code, subject.color_hex),
    [subject.code, subject.color_hex]
  );
  const targetThumbInk = useMemo(() => barTextColor(color.accent), [color.accent]);

  // Stagger delay: first 4 cards get individual delays, rest arrive with card 4
  const cardStyle = STAGGER_CARD_STYLES[Math.min(Math.max(0, index), 3)];

  const handleComponentChange = (comp: SubjectComponent, val: number | null) => {
    if (isLegacyMarkKey(comp.key)) {
      onChange(subject.code, comp.key, val);
      return;
    }
    onBatchChange?.(subject.code, {
      custom_marks: { [comp.key]: val },
    });
  };

  const handleSubItemChange = (
    comp: SubjectComponent,
    subKeys: string[],
    subKey: string,
    val: number | null
  ) => {
    const sub = comp.subItems;
    if (!sub) return;

    if (
      !onBatchChange &&
      onMcqChange &&
      comp.key === "class_participation" &&
      (MCQ_FIELDS as readonly string[]).includes(subKey)
    ) {
      onMcqChange(subject.code, subKey as keyof Marks, val);
      return;
    }

    const subValues: Record<string, number | null> = {};
    for (const key of subKeys) {
      subValues[key] = key === subKey ? val : readMarkValue(marks, key);
    }
    const rolledUpRaw = computeSubItemsScore(
      subValues,
      { ...sub, keys: subKeys },
      comp.maxRaw
    );

    const patch: Partial<Marks> = {};
    const customPatch: Record<string, number | null> = {};
    const safeKey = (k: string) =>
      Boolean(k) && k !== "__proto__" && k !== "constructor" && k !== "prototype";

    if (safeKey(subKey)) {
      if (isLegacyMarkKey(subKey)) {
        (patch as Record<string, number | null>)[subKey] = val;
      } else {
        customPatch[subKey] = val;
      }
    }

    if (safeKey(comp.key)) {
      if (isLegacyMarkKey(comp.key)) {
        (patch as Record<string, number | null>)[comp.key] = rolledUpRaw;
      } else {
        customPatch[comp.key] = rolledUpRaw;
      }
    }

    if (Object.keys(customPatch).length > 0) {
      patch.custom_marks = customPatch;
    }

    if (onBatchChange) {
      onBatchChange(subject.code, patch);
    } else {
      for (const [k, v] of Object.entries(patch)) {
        if (k !== "custom_marks") {
          onChange(subject.code, k as keyof Marks, v as number | null);
        }
      }
    }
  };

  const renderComponent = (comp: SubjectComponent, singleEndLayout = false) => {
    const hasSubItems = Boolean(comp.subItems && comp.subItems.count > 0);
    if (hasSubItems && comp.subItems) {
      const sub = comp.subItems;
      const subKeys = getSubItemKeys(comp);
      const isDefaultMcq =
        comp.key === "class_participation" &&
        sub.count === 5 &&
        (!sub.keyPrefix || sub.keyPrefix === "mcq");
      const rawParent = getComponentRawValue(marks, comp);
      const scaledParent = getComponentScaledValue(marks, comp);
      const subColsClass =
        sub.count <= 4 ? "grid-cols-2 gap-2 sm:grid-cols-4" : "grid-cols-3 gap-2 sm:grid-cols-5";

      return (
        <div
          key={comp.key}
          className="col-span-2 sm:col-span-4 rounded-xl border border-white/5 bg-white/[0.02] p-3"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-white/80">
              {comp.label}{" "}
              <span className="text-white/50">
                {isDefaultMcq ? "(5 MCQs)" : `(${sub.count} × ${formatNum(sub.maxEach)})`}
              </span>
            </span>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-white/80">
              {(rawParent ?? 0).toFixed(1)} / {formatNum(comp.maxRaw)}
              {comp.weight !== comp.maxRaw && (
                <span className="ml-1 text-white/45">
                  (→{(scaledParent ?? 0).toFixed(1)}/{formatNum(comp.weight)})
                </span>
              )}
            </span>
          </div>
          <div className={`grid ${subColsClass}`}>
            {subKeys.map((subKey, idx) => {
              const itemLabel = `${sub.labelPrefix ?? "#"}${idx + 1}`;
              return (
                <label key={subKey} className="flex flex-col justify-between text-center">
                  <span className="mb-1 block text-[10px] font-medium text-white/70">
                    {itemLabel}{" "}
                    <span className="text-white/50">/{formatNum(sub.maxEach)}</span>
                  </span>
                  <MarkInput
                    ariaLabel={`${subject.code} ${comp.label} ${itemLabel}`}
                    className="glass-input text-center px-1.5"
                    value={readMarkValue(marks, subKey)}
                    max={sub.maxEach}
                    step={0.5}
                    onChange={(val) => handleSubItemChange(comp, subKeys, subKey, val)}
                  />
                </label>
              );
            })}
          </div>
        </div>
      );
    }

    const rawVal = readMarkValue(marks, comp.key);
    const scaledVal = comp.weight !== comp.maxRaw ? getComponentScaledValue(marks, comp) : null;

    return (
      <label
        key={comp.key}
        className={
          singleEndLayout
            ? "block flex-1 max-w-[160px]"
            : "flex flex-col justify-between"
        }
      >
        <span className="mb-1 block text-[11px] font-medium text-white/70">
          {comp.label}
          <span className="ml-1 text-white/50">/{formatNum(comp.maxRaw)}</span>
          {comp.weight !== comp.maxRaw && (
            <span className="ml-1 font-mono text-[10px] text-white/40">
              →{scaledVal != null ? `${scaledVal.toFixed(1)}/` : ""}
              {formatNum(comp.weight)}
            </span>
          )}
        </span>
        <MarkInput
          ariaLabel={`${subject.code} ${comp.label}`}
          value={rawVal}
          max={comp.maxRaw}
          step={0.5}
          onChange={(val) => handleComponentChange(comp, val)}
        />
      </label>
    );
  };

  const goalStatusNode = (
    <>
      <StatusMark
        status={
          target.status === "achieved"
            ? "done"
            : target.status === "impossible"
              ? "failed"
              : "pending"
        }
        strike={false}
        size={15}
        color={color.accent}
        doneColor="#2DD4A3"
        errorColor="#FB7185"
        className="shrink-0"
      />
      {target.status === "achieved" ? (
        <span className="font-semibold text-[#2DD4A3]">
          Target reached ({formatNum(target.targetPct)}%)
        </span>
      ) : target.status === "impossible" ? (
        <span className="font-medium text-[#FB7185]">
          Max possible: {target.maxPossibleTotal.toFixed(1)}/{formatNum(grade.totalMax)} ({target.maxPossiblePct.toFixed(1)}%)
        </span>
      ) : (
        <span className="text-white/80">
          Need{" "}
          <span className="font-bold text-white">
            {target.neededPoints.toFixed(1)}
          </span>
          <span className="text-white/45">/{formatNum(target.remainingMax)} left</span>
          {target.neededPctOfRemaining != null && (
            <span className="ml-1.5 rounded-full bg-white/[0.07] px-1.5 py-0.5 text-[10px] font-semibold text-white/75">
              {target.neededPctOfRemaining.toFixed(1)}%
            </span>
          )}
        </span>
      )}
    </>
  );

  return (
    <div
      className={`glass-card rounded-card card-enter p-0 ${open ? "is-open" : ""}`}
      style={cardStyle}
    >
      {/* Header row — always visible, tap to expand */}
      <button
        type="button"
        aria-expanded={open}
        onClick={handleToggle}
        className="btn-press-subtle flex w-full items-center gap-2.5 px-3.5 py-3.5 text-left sm:gap-4 sm:px-5 sm:py-4"
      >
        <ProgressSeal percentage={grade.percentage} accent={color.accent} glow={color.glow} size={52} />

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5 sm:gap-2">
            <span className="font-mono text-xs font-semibold shrink-0" style={{ color: color.accent }}>
              {subject.code}
            </span>
            <span className="truncate font-mono text-xs text-white/70">{subject.short_name}</span>
          </div>
          <h3 className="truncate font-serif text-[15px] font-semibold leading-tight text-white sm:text-[17px]">
            {subject.full_name}
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-2.5 sm:gap-3">
          <div className="flex flex-col items-end">
            <span className="font-mono text-base font-semibold tabular-nums leading-tight text-white sm:text-lg">
              {grade.grandTotal.toFixed(1)}
              <span className="text-xs font-normal text-white/70 sm:text-sm">
                /{formatNum(grade.totalMax)}
              </span>
            </span>
            {grade.evaluatedMax > 0 && grade.evaluatedMax < grade.totalMax && (
              <span className="mt-0.5 whitespace-nowrap text-[10px] font-medium leading-tight text-white/55">
                <span className="hidden sm:inline">So far: </span>
                <span className="font-mono tabular-nums text-white/75">
                  {grade.grandTotal.toFixed(1)}/{formatNum(grade.evaluatedMax)}
                </span>{" "}
                ({((grade.grandTotal / grade.evaluatedMax) * 100).toFixed(1)}%)
              </span>
            )}
          </div>
          <svg
            aria-hidden="true"
            className={`h-4 w-4 shrink-0 text-white/60 transition-transform ${open ? "rotate-180" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {/* Animated accordion — grid-template-rows trick avoids layout thrash */}
      <div ref={accordionBodyRef} aria-hidden={!open} className={`accordion-grid ${open ? "is-open" : ""}`}>
        <div>
          <div className="accordion-content border-t border-white/[0.07] px-3.5 pb-5 pt-1 sm:px-5">
            {/* Internals */}
            {internalComps.length > 0 && (
              <>
                <div className="mb-1 mt-3 flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-white/70">
                    Internals
                  </span>
                  <span className="font-mono text-xs tabular-nums text-white/70">
                    {grade.internalTotal.toFixed(1)} / {formatNum(grade.internalMax)}
                  </span>
                </div>
                <div className="ledger-rule mb-3" />

                <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4">
                  {internalComps.map((comp) => renderComponent(comp))}
                </div>
              </>
            )}

            {/* End Exam */}
            {endComps.length > 0 && (
              <>
                <div className={`mb-1 ${internalComps.length > 0 ? "mt-5" : "mt-3"} flex items-center justify-between`}>
                  <span className="text-xs font-semibold uppercase tracking-wide text-white/70">
                    End Exam
                  </span>
                  <span className="font-mono text-xs tabular-nums text-white/70">
                    {grade.endSemScaled.toFixed(1)} / {formatNum(grade.endMax)}
                  </span>
                </div>
                <div className="ledger-rule mb-3" />

                {endComps.length === 1 && !endComps[0].subItems?.count ? (
                  <div className="flex items-end gap-3">
                    {renderComponent(endComps[0], true)}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4">
                    {endComps.map((comp) => renderComponent(comp))}
                  </div>
                )}
              </>
            )}

            {/* Grand total bar */}
            <div className="mt-5">
              <div className="mb-2 flex items-end justify-between">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold uppercase tracking-wide text-white/70">
                    Grand Total
                  </span>
                  {grade.evaluatedMax > 0 && grade.evaluatedMax < grade.totalMax && (
                    <span className="mt-1 text-[11px] font-medium text-white/50">
                      Score so far:{" "}
                      <span className="font-mono tabular-nums text-white/80">
                        {grade.grandTotal.toFixed(1)} / {formatNum(grade.evaluatedMax)}
                      </span>{" "}
                      ({((grade.grandTotal / grade.evaluatedMax) * 100).toFixed(1)}%)
                    </span>
                  )}
                </div>
                <span className="font-mono text-xs font-semibold tabular-nums text-white">
                  {grade.grandTotal.toFixed(1)} / {formatNum(grade.totalMax)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full progress-bar"
                  style={{
                    transform: `scaleX(${Math.max(0, Math.min(grade.percentage, 100)) / 100})`,
                    background: color.accent,
                  }}
                />
              </div>
            </div>

            {/* Target Goal Calculator (uses site RubberSegment + StatusMark + target tick) */}
            {grade.totalMax > 0 && grade.evaluatedMax < grade.totalMax && (
              <div className="mt-4">
                <div className="ledger-rule mb-3.5" />
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2.5">
                    <div className="flex items-center justify-between gap-2 sm:justify-start">
                      <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-white/65">
                        Goal
                      </span>
                      <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] tabular-nums sm:hidden">
                        {goalStatusNode}
                      </div>
                    </div>
                    <RubberSegment
                      items={TARGET_PRESETS.map((pct) => ({
                        value: String(pct),
                        label: `${pct}%`,
                      }))}
                      value={String(TARGET_PRESETS.includes(targetPct as (typeof TARGET_PRESETS)[number]) ? targetPct : 75)}
                      onChange={(val) => setTargetPct(Number(val))}
                      trackColor="#26252B"
                      thumbColor={color.accent}
                      textColor="#d4d4dc"
                      activeTextColor={targetThumbInk}
                      size="sm"
                      radius={999}
                      inset={3}
                      equalSlots
                      draggable
                      className="w-full max-w-full border border-white/[0.08] sm:w-auto"
                      aria-label={`Target percentage goal for ${subject.code}`}
                    />
                    <div className="hidden min-w-0 items-center gap-1.5 font-mono text-[11px] tabular-nums sm:ml-auto sm:flex sm:shrink-0">
                      {goalStatusNode}
                    </div>
                  </div>
                </div>

                {/* Earned vs Target Tick Bar */}
                <div
                  className="relative mt-2.5 h-1.5 w-full rounded-full bg-white/[0.07]"
                  aria-hidden="true"
                >
                  <div
                    className="h-full rounded-full progress-bar"
                    style={{
                      transform: `scaleX(${Math.max(0, Math.min(grade.percentage, 100)) / 100})`,
                      background:
                        target.status === "achieved"
                          ? "#2DD4A3"
                          : target.status === "impossible"
                            ? "#FB7185"
                            : color.accent,
                    }}
                  />
                  <span
                    className="pointer-events-none absolute -top-[3px] h-3 w-[2px] -translate-x-1/2 rounded-full bg-white/90 shadow-[0_0_6px_rgba(255,255,255,0.55)] transition-[left] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                    style={{ left: `${Math.max(0, Math.min(target.targetPct, 100))}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>{/* end accordion-grid */}
    </div>
  );
}

export default memo(SubjectCard);
