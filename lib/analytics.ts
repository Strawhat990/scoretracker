import { Marks, Subject, SubjectComponent } from "@/types";
import {
  computeGrade,
  getComponentScaledValue,
  getDefaultSplitUp,
  MAX,
  scaleEndSem,
} from "@/lib/grading";
import { isSafeRecordKey } from "@/lib/device";
import { getSubjectColor, isValidHexColor } from "@/lib/subjectColors";

export type CompKey = "cia1" | "cia2" | "class_participation" | "cia3" | "end_sem";

export interface CompDef {
  key: CompKey;
  label: string;
  shortLabel: string;
  max: number;
  color: string;
}

export interface DynamicCompDef {
  key: string;
  label: string;
  shortLabel: string;
  max: number;
  color: string;
  group: "internal" | "end";
  hasMixedMax?: boolean;
  subjectCount?: number;
}

export interface AnalyticsStackKey {
  key: string;
  compKey: string;
  label: string;
  color: string;
}

const COMP_COLOR_PALETTE = [
  "#9B6BFF",
  "#3B48F6",
  "#00C8FF",
  "#2DD4A3",
  "#6E6E76",
  "#C084FC",
  "#6366F1",
  "#FBBF24",
] as const;

export const COMPS: CompDef[] = [
  { key: "cia1", label: "CIA 1", shortLabel: "CIA1", max: MAX.cia1, color: "#9B6BFF" },
  { key: "cia2", label: "CIA 2", shortLabel: "CIA2", max: MAX.cia2, color: "#3B48F6" },
  { key: "class_participation", label: "Class Part", shortLabel: "CP", max: MAX.class_participation, color: "#00C8FF" },
  { key: "cia3", label: "CIA 3", shortLabel: "CIA3", max: MAX.cia3, color: "#2DD4A3" },
  { key: "end_sem", label: "End Sem", shortLabel: "END", max: MAX.end_sem_scaled, color: "#6E6E76" },
];

export const STACK_KEYS = [
  { key: "cia1", label: "CIA1", color: "#9B6BFF" },
  { key: "cia2", label: "CIA2", color: "#3B48F6" },
  { key: "cp", label: "CP", color: "#00C8FF" },
  { key: "cia3", label: "CIA3", color: "#2DD4A3" },
  { key: "end", label: "END", color: "#6E6E76" },
] as const;

const LEGACY_COMP_COLORS: Record<string, string> = {
  cia1: "#9B6BFF",
  cia2: "#3B48F6",
  class_participation: "#00C8FF",
  cia3: "#2DD4A3",
  end_sem: "#6E6E76",
};

export function toStackKey(compKey: string): string {
  if (compKey === "class_participation") return "cp";
  if (compKey === "end_sem") return "end";
  if (compKey === "cp") return "comp_cp";
  if (compKey === "end") return "comp_end";
  if (compKey === "subject") return "comp_subject";
  return compKey;
}

function getEffectiveSplitUp(s: Subject): SubjectComponent[] {
  return Array.isArray(s.split_up) && s.split_up.length > 0
    ? s.split_up
    : getDefaultSplitUp(s.code);
}

/**
 * Derives an ordered, deduplicated component list across all subjects in a trimester
 * (internals first, then end-sem), flagging differing weights across subjects.
 */
