import { Marks, Subject, SubjectComponent, SubjectSubItemsConfig } from "@/types";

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
export const LEGACY_MARK_KEYS = new Set<string>([
  "cia1",
  "cia2",
  "class_participation",
  "cia3",
  "end_sem",
]);

export function isMcqSubject(subjectCode: string): boolean {
  return MCQ_SUBJECT_CODES.has(subjectCode);
}

export function hasMcqPatchFields(patch: Partial<Marks>): boolean {
  return MCQ_FIELDS.some((field) => field in patch);
}

export function getDefaultSplitUp(subjectCode: string): SubjectComponent[] {
  const isMcq = isMcqSubject(subjectCode);
  return [
    {
      key: "cia1",
      label: "CIA 1",
      shortLabel: "CIA1",
      group: "internal",
      maxRaw: MAX.cia1,
      weight: MAX.cia1,
      color: "#9B6BFF",
    },
    {
      key: "cia2",
      label: "CIA 2 (Mid Sem)",
      shortLabel: "CIA2",
      group: "internal",
      maxRaw: MAX.cia2,
      weight: MAX.cia2,
      color: "#3B48F6",
    },
    {
      key: "class_participation",
      label: "Class Participation",
      shortLabel: "CP",
      group: "internal",
      maxRaw: MAX.class_participation,
      weight: MAX.class_participation,
      color: "#00C8FF",
      ...(isMcq
        ? {
            subItems: {
              count: 5,
              maxEach: 15,
              mode: "avg" as const,
              labelPrefix: "Q",
              keyPrefix: "mcq",
            },
          }
        : {}),
    },
    {
      key: "cia3",
      label: "CIA 3",
      shortLabel: "CIA3",
      group: "internal",
      maxRaw: MAX.cia3,
      weight: MAX.cia3,
      color: "#2DD4A3",
    },
    {
      key: "end_sem",
      label: "End Sem",
      shortLabel: "END",
      group: "end",
      maxRaw: MAX.end_sem_raw,
      weight: MAX.end_sem_scaled,
      color: "#6E6E76",
    },
  ];
}

export function getSubItemKeys(comp: SubjectComponent): string[] {
  const sub = comp.subItems;
  if (!sub || sub.count <= 0) return [];
  if (Array.isArray(sub.keys) && sub.keys.length > 0) {
    return sub.keys.slice(0, sub.count);
  }
  if (
    comp.key === "class_participation" &&
    sub.count === 5 &&
    (!sub.keyPrefix || sub.keyPrefix === "mcq")
  ) {
    return [...MCQ_FIELDS];
  }
  const prefix = sub.keyPrefix ?? `${comp.key}_sub`;
  return Array.from({ length: sub.count }, (_, i) => `${prefix}${i + 1}`);
}

/**
 * Computes averaged or summed component score scaled to `weight` from sub-items.
 * Returns null when no sub-item has a numeric value or bounds are invalid.
 */
export function computeSubItemsScore(
  values: Record<string, number | null | undefined>,
  subItems: SubjectSubItemsConfig,
  weight: number,
  compKey?: string
): number | null {
  const { count, maxEach, mode } = subItems;
  if (count <= 0 || maxEach <= 0 || weight <= 0) return null;

  const targetKeys =
    Array.isArray(subItems.keys) && subItems.keys.length > 0
      ? getSubItemKeys({
          key: compKey ?? "",
          label: "",
          shortLabel: "",
          group: "internal",
          maxRaw: weight,
          weight,
          subItems,
        })
      : subItems.keyPrefix || compKey
        ? getSubItemKeys({
            key: compKey ?? "",
            label: "",
            shortLabel: "",
            group: "internal",
            maxRaw: weight,
            weight,
            subItems,
          })
        : Object.keys(values).slice(0, count);

  let totalRaw = 0;
  let anyAnswered = false;

  for (const key of targetKeys) {
    const score = values[key];
    if (typeof score === "number" && Number.isFinite(score)) {
      const clamped = Math.max(0, Math.min(score, maxEach));
      totalRaw += clamped;
      anyAnswered = true;
    }
  }

  if (!anyAnswered) return null;

  if (mode === "sum") {
    const capped = Math.min(totalRaw, weight);
    return Number(capped.toFixed(1));
  }

  const capacity = count * maxEach;
  const scaled = (totalRaw / capacity) * weight;
  return Number(scaled.toFixed(1));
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
    if (typeof score === "number" && Number.isFinite(score)) {
      const clamped = Math.max(0, Math.min(score, MAX.class_participation));
      total += clamped / 5;
      anyAnswered = true;
    }
  }
  return anyAnswered ? Number(total.toFixed(1)) : null;
}

