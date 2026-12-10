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

  // Stagger delay: first 4 cards get individual delays, rest arrive with card 4
  const staggerDelay = Math.min(index, 3) * 50;

  const cardStyle = {
    "--accent": color.accent,
    "--glow": color.glow,
    "--delay": `${staggerDelay}ms`,
  } as CSSProperties;

  return (
    <div className={`glass-card rounded-card card-enter ${open ? "is-open" : ""}`} style={cardStyle}>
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
            <span className="font-mono text-base font-semibold leading-tight text-white sm:text-lg">
              {grade.grandTotal.toFixed(1)}
              <span className="text-xs font-normal text-white/70 sm:text-sm">/100</span>
            </span>
            {grade.evaluatedMax > 0 && grade.evaluatedMax < MAX.grand_total && (
              <span className="mt-0.5 whitespace-nowrap text-[10px] font-medium leading-tight text-white/55">
                <span className="hidden sm:inline">So far: </span>
                <span className="font-mono text-white/75">
                  {grade.grandTotal.toFixed(1)}/{grade.evaluatedMax}
                </span>{" "}
                ({((grade.grandTotal / grade.evaluatedMax) * 100).toFixed(1)}%)
              </span>
            )}
          </div>
          <svg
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
          <div className="mb-1 mt-3 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-white/70">
              Internals
            </span>
            <span className="font-mono text-xs text-white/70">
              {grade.internalTotal.toFixed(1)} / {MAX.internal_total}
            </span>
          </div>
          <div className="ledger-rule mb-3" />

          <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4">
            {FIELDS.map((f) => {
              if (f.key === "class_participation" && (subject.code === "MBA134" || subject.code === "MBA236")) {
                return (
                  <div key={f.key} className="col-span-2 sm:col-span-4 rounded-xl border border-white/5 bg-white/[0.02] p-3">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold tracking-wide text-white/80 uppercase">
                        Class Participation (5 MCQs)
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-white/80">
                        {marks.class_participation?.toFixed(1) || "0.0"} / 15
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                      {[1, 2, 3, 4, 5].map((num) => {
                        const mcqKey = `mcq${num}` as keyof Marks;
                        return (
                          <label key={mcqKey} className="flex flex-col justify-between text-center">
                            <span className="mb-1 block text-[10px] font-medium text-white/70">
                              Q{num} <span className="text-white/50">/15</span>
                            </span>
                            <MarkInput
                              ariaLabel={`${subject.code} MCQ Q${num}`}
                              className="glass-input text-center px-1.5"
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
              const currentMax = f.max;

              return (
                <label key={f.key} className="flex flex-col justify-between">
                  <span className="mb-1 block text-[11px] font-medium text-white/70">
                    {f.label}
                    <span className="ml-1 text-white/50">/{currentMax}</span>
                  </span>
                  <MarkInput
                    ariaLabel={`${subject.code} ${f.label}`}
                    style={cardStyle}
                    value={marks[f.key]}
                    max={currentMax}
                    step={0.5}
                    onChange={(val) => onChange(subject.code, f.key, val)}
                  />
                </label>
              );
            })}
          </div>

          {/* End Exam */}
          <div className="mb-1 mt-5 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-white/70">
              End Exam
            </span>
            <span className="font-mono text-xs text-white/70">
              {grade.endSemScaled.toFixed(1)} / {MAX.end_sem_scaled}
            </span>
          </div>
          <div className="ledger-rule mb-3" />

          <div className="flex items-end gap-3">
            <label className="block flex-1 max-w-[140px]">
              <span className="mb-1 block text-[11px] font-medium text-white/70">
                End Sem <span className="text-white/50">/{MAX.end_sem_scaled}</span>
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
          <div className="mt-5">
            <div className="mb-2 flex items-end justify-between">
              <div className="flex flex-col">
                <span className="text-xs font-semibold uppercase tracking-wide text-white/70">
                  Grand Total
                </span>
                {grade.evaluatedMax > 0 && grade.evaluatedMax < MAX.grand_total && (
                  <span className="mt-1 text-[11px] font-medium text-white/50">
                    Score so far: <span className="font-mono text-white/80">{grade.grandTotal.toFixed(1)} / {grade.evaluatedMax}</span> ({((grade.grandTotal / grade.evaluatedMax) * 100).toFixed(1)}%)
                  </span>
                )}
              </div>
              <span className="font-mono text-xs font-semibold text-white">
                {grade.grandTotal.toFixed(1)} / {MAX.grand_total}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div className="h-full rounded-full progress-bar"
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
      </div>{/* end accordion-grid */}
    </div>
  );
}

export default memo(SubjectCard);