export function getTrimesterComponents(subjects: Subject[]): DynamicCompDef[] {
  if (subjects.length === 0) {
    return COMPS.map((c) => ({
      ...c,
      group: c.key === "end_sem" ? "end" : "internal",
      hasMixedMax: false,
      subjectCount: 0,
    }));
  }

  const map = new Map<
    string,
    {
      def: DynamicCompDef;
      weights: Set<number>;
      subjectCount: number;
    }
  >();

  let colorIdx = 0;
  for (const s of subjects) {
    const split = getEffectiveSplitUp(s);
    const seenInSubject = new Set<string>();
    for (const comp of split) {
      if (seenInSubject.has(comp.key)) continue;
      seenInSubject.add(comp.key);

      const existing = map.get(comp.key);
      if (existing) {
        existing.weights.add(comp.weight);
        existing.subjectCount++;
        if (comp.weight > existing.def.max) {
          existing.def.max = comp.weight;
        }
      } else {
        const fallbackColor =
          LEGACY_COMP_COLORS[comp.key] ??
          COMP_COLOR_PALETTE[colorIdx++ % COMP_COLOR_PALETTE.length];
        map.set(comp.key, {
          def: {
            key: comp.key,
            label: comp.label,
            shortLabel: comp.shortLabel,
            max: comp.weight,
            color: comp.color && isValidHexColor(comp.color) ? comp.color.trim() : fallbackColor,
            group: comp.group,
          },
          weights: new Set([comp.weight]),
          subjectCount: 1,
        });
      }
    }
  }

  const internals: DynamicCompDef[] = [];
  const ends: DynamicCompDef[] = [];
  for (const entry of map.values()) {
    const item: DynamicCompDef = {
      ...entry.def,
      hasMixedMax: entry.weights.size > 1,
      subjectCount: entry.subjectCount,
    };
    if (item.group === "end") ends.push(item);
    else internals.push(item);
  }
  return [...internals, ...ends];
}

export interface SubjectExtreme {
  subject: string;
  fullName: string;
  score: number;
  pct: number;
}

export interface SummaryStats {
  avg: number;
  max: number;
  pct: number;
  best: SubjectExtreme;
  worst: SubjectExtreme;
  evaluatedCount: number;
  notEntered?: number;
  partialCount?: number;
  isNormalized?: boolean;
}

export interface OverviewRow {
  subject: string;
  full_name: string;
  percentage: number;
  hasMarks: boolean;
  color: string;
  code?: string;
  grandTotal?: number;
  totalMax?: number;
}

export interface StackedRow {
  subject: string;
  cia1: number;
  cia2: number;
  cp: number;
  cia3: number;
  end: number;
  [key: string]: string | number;
}

export interface OverviewAnalytics {
  overviewData: OverviewRow[];
  stackedData: StackedRow[];
  overviewStats: SummaryStats | null;
  hasOverviewMarks: boolean;
  stackComponents: AnalyticsStackKey[];
  isNormalized: boolean;
  uniformTotalMax: number | null;
}

export interface CompAvg {
  key: string;
  avg: number | null;
  pct: number | null;
  notEntered: number;
  applicableCount?: number;
  hasMixedMax?: boolean;
}

export interface MultiSubjectRow {
  subject: string;
  full_name: string;
  code: string;
  color: string;
  cia1?: number | null;
  cia2?: number | null;
  class_participation?: number | null;
  cia3?: number | null;
  end_sem?: number | null;
  __total: number | null;
  __enteredMax: number;
  __selectedMax: number;
  __pct: number | null;
  __enteredPct: number | null;
  __compValues?: Record<string, number | null>;
  __compMaxes?: Record<string, number>;
  __normalizedPct?: number | null;
}

export interface ComponentAnalytics {
  multiData: MultiSubjectRow[];
  compAvgs: CompAvg[];
  singleStats: SummaryStats | null;
  multiStats: SummaryStats | null;
  selectedMax: number;
  hasComponentMarks: boolean;
  isNormalized?: boolean;
}

export function getRaw(m: Partial<Marks>, key: CompKey): number | null {
  if (key === "end_sem") return m.end_sem != null ? scaleEndSem(m.end_sem) : null;
  return m[key] ?? null;
}

export function getComponentAnalyticsValue(
  row: MultiSubjectRow,
  compKey: string
): number | null {
  if (row.__compValues && Object.prototype.hasOwnProperty.call(row.__compValues, compKey)) {
    return row.__compValues[compKey] ?? null;
  }
  if (
    compKey === "cia1" ||
    compKey === "cia2" ||
    compKey === "class_participation" ||
    compKey === "cia3" ||
    compKey === "end_sem"
  ) {
    return row[compKey] ?? null;
  }
  return null;
}