export interface GradeBreakdown {
  internalTotal: number; // sum of internal weighted components
  endSemScaled: number; // sum of end-sem weighted components
  grandTotal: number; // internalTotal + endSemScaled
  percentage: number; // grandTotal as a % of totalMax (0-100)
  evaluatedMax: number; // sum of maximum possible weighted marks for fields entered
  totalMax: number; // sum of all component weights (100 by default)
  internalMax: number; // sum of internal component weights (70 by default)
  endMax: number; // sum of end component weights (30 by default)
  internalEvaluatedMax?: number; // sum of entered internal component weights
  endEvaluatedMax?: number; // sum of entered end-sem component weights
}

/** Clamps an End Sem mark to [0, 30]. */
export function scaleEndSem(raw: number | null): number {
  if (raw == null || isNaN(raw)) return 0;
  return Math.max(0, Math.min(raw, MAX.end_sem_raw));
}

const UNSAFE_MARK_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function readRawFieldValue(marks: Partial<Marks>, key: string): number | null {
  if (UNSAFE_MARK_RECORD_KEYS.has(key)) return null;
  if (LEGACY_MARK_KEYS.has(key) || (MCQ_FIELDS as readonly string[]).includes(key)) {
    const legacyVal = Object.prototype.hasOwnProperty.call(marks, key)
      ? (marks as Record<string, unknown>)[key]
      : undefined;
    if (typeof legacyVal === "number" && Number.isFinite(legacyVal)) {
      return legacyVal;
    }
    if (legacyVal === null) return null;
  }
  const customMap = marks.custom_marks;
  const customVal =
    customMap && Object.prototype.hasOwnProperty.call(customMap, key)
      ? customMap[key]
      : undefined;
  if (typeof customVal === "number" && Number.isFinite(customVal)) {
    return customVal;
  }
  return null;
}

function inspectComponentState(
  marks: Partial<Marks>,
  comp: SubjectComponent
): { raw: number | null; evaluatedWeight: number } {
  const parentRaw = readRawFieldValue(marks, comp.key);

  if (comp.subItems && comp.subItems.count > 0) {
    const subKeys = getSubItemKeys(comp);
    const subValues: Record<string, number | null> = {};
    let subEnteredCount = 0;

    for (const sk of subKeys) {
      const val = readRawFieldValue(marks, sk);
      subValues[sk] = val;
      if (val != null) subEnteredCount++;
    }

    if (subEnteredCount > 0) {
      const computed = computeSubItemsScore(
        subValues,
        { ...comp.subItems, keys: subKeys },
        comp.maxRaw,
        comp.key
      );
      return {
        raw: computed,
        evaluatedWeight: (subEnteredCount / comp.subItems.count) * comp.weight,
      };
    }
  }

  return {
    raw: parentRaw,
    evaluatedWeight: parentRaw != null ? comp.weight : 0,
  };
}

export function getComponentRawValue(
  marks: Partial<Marks>,
  comp: SubjectComponent
): number | null {
  return inspectComponentState(marks, comp).raw;
}

export function getComponentScaledValue(
  marks: Partial<Marks>,
  comp: SubjectComponent
): number | null {
  const { raw } = inspectComponentState(marks, comp);
  if (raw == null || comp.maxRaw <= 0) return null;
  const clamped = Math.max(0, Math.min(raw, comp.maxRaw));
  if (comp.weight === comp.maxRaw) return clamped;
  return clamped * (comp.weight / comp.maxRaw);
}

function clampLegacy(val: number | null | undefined, max: number): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  return Math.max(0, Math.min(val, max));
}

