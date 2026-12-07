"use client";

import { memo, useState, CSSProperties } from "react";
import { Subject, Marks } from "@/types";
import { MAX, clampInput, computeGrade } from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import ProgressSeal from "./ProgressSeal";

interface SubjectCardProps {
  subject: Subject;
  marks: Partial<Marks>;
  onChange: (subjectCode: string, field: keyof Marks, value: number | null) => void;
  onBatchChange?: (subjectCode: string, patch: Partial<Marks>) => void;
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

function SubjectCard({ subject, marks, onChange, onBatchChange, defaultOpen, index = 0 }: SubjectCardProps) {
  const [open, setOpen] = useState(!!defaultOpen);
  const grade = computeGrade(marks, subject.code);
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
        onClick={() => setOpen((v) => !v)}
        className="btn-press-subtle flex w-full items-center gap-4 px-4 py-4 text-left sm:px-5"
      >
        <ProgressSeal percentage={grade.percentage} accent={color.accent} glow={color.glow} />

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-xs font-semibold" style={{ color: color.accent }}>
              {subject.code}
            </span>
            <span className="font-mono text-xs text-white/70">{subject.short_name}</span>
          </div>
          <h3 className="truncate font-serif text-[17px] font-semibold leading-tight text-white">
            {subject.full_name}
          </h3>
        </div>

        <div className="flex shrink-0 flex-col items-end">
          <span className="font-mono text-lg font-semibold text-white">
            {grade.grandTotal.toFixed(1)}
            <span className="text-sm font-normal text-white/70">/100</span>
          </span>
          {grade.evaluatedMax > 0 && grade.evaluatedMax < MAX.grand_total && (
            <span className="mt-0.5 text-[10px] font-medium text-white/50">
              So far: <span className="font-mono text-white/70">{grade.grandTotal.toFixed(1)} / {grade.evaluatedMax}</span> ({((grade.grandTotal / grade.evaluatedMax) * 100).toFixed(1)}%)
            </span>
          )}
          <svg
            className={`mt-1 h-4 w-4 text-white/70 transition-transform ${open ? "rotate-180" : ""}`}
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
      <div className={`accordion-grid ${open ? "is-open" : ""}`}>
        <div>
        <div className="accordion-content border-t border-white/[0.07] px-4 pb-5 pt-1 sm:px-5">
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
                    <div className="mb-3 flex items-center justify-between">
                      <span className="text-[11px] font-semibold tracking-wide text-white/80 uppercase">
                        Class Participation (5 MCQs)
                      </span>
                      <span className="font-mono text-[11px] text-white/80">
                        {marks.class_participation?.toFixed(1) || "0.0"} / 15
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {[1, 2, 3, 4, 5].map((num) => {
                        const mcqKey = `mcq${num}` as keyof Marks;
                        return (
                          <label key={mcqKey} className="block text-center">
                            <span className="mb-1 block text-[10px] font-medium text-white/70">
                              Q{num} <span className="text-white/50">/15</span>
                            </span>
                            <input
                              type="number"
                              inputMode="decimal"
                              className="glass-input text-center px-1"
                              style={cardStyle}
                              placeholder="—"
                              value={marks[mcqKey] ?? ""}
                              onChange={(e) => {
                                const val = clampInput(e.target.value, 15);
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
                              onFocus={(e) => e.target.select()}
                              min={0}
                              max={15}
                              step={0.5}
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
                <label key={f.key} className="block">
                  <span className="mb-1 block text-[11px] font-medium text-white/70">
                    {f.label}
                    <span className="ml-1 text-white/50">/{currentMax}</span>
                  </span>
                  <input
                    type="number"
                    inputMode="decimal"
                    className="glass-input"
                    style={cardStyle}
                    placeholder="—"
                    value={marks[f.key] ?? ""}
                    onChange={(e) => onChange(subject.code, f.key, clampInput(e.target.value, currentMax))}
                    onFocus={(e) => e.target.select()}
                    min={0}
                    max={currentMax}
                    step={0.5}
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
              <input
                type="number"
                inputMode="decimal"
                className="glass-input"
                style={cardStyle}
                placeholder="—"
                value={marks.end_sem ?? ""}
                onChange={(e) => onChange(subject.code, "end_sem", clampInput(e.target.value, MAX.end_sem_scaled))}
                onFocus={(e) => e.target.select()}
                min={0}
                max={MAX.end_sem_scaled}
                step={0.5}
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