export function fmt(n: number | null | undefined, d = 1): string {
  if (n == null || Number.isNaN(n)) return "—";
  const rounded = Number(n.toFixed(d));
  return rounded % 1 === 0 ? String(rounded) : rounded.toFixed(d);
}

export function computeOverviewAnalytics(
  subjects: Subject[],
  marks: Record<string, Partial<Marks>>
): OverviewAnalytics {
  const overviewData: OverviewRow[] = [];
  const stackedData: StackedRow[] = [];

  const trimesterComps = getTrimesterComponents(subjects);
  const usedStackKeys = new Set<string>(["subject"]);
  const stackKeyByCompKey = new Map<string, string>();
  const stackComponents: AnalyticsStackKey[] = trimesterComps.map((c) => {
    const base = toStackKey(c.key);
    let uniqueKey = base;
    if (usedStackKeys.has(uniqueKey)) {
      let suffix = 2;
      while (usedStackKeys.has(`${base}_${suffix}`)) {
        suffix++;
      }
      uniqueKey = `${base}_${suffix}`;
    }
    usedStackKeys.add(uniqueKey);
    stackKeyByCompKey.set(c.key, uniqueKey);
    return {
      key: uniqueKey,
      compKey: c.key,
      label: c.shortLabel,
      color: c.color,
    };
  });

  const subjectGrades = subjects.map((s) => {
    const m =
      isSafeRecordKey(s.code) && Object.prototype.hasOwnProperty.call(marks, s.code)
        ? marks[s.code] ?? {}
        : {};
    const splitUp =
      Array.isArray(s.split_up) && s.split_up.length > 0 ? s.split_up : undefined;
    const grade = computeGrade(m, splitUp);
    return { s, m, splitUp: splitUp ?? getDefaultSplitUp(s.code), grade };
  });

  const totalMaxSet = new Set<number>();
  for (const item of subjectGrades) {
    totalMaxSet.add(item.grade.totalMax);
  }
  const uniformTotalMax =
    subjects.length === 0
      ? MAX.grand_total
      : totalMaxSet.size === 1
        ? [...totalMaxSet][0]
        : null;
  const isNormalized = subjects.length > 0 && uniformTotalMax === null;

  let count = 0;
  let pctSum = 0;
  let rawSum = 0;
  let best: OverviewRow | null = null;
  let worst: OverviewRow | null = null;

  for (const { s, m, splitUp, grade } of subjectGrades) {
    const hasMarks = grade.evaluatedMax > 0;
    const pct = Number(grade.percentage.toFixed(1));
    const grandTotalRounded = Number(grade.grandTotal.toFixed(1));
    const row: OverviewRow = {
      subject: s.short_name,
      full_name: s.full_name,
      percentage: pct,
      hasMarks,
      color: getSubjectColor(s.code, s.color_hex).accent,
      code: s.code,
      grandTotal: grandTotalRounded,
      totalMax: grade.totalMax,
    };
    overviewData.push(row);

    const stackedRow: StackedRow = {
      subject: s.short_name,
      cia1: 0,
      cia2: 0,
      cp: 0,
      cia3: 0,
      end: 0,
    };
    for (const sk of stackComponents) {
      if (isSafeRecordKey(sk.key)) {
        stackedRow[sk.key] = 0;
      }
    }
    for (const comp of splitUp) {
      const scaled = getComponentScaledValue(m, comp) ?? 0;
      const value = isNormalized
        ? grade.totalMax > 0
          ? Number(((scaled / grade.totalMax) * 100).toFixed(2))
          : 0
        : Number(scaled.toFixed(2));
      const stackKey = stackKeyByCompKey.get(comp.key) ?? toStackKey(comp.key);
      if (isSafeRecordKey(stackKey)) {
        stackedRow[stackKey] = value;
      }
    }
    stackedData.push(stackedRow);

    if (hasMarks) {
      count++;
      pctSum += pct;
      rawSum += grandTotalRounded;
      if (!best || pct > best.percentage) best = row;
      if (!worst || pct < worst.percentage) worst = row;
    }
  }

  const avgPct = count > 0 ? pctSum / count : 0;
  const useRawStats = !isNormalized && uniformTotalMax != null && uniformTotalMax > 0;
  const statsMax = useRawStats ? uniformTotalMax! : MAX.grand_total;
  const statsAvg = useRawStats && count > 0 ? rawSum / count : avgPct;
  const statsPct = useRawStats ? (statsAvg / statsMax) * 100 : avgPct;

  return {
    overviewData,
    stackedData,
    hasOverviewMarks: count > 0,
    stackComponents,
    isNormalized,
    uniformTotalMax,
    overviewStats:
      count > 0 && best && worst
        ? {
            avg: statsAvg,
            max: statsMax,
            pct: statsPct,
            isNormalized,
            best: {
              subject: best.subject,
              fullName: best.full_name,
              score: useRawStats ? (best.grandTotal ?? best.percentage) : best.percentage,
              pct: best.percentage,
            },
            worst: {
              subject: worst.subject,
              fullName: worst.full_name,
              score: useRawStats ? (worst.grandTotal ?? worst.percentage) : worst.percentage,
              pct: worst.percentage,
            },
            evaluatedCount: count,
          }
        : null,
  };
}