export function computeGrade(
  marks: Partial<Marks>,
  splitUp?: SubjectComponent[]
): GradeBreakdown {
  if (!Array.isArray(splitUp)) {
    const cia1Val = clampLegacy(marks.cia1, MAX.cia1);
    const cia2Val = clampLegacy(marks.cia2, MAX.cia2);
    const cia3Val = clampLegacy(marks.cia3, MAX.cia3);
    const endSemVal = clampLegacy(marks.end_sem, MAX.end_sem_raw);

    let mcqCount = 0;
    let mcqSum = 0;
    for (const field of MCQ_FIELDS) {
      const clampedMcq = clampLegacy(marks[field], MAX.class_participation);
      if (clampedMcq != null) {
        mcqCount++;
        mcqSum += clampedMcq / 5;
      }
    }

    const cpVal =
      mcqCount > 0
        ? Math.min(Number(mcqSum.toFixed(1)), MAX.class_participation)
        : clampLegacy(marks.class_participation, MAX.class_participation);

    let internalEvaluatedMax = 0;
    let endEvaluatedMax = 0;
    if (cia1Val != null) internalEvaluatedMax += MAX.cia1;
    if (cia2Val != null) internalEvaluatedMax += MAX.cia2;
    if (mcqCount > 0) {
      internalEvaluatedMax += (mcqCount / 5) * MAX.class_participation;
    } else if (cpVal != null) {
      internalEvaluatedMax += MAX.class_participation;
    }
    if (cia3Val != null) internalEvaluatedMax += MAX.cia3;
    if (endSemVal != null) endEvaluatedMax += MAX.end_sem_scaled;
    const evaluatedMax = internalEvaluatedMax + endEvaluatedMax;

    const internalTotal = (cia1Val ?? 0) + (cia2Val ?? 0) + (cpVal ?? 0) + (cia3Val ?? 0);
    const endSemScaled = scaleEndSem(endSemVal);
    const grandTotal = internalTotal + endSemScaled;

    return {
      internalTotal,
      endSemScaled,
      grandTotal,
      percentage: (grandTotal / MAX.grand_total) * 100,
      evaluatedMax,
      totalMax: MAX.grand_total,
      internalMax: MAX.internal_total,
      endMax: MAX.end_sem_scaled,
      internalEvaluatedMax,
      endEvaluatedMax,
    };
  }

  let internalTotal = 0;
  let endSemScaled = 0;
  let evaluatedMax = 0;
  let internalEvaluatedMax = 0;
  let endEvaluatedMax = 0;
  let totalMax = 0;
  let internalMax = 0;
  let endMax = 0;

  for (const comp of splitUp) {
    const weight = Number.isFinite(comp.weight) && comp.weight >= 0 ? comp.weight : 0;
    const maxRaw = Number.isFinite(comp.maxRaw) && comp.maxRaw > 0 ? comp.maxRaw : 0;
    totalMax += weight;
    if (comp.group === "internal") internalMax += weight;
    else endMax += weight;

    const { raw, evaluatedWeight } = inspectComponentState(marks, comp);
    evaluatedMax += evaluatedWeight;
    if (comp.group === "internal") internalEvaluatedMax += evaluatedWeight;
    else endEvaluatedMax += evaluatedWeight;

    if (raw != null && maxRaw > 0) {
      const clamped = Math.max(0, Math.min(raw, maxRaw));
      const scaled = weight === maxRaw ? clamped : clamped * (weight / maxRaw);
      if (comp.group === "internal") internalTotal += scaled;
      else endSemScaled += scaled;
    }
  }

  const grandTotal = internalTotal + endSemScaled;
  const percentage = totalMax > 0 ? (grandTotal / totalMax) * 100 : 0;

  return {
    internalTotal,
    endSemScaled,
    grandTotal,
    percentage,
    evaluatedMax,
    totalMax,
    internalMax,
    endMax,
    internalEvaluatedMax,
    endEvaluatedMax,
  };
}

