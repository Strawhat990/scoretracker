"use client";

import { memo, useEffect, useRef, useState, CSSProperties } from "react";
import { Subject, Marks } from "@/types";
import { MAX, computeGrade } from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import MarkInput from "./MarkInput";
import ProgressSeal from "./ProgressSeal";

interface SubjectCardProps {
  subject: Subject;
  marks: Partial<Marks>;
  onChange: (subjectCode: string, field: keyof Marks, value: number | null) => void;
  onBatchChange?: (subjectCode: string, patch: Partial<Marks>) => void;
  open?: boolean;
  onToggle?: (code?: string) => void;
  defaultOpen?: boolean;
  index?: number;
  registerSectionRef?: (code: string, el: HTMLElement | null) => void;
}

const FIELDS: {
  key: keyof Pick<Marks, "cia1" | "cia2" | "class_participation" | "cia3">;
  label: string;
  max: number;
}[] = [
  { key: "cia1", label: "CIA 1", max: MAX.cia1 },
  { key: "cia2", label: "CIA 2 (Mid Sem)", max: MAX.cia2 },
  { key: "class_participation", label: "Class Participation", max: MAX.class_participation },
  { key: "cia3", label: "CIA 3", max: MAX.cia3 },
];

function SubjectCard({
  subject,
  marks,
  onChange,
  onBatchChange,
  open: controlledOpen,
  onToggle,
  defaultOpen,
  index = 0,
  registerSectionRef,
}: SubjectCardProps) {
  const [internalOpen, setInternalOpen] = useState(!!defaultOpen);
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

  const grade = computeGrade(marks);
  const color = getSubjectColor(subject.code);
  const staggerDelay = Math.min(index, 3) * 50;

  const cardStyle = {
    "--accent": color.accent,
    "--glow": color.glow,
    "--delay": `${staggerDelay}ms`,
  } as CSSProperties;

  return (
    <section
      id={`subject-${subject.code}`}
      ref={(el) => registerSectionRef?.(subject.code, el)}
      className={`glass-card scroll-mt-24 rounded-card card-enter ${open ? "is-open" : ""}`}
      style={cardStyle}
    >
      {/* Header row — always visible, tap to expand */}
      <button
        type="button"
        aria-expanded={open}
        onClick={handleToggle}
        className="btn-press-subtle flex min-h-[44px] w-full select-none items-center gap-4 p-4 text-left sm:p-6"
      >
        <ProgressSeal percentage={grade.percentage} accent={color.accent} glow={color.glow} size={56} />

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="shrink-0 font-mono text-xs leading-4 font-semibold tracking-[0.05em]" style={{ color: color.accent }}>
              {subject.code}
            </span>
            <span className="truncate font-mono text-xs leading-4 text-white/75">{subject.short_name}</span>
          </div>
          <h3 className="mt-1 truncate font-sans text-xl leading-7 font-bold text-white">
            {subject.full_name}
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div className="flex flex-col items-end">
            <span className="font-mono text-base leading-6 font-bold text-white tabular-nums sm:text-xl sm:leading-7">
              {grade.grandTotal.toFixed(1)}
              <span className="text-sm leading-5 font-normal text-white/70">/100</span>
            </span>
            {grade.evaluatedMax > 0 && grade.evaluatedMax < MAX.grand_total && (
              <span className="mt-1 whitespace-nowrap text-xs leading-4 font-medium text-white/70 tabular-nums">
                <span className="hidden sm:inline">So far: </span>
                <span className="font-mono font-semibold text-white/90">
                  {grade.grandTotal.toFixed(1)}/{grade.evaluatedMax}
                </span>{" "}
                ({((grade.grandTotal / grade.evaluatedMax) * 100).toFixed(1)}%)
              </span>
            )}
          </div>
          <svg
            className={`h-5 w-5 shrink-0 text-white/75 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {/* Animated accordion */}
      <div ref={accordionBodyRef} aria-hidden={!open} className={`accordion-grid ${open ? "is-open" : ""}`}>
        <div>
          <div className="accordion-content border-t border-white/10 p-4 sm:p-6">
            {/* Internals */}
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                Internals
              </span>
              <span className="font-mono text-xs leading-4 font-semibold text-white/75 tabular-nums">
                {grade.internalTotal.toFixed(1)} / {MAX.internal_total}
              </span>
            </div>
            <div className="ledger-rule mb-4" />

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {FIELDS.map((f) => {
                if (f.key === "class_participation" && (subject.code === "MBA134" || subject.code === "MBA236")) {
                  return (
                    <div key={f.key} className="col-span-2 rounded-xl border border-white/10 bg-white/[0.03] p-4 sm:col-span-4">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <span className="text-xs leading-4 font-semibold uppercase tracking-[0.05em] text-white/85">
                          Class Participation (5 MCQs)
                        </span>
                        <span className="shrink-0 font-mono text-xs leading-4 font-semibold text-white/80 tabular-nums">
                          {marks.class_participation?.toFixed(1) || "0.0"} / 15
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                        {[1, 2, 3, 4, 5].map((num) => {
                          const mcqKey = `mcq${num}` as keyof Marks;
                          return (
                            <label key={mcqKey} className="flex flex-col justify-between text-left sm:text-center">
                              <span className="mb-1 block text-xs leading-4 font-medium text-white/75">
                                Q{num} <span className="text-white/65">/15</span>
                              </span>
                              <MarkInput
                                ariaLabel={`${subject.code} MCQ Q${num}`}
                                className="glass-input px-2 text-center"
                                style={cardStyle}
                                value={marks[mcqKey] as number | null | undefined}
                                max={15}
                                step={0.5}
                                onChange={(val) => {
                                  const currentMarks = { ...marks, [mcqKey]: val };
                                  let total = 0;
                                  let anyAnswered = false;
                                  for (let i = 1; i <= 5; i++) {
                                    const m = currentMarks[`mcq${i}` as keyof Marks] as number | null;
                                    if (m != null) {
                                      total += m / 5;
                                      anyAnswered = true;
                                    }
                                  }
                                  const cpVal = anyAnswered ? Number(total.toFixed(1)) : null;
                                  if (onBatchChange) {
                                    onBatchChange(subject.code, {
                                      [mcqKey]: val,
                                      class_participation: cpVal,
                                    });
                                  } else {
                                    onChange(subject.code, mcqKey, val);
                                    onChange(subject.code, "class_participation", cpVal);
                                  }
                                }}
                              />
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                return (
                  <label key={f.key} className="flex flex-col justify-between">
                    <span className="mb-1 block text-xs leading-4 font-medium text-white/80">
                      {f.label}
                      <span className="ml-1 text-white/65">/{f.max}</span>
                    </span>
                    <MarkInput
                      ariaLabel={`${subject.code} ${f.label}`}
                      style={cardStyle}
                      value={marks[f.key]}
                      max={f.max}
                      step={0.5}
                      onChange={(val) => onChange(subject.code, f.key, val)}
                    />
                  </label>
                );
              })}
            </div>

            {/* End Exam */}
            <div className="mb-2 mt-6 flex items-center justify-between gap-2">
              <span className="text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                End Exam
              </span>
              <span className="font-mono text-xs leading-4 font-semibold text-white/75 tabular-nums">
                {grade.endSemScaled.toFixed(1)} / {MAX.end_sem_scaled}
              </span>
            </div>
            <div className="ledger-rule mb-4" />

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <label className="flex flex-col justify-between">
                <span className="mb-1 block text-xs leading-4 font-medium text-white/80">
                  End Sem <span className="text-white/65">/{MAX.end_sem_scaled}</span>
                </span>
                <MarkInput
                  ariaLabel={`${subject.code} End Sem`}
                  style={cardStyle}
                  value={marks.end_sem}
                  max={MAX.end_sem_scaled}
                  step={0.5}
                  onChange={(val) => onChange(subject.code, "end_sem", val)}
                />
              </label>
            </div>

            {/* Grand total bar */}
            <div className="mt-6">
              <div className="mb-2 flex items-end justify-between gap-4">
                <div className="flex flex-col">
                  <span className="text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                    Grand Total
                  </span>
                  {grade.evaluatedMax > 0 && grade.evaluatedMax < MAX.grand_total && (
                    <span className="mt-1 text-xs leading-4 font-medium text-white/70 tabular-nums">
                      Score so far:{" "}
                      <span className="font-mono font-semibold text-white">
                        {grade.grandTotal.toFixed(1)} / {grade.evaluatedMax}
                      </span>{" "}
                      ({((grade.grandTotal / grade.evaluatedMax) * 100).toFixed(1)}%)
                    </span>
                  )}
                </div>
                <span className="font-mono text-sm leading-5 font-semibold text-white tabular-nums">
                  {grade.grandTotal.toFixed(1)} / {MAX.grand_total}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="progress-bar h-full rounded-full"
                  style={{
                    width: `${Math.min(grade.percentage, 100)}%`,
                    background: color.accent,
                    boxShadow: `0 0 8px ${color.glow}`,
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default memo(SubjectCard);