export function computeComponentAnalytics(
  subjects: Subject[],
  marks: Record<string, Partial<Marks>>,
  activeComps: (CompDef | DynamicCompDef)[]
): ComponentAnalytics {
  if (activeComps.length === 0) {
    return {
      multiData: [],
      compAvgs: [],
      singleStats: null,
      multiStats: null,
      selectedMax: 0,
      hasComponentMarks: false,
      isNormalized: false,
    };
  }

  const selectedMax = activeComps.reduce((sum, c) => sum + c.max, 0);
  const sums = new Array<number>(activeComps.length).fill(0);
  const pctSums = new Array<number>(activeComps.length).fill(0);
  const counts = new Array<number>(activeComps.length).fill(0);
  const applicableCounts = new Array<number>(activeComps.length).fill(0);
  const distinctWeights = activeComps.map(() => new Set<number>());
  const evaluatedSubjectMaxes = new Set<number>();
  const rows: MultiSubjectRow[] = [];

  let totalSum = 0;
  let totalPctSum = 0;
  let totalCount = 0;
  let partialCount = 0;
  let bestRow: MultiSubjectRow | null = null;
  let bestMetric = -Infinity;
  let worstRow: MultiSubjectRow | null = null;
  let worstMetric = Infinity;
  let anyData = false;

  for (const s of subjects) {
    const m =
      isSafeRecordKey(s.code) && Object.prototype.hasOwnProperty.call(marks, s.code)
        ? marks[s.code] ?? {}
        : {};
    const splitUp = getEffectiveSplitUp(s);
    const compMap = new Map<string, SubjectComponent>();
    for (const comp of splitUp) {
      compMap.set(comp.key, comp);
    }

    const compValues: Record<string, number | null> = {};
    const compMaxes: Record<string, number> = {};

    const row: MultiSubjectRow = {
      subject: s.short_name,
      full_name: s.full_name,
      code: s.code,
      color: getSubjectColor(s.code, s.color_hex).accent,
      __total: null,
      __enteredMax: 0,
      __selectedMax: 0,
      __pct: null,
      __enteredPct: null,
      __compValues: compValues,
      __compMaxes: compMaxes,
      __normalizedPct: null,
    };

    let rowSum = 0;
    let enteredCount = 0;
    let enteredMax = 0;
    let subjectSelectedMax = 0;

    for (let i = 0; i < activeComps.length; i++) {
      const c = activeComps[i];
      const subjectComp = compMap.get(c.key);

      if (!subjectComp) {
        if (isSafeRecordKey(c.key)) {
          compValues[c.key] = null;
        }
        if (
          c.key === "cia1" ||
          c.key === "cia2" ||
          c.key === "class_participation" ||
          c.key === "cia3" ||
          c.key === "end_sem"
        ) {
          row[c.key] = null;
        }
        continue;
      }

      applicableCounts[i]++;
      distinctWeights[i].add(subjectComp.weight);
      subjectSelectedMax += subjectComp.weight;
      if (isSafeRecordKey(c.key)) {
        compMaxes[c.key] = subjectComp.weight;
      }

      const v = getComponentScaledValue(m, subjectComp);
      if (isSafeRecordKey(c.key)) {
        compValues[c.key] = v;
      }
      if (
        c.key === "cia1" ||
        c.key === "cia2" ||
        c.key === "class_participation" ||
        c.key === "cia3" ||
        c.key === "end_sem"
      ) {
        row[c.key] = v;
      }

      if (v != null) {
        anyData = true;
        rowSum += v;
        enteredCount++;
        enteredMax += subjectComp.weight;
        sums[i] += v;
        counts[i]++;
        if (subjectComp.weight > 0) {
          pctSums[i] += (v / subjectComp.weight) * 100;
        }
      }
    }

    const total = enteredCount > 0 ? Number(rowSum.toFixed(2)) : null;
    row.__total = total;
    row.__enteredMax = enteredMax;
    row.__selectedMax = subjectSelectedMax;
    row.__pct = total != null && subjectSelectedMax > 0 ? (total / subjectSelectedMax) * 100 : null;
    row.__enteredPct = total != null && enteredMax > 0 ? (total / enteredMax) * 100 : null;
    row.__normalizedPct = row.__pct;
    rows.push(row);

    if (total != null) {
      evaluatedSubjectMaxes.add(subjectSelectedMax);
      totalSum += total;
      if (row.__pct != null) totalPctSum += row.__pct;
      totalCount++;
      if (enteredMax < subjectSelectedMax) partialCount++;
    }
  }

  const isNormalized = evaluatedSubjectMaxes.size > 1;
  const effectiveUniformMax =
    evaluatedSubjectMaxes.size === 1 ? [...evaluatedSubjectMaxes][0] : selectedMax;

  for (const row of rows) {
    if (row.__total == null) continue;
    const metric = isNormalized ? (row.__pct ?? 0) : row.__total;
    if (metric > bestMetric) {
      bestMetric = metric;
      bestRow = row;
    }
    if (metric < worstMetric) {
      worstMetric = metric;
      worstRow = row;
    }
  }

  const compAvgs: CompAvg[] = activeComps.map((c, i) => {
    const avg = counts[i] > 0 ? sums[i] / counts[i] : null;
    const hasMixedMax = distinctWeights[i].size > 1;
    const pct =
      counts[i] > 0
        ? hasMixedMax
          ? pctSums[i] / counts[i]
          : c.max > 0 && avg != null
            ? (avg / c.max) * 100
            : null
        : null;
    return {
      key: c.key,
      avg,
      pct,
      notEntered: applicableCounts[i] - counts[i],
      applicableCount: applicableCounts[i],
      hasMixedMax,
    };
  });

  const combinedStats: SummaryStats | null =
    totalCount > 0 && bestRow && worstRow && bestRow.__total != null && worstRow.__total != null
      ? isNormalized
        ? {
            avg: totalPctSum / totalCount,
            max: 100,
            pct: totalPctSum / totalCount,
            isNormalized: true,
            best: {
              subject: bestRow.subject,
              fullName: bestRow.full_name,
              score: bestRow.__pct ?? 0,
              pct: bestRow.__pct ?? 0,
            },
            worst: {
              subject: worstRow.subject,
              fullName: worstRow.full_name,
              score: worstRow.__pct ?? 0,
              pct: worstRow.__pct ?? 0,
            },
            evaluatedCount: totalCount,
            partialCount,
          }
        : {
            avg: totalSum / totalCount,
            max: effectiveUniformMax,
            pct:
              effectiveUniformMax > 0
                ? (totalSum / totalCount / effectiveUniformMax) * 100
                : 0,
            isNormalized: false,
            best: {
              subject: bestRow.subject,
              fullName: bestRow.full_name,
              score: bestRow.__total,
              pct: bestRow.__pct ?? 0,
            },
            worst: {
              subject: worstRow.subject,
              fullName: worstRow.full_name,
              score: worstRow.__total,
              pct: worstRow.__pct ?? 0,
            },
            evaluatedCount: totalCount,
            partialCount,
          }
      : null;

  const isSingle = activeComps.length === 1;
  const singleStats =
    isSingle && combinedStats ? { ...combinedStats, notEntered: compAvgs[0]?.notEntered ?? 0 } : null;
  const multiStats = !isSingle ? combinedStats : null;

  return {
    multiData: rows,
    compAvgs,
    singleStats,
    multiStats,
    selectedMax: effectiveUniformMax,
    hasComponentMarks: anyData,
    isNormalized,
  };
}