export function hasEnteredMarks(
  marks: Partial<Marks> | undefined,
  splitUp?: SubjectComponent[]
): boolean;
export function hasEnteredMarks(
  marks: Partial<Marks> | undefined,
  index: number,
  array: Partial<Marks>[]
): boolean;
export function hasEnteredMarks(
  marks: Partial<Marks> | undefined,
  splitUpOrIndex?: SubjectComponent[] | number
): boolean {
  if (!marks) return false;

  if (Array.isArray(splitUpOrIndex)) {
    for (const comp of splitUpOrIndex) {
      if (readRawFieldValue(marks, comp.key) != null) {
        return true;
      }
      if (comp.subItems && comp.subItems.count > 0) {
        for (const sk of getSubItemKeys(comp)) {
          if (readRawFieldValue(marks, sk) != null) {
            return true;
          }
        }
      }
    }
    return false;
  }

  if (
    marks.cia1 != null ||
    marks.cia2 != null ||
    marks.class_participation != null ||
    marks.cia3 != null ||
    marks.end_sem != null ||
    marks.mcq1 != null ||
    marks.mcq2 != null ||
    marks.mcq3 != null ||
    marks.mcq4 != null ||
    marks.mcq5 != null
  ) {
    return true;
  }

  if (marks.custom_marks && typeof marks.custom_marks === "object") {
    for (const val of Object.values(marks.custom_marks)) {
      if (typeof val === "number" && Number.isFinite(val)) {
        return true;
      }
    }
  }

  return false;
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

export interface TargetScoreResult {
  targetPct: number;
  targetPoints: number;
  remainingMax: number;
  neededPoints: number;
  neededPctOfRemaining: number | null;
  maxPossibleTotal: number;
  maxPossiblePct: number;
  status: "achieved" | "achievable" | "impossible" | "no_remaining";
}

/**
 * Computes how many marks are needed across un-evaluated weight to hit targetPct.
 */
export function computeTargetScore(
  grade: GradeBreakdown,
  targetPct: number
): TargetScoreResult {
  const safePct = Number.isFinite(targetPct) ? Math.max(0, Math.min(targetPct, 100)) : 75;
  const totalMax = grade.totalMax > 0 ? grade.totalMax : 0;
  const evaluatedMax = Math.max(0, Math.min(grade.evaluatedMax, totalMax));
  const remainingMax = Math.max(0, totalMax - evaluatedMax);
  const grandTotal = Math.max(0, grade.grandTotal);
  const targetPoints = (safePct / 100) * totalMax;
  const neededPoints = Math.max(0, targetPoints - grandTotal);
  const maxPossibleTotal = Math.min(totalMax, grandTotal + remainingMax);
  const maxPossiblePct = totalMax > 0 ? (maxPossibleTotal / totalMax) * 100 : 0;

  if (totalMax > 0 && grandTotal >= targetPoints - 1e-6) {
    return {
      targetPct: safePct,
      targetPoints,
      remainingMax,
      neededPoints: 0,
      neededPctOfRemaining: 0,
      maxPossibleTotal,
      maxPossiblePct,
      status: "achieved",
    };
  }
  if (remainingMax <= 1e-6) {
    return {
      targetPct: safePct,
      targetPoints,
      remainingMax: 0,
      neededPoints,
      neededPctOfRemaining: null,
      maxPossibleTotal,
      maxPossiblePct,
      status: "no_remaining",
    };
  }
  if (neededPoints > remainingMax + 1e-6) {
    return {
      targetPct: safePct,
      targetPoints,
      remainingMax,
      neededPoints,
      neededPctOfRemaining: null,
      maxPossibleTotal,
      maxPossiblePct,
      status: "impossible",
    };
  }
  return {
    targetPct: safePct,
    targetPoints,
    remainingMax,
    neededPoints,
    neededPctOfRemaining: (neededPoints / remainingMax) * 100,
    maxPossibleTotal,
    maxPossiblePct,
    status: "achievable",
  };
}

export interface SubjectGoalRow {
  subject: Subject;
  grade: GradeBreakdown;
  target: TargetScoreResult;
}

export interface TrimesterGoalSummary {
  rows: SubjectGoalRow[];
  totalEarned: number;
  totalEvaluated: number;
  totalMax: number;
  remainingMax: number;
  overallTarget: TargetScoreResult;
  achievedCount: number;
  achievableCount: number;
  impossibleCount: number;
  completedCount: number;
}

function isSafeOverrideKey(key: string): boolean {
  return Boolean(key) && key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

/**
 * Merges saved marks with non-destructive What-If draft overrides.
 * Never mutates caller state. When a parent component with sub-items
 * (e.g. MCQ class_participation) is overridden directly, clears those
 * sub-item keys on the merged clone so computeGrade uses the override.
 */
export function mergeWhatIfMarks(
  saved: Partial<Marks>,
  overrides: Record<string, number | null>,
  splitUp: SubjectComponent[]
): Partial<Marks> {
  const keys = Object.keys(overrides);
  if (keys.length === 0) return saved;

  const merged: Partial<Marks> = {
    ...saved,
    custom_marks: saved.custom_marks ? { ...saved.custom_marks } : {},
  };
  const custom = merged.custom_marks as Record<string, number | null>;

  const setKey = (key: string, val: number | null) => {
    if (!isSafeOverrideKey(key)) return;
    if (
      LEGACY_MARK_KEYS.has(key) ||
      (MCQ_FIELDS as readonly string[]).includes(key)
    ) {
      (merged as Record<string, number | null>)[key] = val;
    } else {
      custom[key] = val;
    }
  };

  const overrideSet = new Set(keys);
  for (const key of keys) {
    setKey(key, overrides[key]);
  }

  for (const comp of splitUp) {
    if (!comp.subItems || comp.subItems.count <= 0) continue;
    if (!overrideSet.has(comp.key)) continue;
    const subKeys = getSubItemKeys(comp);
    const hasSubOverride = subKeys.some((sk) => overrideSet.has(sk));
    if (!hasSubOverride) {
      for (const sk of subKeys) {
        setKey(sk, null);
      }
    }
  }

  return merged;
}

/**
 * Computes per-subject and aggregate trimester target requirements.
 */
export function computeTrimesterGoalSummary(
  subjects: Subject[],
  marks: Record<string, Partial<Marks>>,
  targetPct: number
): TrimesterGoalSummary {
  const rows: SubjectGoalRow[] = [];
  let totalEarned = 0;
  let totalEvaluated = 0;
  let totalMax = 0;
  let achievedCount = 0;
  let achievableCount = 0;
  let impossibleCount = 0;
  let completedCount = 0;

  for (const subject of subjects) {
    const splitUp =
      Array.isArray(subject.split_up) && subject.split_up.length > 0
        ? subject.split_up
        : getDefaultSplitUp(subject.code);
    const m = marks[subject.code] ?? {};
    const grade = computeGrade(m, splitUp);
    const target = computeTargetScore(grade, targetPct);

    rows.push({ subject, grade, target });
    totalEarned += grade.grandTotal;
    totalEvaluated += grade.evaluatedMax;
    totalMax += grade.totalMax;

    if (target.status === "achieved") {
      achievedCount++;
      if (target.remainingMax <= 1e-6) completedCount++;
    } else if (target.status === "achievable") {
      achievableCount++;
    } else if (target.status === "impossible") {
      impossibleCount++;
    } else {
      completedCount++;
    }
  }

  const remainingMax = Math.max(0, totalMax - totalEvaluated);
  const aggregateGrade: GradeBreakdown = {
    internalTotal: totalEarned,
    endSemScaled: 0,
    grandTotal: totalEarned,
    percentage: totalMax > 0 ? (totalEarned / totalMax) * 100 : 0,
    evaluatedMax: totalEvaluated,
    totalMax,
    internalMax: totalMax,
    endMax: 0,
    internalEvaluatedMax: totalEvaluated,
    endEvaluatedMax: 0,
  };
  const overallTarget = computeTargetScore(aggregateGrade, targetPct);

  return {
    rows,
    totalEarned,
    totalEvaluated,
    totalMax,
    remainingMax,
    overallTarget,
    achievedCount,
    achievableCount,
    impossibleCount,
    completedCount,
  };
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
