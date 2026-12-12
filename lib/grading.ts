import { Marks } from "@/types";

export const MAX = {
  cia1: 15,
  cia2: 25,
  class_participation: 15,
  cia3: 15,
  end_sem_raw: 30, // what the user enters (directly out of 30)
  end_sem_scaled: 30, // what it counts for
  internal_total: 70,
  grand_total: 100,
} as const;

export const MCQ_SUBJECT_CODES = new Set<string>(["MBA134", "MBA236"]);
export const MCQ_FIELDS = ["mcq1", "mcq2", "mcq3", "mcq4", "mcq5"] as const;

export function isMcqSubject(subjectCode: string): boolean {
  return MCQ_SUBJECT_CODES.has(subjectCode);
}

export function hasMcqPatchFields(patch: Partial<Marks>): boolean {
  return MCQ_FIELDS.some((field) => field in patch);
}

/**
 * Computes averaged Class Participation (/15) from the 5 MCQ inputs (/15 each).
 * Returns null when all 5 MCQ fields are unset.
 */
export function computeMcqClassParticipation(marks: Partial<Marks>): number | null {
  let total = 0;
  let anyAnswered = false;
  for (const field of MCQ_FIELDS) {
    const score = marks[field];
    if (score != null) {
      total += score / 5;
      anyAnswered = true;
    }
  }
  return anyAnswered ? Number(total.toFixed(1)) : null;
}

export interface GradeBreakdown {
  internalTotal: number; // sum of the 4 internal components, out of 70
  endSemScaled: number; // end_sem input out of 30
  grandTotal: number; // internalTotal + endSemScaled, out of 100
  percentage: number; // grandTotal as a % (0-100)
  evaluatedMax: number; // sum of maximum possible marks for fields entered
}

/** Clamps an End Sem mark to [0, 30]. */
export function scaleEndSem(raw: number | null): number {
  if (raw == null || isNaN(raw)) return 0;
  return Math.max(0, Math.min(raw, MAX.end_sem_raw));
}

export function computeGrade(marks: Partial<Marks>): GradeBreakdown {
  const cia1 = marks.cia1 ?? 0;
  const cia2 = marks.cia2 ?? 0;
  const cp = marks.class_participation ?? 0;
  const cia3 = marks.cia3 ?? 0;

  let evaluatedMax = 0;
  if (marks.cia1 != null) evaluatedMax += MAX.cia1;
  if (marks.cia2 != null) evaluatedMax += MAX.cia2;
  if (marks.class_participation != null) {
    let mcqCount = 0;
    for (const field of MCQ_FIELDS) {
      if (marks[field] != null) mcqCount++;
    }
    evaluatedMax +=
      mcqCount > 0 ? (mcqCount / 5) * MAX.class_participation : MAX.class_participation;
  }
  if (marks.cia3 != null) evaluatedMax += MAX.cia3;
  if (marks.end_sem != null) evaluatedMax += MAX.end_sem_scaled;

  const internalTotal = cia1 + cia2 + cp + cia3;
  const endSemScaled = scaleEndSem(marks.end_sem ?? null);
  const grandTotal = internalTotal + endSemScaled;

  return {
    internalTotal,
    endSemScaled,
    grandTotal,
    percentage: (grandTotal / MAX.grand_total) * 100,
    evaluatedMax,
  };
}

export function hasEnteredMarks(marks: Partial<Marks> | undefined): boolean {
  if (!marks) return false;
  return (
    marks.cia1 != null ||
    marks.cia2 != null ||
    marks.class_participation != null ||
    marks.cia3 != null ||
    marks.end_sem != null
  );
}

/** Clamps a numeric input to [0, max], allowing null (empty field). */
export function clampInput(value: string, max: number): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  if (isNaN(n)) return null;
  return Math.max(0, Math.min(n, max));
}

export interface ParsedMarkDraft {
  accept: boolean;
  display: string;
  numeric: number | null;
  clampedHigh: boolean;
}

/**
 * Parses an in-progress decimal input string without destroying intermediate
 * typing states like "." or "12.", while returning the clamped numeric value.
 */
export function parseMarkDraft(raw: string, max: number): ParsedMarkDraft {
  const cleaned = raw.trim();
  if (cleaned === "") {
    return { accept: true, display: "", numeric: null, clampedHigh: false };
  }
  if (cleaned.length > 32 || !/^(?:\d+(?:\.\d*)?|\.\d*)$/.test(cleaned)) {
    return { accept: false, display: raw, numeric: null, clampedHigh: false };
  }
  if (cleaned === ".") {
    return { accept: true, display: ".", numeric: null, clampedHigh: false };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { accept: false, display: raw, numeric: null, clampedHigh: false };
  }
  const clampedHigh = num > max;
  const numeric = Math.max(0, Math.min(num, max));
  return { accept: true, display: cleaned, numeric, clampedHigh };
}