export interface BarChartRow extends MultiSubjectRow {
  __orig: MultiSubjectRow;
  [key: string]: unknown;
}

export function barTextColor(hex: string): string {
  const h = hex.replace("#", "");
  if (h.length !== 6) return "#ffffff";
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.42 ? "#0E1117" : "#FFFFFF";
}

export type TrimesterMetricMode = "total" | "evaluated";

export interface TrimesterComparisonRow {
  trimester: number;
  label: string;
  shortLabel: string;
  subjectCount: number;
  evaluatedSubjectCount: number;
  hasMarks: boolean;
  totalPct: number;
  evaluatedPct: number | null;
  activePct: number;
  internalTotalPct: number | null;
  internalEvaluatedPct: number | null;
  activeInternalPct: number | null;
  endTotalPct: number | null;
  endEvaluatedPct: number | null;
  activeEndPct: number | null;
  grandTotalSum: number;
  totalMaxSum: number;
  evaluatedMaxSum: number;
  coveragePct: number;
  isUniformTotal: boolean;
  uniformTotalMax: number | null;
  avgRawScore: number | null;
  deltaFromPrev: number | null;
  prevTrimester: number | null;
}

export interface TrimesterExtreme {
  trimester: number;
  label: string;
  shortLabel: string;
  pct: number;
  coveragePct: number;
  evaluatedSubjectCount: number;
  subjectCount: number;
}

export interface TrimesterComparisonSummary {
  avgPct: number;
  avgInternalPct: number | null;
  avgEndPct: number | null;
  best: TrimesterExtreme;
  worst: TrimesterExtreme;
  trendDelta: number | null;
  trendFromLabel: string | null;
  trendToLabel: string | null;
  evaluatedTrimesterCount: number;
  totalTrimesterCount: number;
  hasPartialCoverage: boolean;
}

export interface TrimesterComparisonAnalytics {
  rows: TrimesterComparisonRow[];
  summary: TrimesterComparisonSummary | null;
  mode: TrimesterMetricMode;
  hasAnyMarks: boolean;
  trimesterCount: number;
  canCompare: boolean;
}

/**
 * Computes overall performance comparison across trimesters (subject marks only;
 * extra marks such as Mentoring, AIM, and SCP are intentionally excluded).
 */
export function computeTrimesterComparison(
  allSubjects: Subject[],
  marks: Record<string, Partial<Marks>>,
  mode: TrimesterMetricMode = "total"
): TrimesterComparisonAnalytics {
  const byTrimester = new Map<number, Subject[]>();

  for (const s of allSubjects) {
    if (!s || s.is_archived) continue;
    if (!Number.isInteger(s.trimester) || s.trimester < 1) continue;
    const list = byTrimester.get(s.trimester);
    if (list) list.push(s);
    else byTrimester.set(s.trimester, [s]);
  }

  const trimesters = [...byTrimester.keys()].sort((a, b) => a - b);
  const rows: TrimesterComparisonRow[] = [];

  for (const trimester of trimesters) {
    const subjectsInT = byTrimester.get(trimester) ?? [];
    const totalMaxSet = new Set<number>();

    let grandTotalSum = 0;
    let totalMaxSum = 0;
    let evaluatedMaxSum = 0;

    let evaluatedSubjectCount = 0;
    let totalPctSum = 0;
    let evaluatedPctSum = 0;
    let rawScoreSum = 0;

    let internalTotalPctSum = 0;
    let internalTotalCount = 0;
    let internalEvalPctSum = 0;
    let internalEvalCount = 0;

    let endTotalPctSum = 0;
    let endTotalCount = 0;
    let endEvalPctSum = 0;
    let endEvalCount = 0;

    for (const s of subjectsInT) {
      const m =
        isSafeRecordKey(s.code) && Object.prototype.hasOwnProperty.call(marks, s.code)
          ? marks[s.code] ?? {}
          : {};
      const splitUp =
        Array.isArray(s.split_up) && s.split_up.length > 0 ? s.split_up : undefined;
      const grade = computeGrade(m, splitUp);

      totalMaxSet.add(grade.totalMax);
      grandTotalSum += grade.grandTotal;
      totalMaxSum += grade.totalMax;
      evaluatedMaxSum += grade.evaluatedMax;

      if (grade.evaluatedMax > 0) {
        evaluatedSubjectCount++;
        const subjectTotalPct =
          grade.totalMax > 0 ? (grade.grandTotal / grade.totalMax) * 100 : 0;
        const subjectEvalPct = (grade.grandTotal / grade.evaluatedMax) * 100;
        totalPctSum += subjectTotalPct;
        evaluatedPctSum += subjectEvalPct;
        rawScoreSum += grade.grandTotal;

        const internalEvalMax =
          grade.internalEvaluatedMax ?? Math.min(grade.evaluatedMax, grade.internalMax);
        const endEvalMax =
          grade.endEvaluatedMax ?? Math.max(0, grade.evaluatedMax - internalEvalMax);

        if (grade.internalMax > 0) {
          internalTotalPctSum += (grade.internalTotal / grade.internalMax) * 100;
          internalTotalCount++;
        }
        if (internalEvalMax > 0) {
          internalEvalPctSum += (grade.internalTotal / internalEvalMax) * 100;
          internalEvalCount++;
        }
        if (grade.endMax > 0) {
          endTotalPctSum += (grade.endSemScaled / grade.endMax) * 100;
          endTotalCount++;
        }
        if (endEvalMax > 0) {
          endEvalPctSum += (grade.endSemScaled / endEvalMax) * 100;
          endEvalCount++;
        }
      }
    }

    const hasMarks = evaluatedSubjectCount > 0;
    const isUniformTotal = subjectsInT.length > 0 && totalMaxSet.size === 1;
    const uniformTotalMax = isUniformTotal ? [...totalMaxSet][0] : null;
    const totalPct = hasMarks ? Number((totalPctSum / evaluatedSubjectCount).toFixed(1)) : 0;
    const evaluatedPct = hasMarks
      ? Number((evaluatedPctSum / evaluatedSubjectCount).toFixed(1))
      : null;
    const coveragePct =
      totalMaxSum > 0 ? Number(((evaluatedMaxSum / totalMaxSum) * 100).toFixed(1)) : 0;

    const internalTotalPct =
      internalTotalCount > 0
        ? Number((internalTotalPctSum / internalTotalCount).toFixed(1))
        : null;
    const internalEvaluatedPct =
      internalEvalCount > 0
        ? Number((internalEvalPctSum / internalEvalCount).toFixed(1))
        : null;

    const endTotalPct =
      endTotalCount > 0 ? Number((endTotalPctSum / endTotalCount).toFixed(1)) : null;
    const endEvaluatedPct =
      endEvalCount > 0 ? Number((endEvalPctSum / endEvalCount).toFixed(1)) : null;

    const activePct = mode === "evaluated" ? (evaluatedPct ?? 0) : totalPct;
    const activeInternalPct = mode === "evaluated" ? internalEvaluatedPct : internalTotalPct;
    const activeEndPct = mode === "evaluated" ? endEvaluatedPct : endTotalPct;

    rows.push({
      trimester,
      label: `Trimester ${trimester}`,
      shortLabel: `T${trimester}`,
      subjectCount: subjectsInT.length,
      evaluatedSubjectCount,
      hasMarks,
      totalPct,
      evaluatedPct,
      activePct,
      internalTotalPct,
      internalEvaluatedPct,
      activeInternalPct,
      endTotalPct,
      endEvaluatedPct,
      activeEndPct,
      grandTotalSum: Number(grandTotalSum.toFixed(1)),
      totalMaxSum: Number(totalMaxSum.toFixed(1)),
      evaluatedMaxSum: Number(evaluatedMaxSum.toFixed(1)),
      coveragePct,
      isUniformTotal,
      uniformTotalMax,
      avgRawScore:
        hasMarks && isUniformTotal
          ? Number((rawScoreSum / evaluatedSubjectCount).toFixed(1))
          : null,
      deltaFromPrev: null,
      prevTrimester: null,
    });
  }

  let prevEvaluated: TrimesterComparisonRow | null = null;
  let bestRow: TrimesterComparisonRow | null = null;
  let worstRow: TrimesterComparisonRow | null = null;
  let firstEvaluated: TrimesterComparisonRow | null = null;
  let lastEvaluated: TrimesterComparisonRow | null = null;

  let pctSum = 0;
  let evalTrimCount = 0;
  let internalSum = 0;
  let internalTrimCount = 0;
  let endSum = 0;
  let endTrimCount = 0;
  let hasPartialCoverage = false;

  for (const row of rows) {
    if (!row.hasMarks) continue;
    evalTrimCount++;
    pctSum += row.activePct;

    if (row.activeInternalPct != null) {
      internalSum += row.activeInternalPct;
      internalTrimCount++;
    }
    if (row.activeEndPct != null) {
      endSum += row.activeEndPct;
      endTrimCount++;
    }
    if (row.coveragePct < 99.95) {
      hasPartialCoverage = true;
    }

    if (prevEvaluated) {
      row.deltaFromPrev = Number((row.activePct - prevEvaluated.activePct).toFixed(1));
      row.prevTrimester = prevEvaluated.trimester;
    }
    prevEvaluated = row;

    if (!firstEvaluated) firstEvaluated = row;
    lastEvaluated = row;

    if (!bestRow || row.activePct > bestRow.activePct) bestRow = row;
    if (!worstRow || row.activePct < worstRow.activePct) worstRow = row;
  }

  const summary: TrimesterComparisonSummary | null =
    evalTrimCount > 0 && bestRow && worstRow
      ? {
          avgPct: Number((pctSum / evalTrimCount).toFixed(1)),
          avgInternalPct:
            internalTrimCount > 0 ? Number((internalSum / internalTrimCount).toFixed(1)) : null,
          avgEndPct: endTrimCount > 0 ? Number((endSum / endTrimCount).toFixed(1)) : null,
          best: {
            trimester: bestRow.trimester,
            label: bestRow.label,
            shortLabel: bestRow.shortLabel,
            pct: bestRow.activePct,
            coveragePct: bestRow.coveragePct,
            evaluatedSubjectCount: bestRow.evaluatedSubjectCount,
            subjectCount: bestRow.subjectCount,
          },
          worst: {
            trimester: worstRow.trimester,
            label: worstRow.label,
            shortLabel: worstRow.shortLabel,
            pct: worstRow.activePct,
            coveragePct: worstRow.coveragePct,
            evaluatedSubjectCount: worstRow.evaluatedSubjectCount,
            subjectCount: worstRow.subjectCount,
          },
          trendDelta:
            evalTrimCount >= 2 && firstEvaluated && lastEvaluated
              ? Number((lastEvaluated.activePct - firstEvaluated.activePct).toFixed(1))
              : null,
          trendFromLabel:
            evalTrimCount >= 2 && firstEvaluated ? firstEvaluated.shortLabel : null,
          trendToLabel: evalTrimCount >= 2 && lastEvaluated ? lastEvaluated.shortLabel : null,
          evaluatedTrimesterCount: evalTrimCount,
          totalTrimesterCount: rows.length,
          hasPartialCoverage,
        }
      : null;

  return {
    rows,
    summary,
    mode,
    hasAnyMarks: evalTrimCount > 0,
    trimesterCount: rows.length,
    canCompare: rows.length >= 2,
  };
}
