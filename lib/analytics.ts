import { Marks, Subject } from "@/types";
import { computeGrade, MAX, scaleEndSem } from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";

export type CompKey = "cia1" | "cia2" | "class_participation" | "cia3" | "end_sem";

export interface CompDef {
  key: CompKey;
  label: string;
  shortLabel: string;
  max: number;
  color: string;
}

export const COMPS: CompDef[] = [
  { key: "cia1", label: "CIA 1", shortLabel: "CIA1", max: MAX.cia1, color: "#A78BFA" },
  { key: "cia2", label: "CIA 2", shortLabel: "CIA2", max: MAX.cia2, color: "#34D399" },
  { key: "class_participation", label: "Class Part", shortLabel: "CP", max: MAX.class_participation, color: "#FBBF24" },
  { key: "cia3", label: "CIA 3", shortLabel: "CIA3", max: MAX.cia3, color: "#F87171" },
  { key: "end_sem", label: "End Sem", shortLabel: "END", max: MAX.end_sem_scaled, color: "#FB923C" },
];

export const STACK_KEYS = [
  { key: "cia1", label: "CIA1", color: "#A78BFA" },
  { key: "cia2", label: "CIA2", color: "#34D399" },
  { key: "cp", label: "CP", color: "#FBBF24" },
  { key: "cia3", label: "CIA3", color: "#F87171" },
  { key: "end", label: "END", color: "#FB923C" },
] as const;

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
}

export interface OverviewRow {
  subject: string;
  full_name: string;
  percentage: number;
  hasMarks: boolean;
  color: string;
}

export interface StackedRow {
  subject: string;
  cia1: number;
  cia2: number;
  cp: number;
  cia3: number;
  end: number;
}

export interface OverviewAnalytics {
  overviewData: OverviewRow[];
  stackedData: StackedRow[];
  overviewStats: SummaryStats | null;
  hasOverviewMarks: boolean;
}

export interface CompAvg {
  key: CompKey;
  avg: number | null;
  pct: number | null;
  notEntered: number;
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
}

export interface ComponentAnalytics {
  multiData: MultiSubjectRow[];
  compAvgs: CompAvg[];
  singleStats: SummaryStats | null;
  multiStats: SummaryStats | null;
  selectedMax: number;
  hasComponentMarks: boolean;
}

export function getRaw(m: Partial<Marks>, key: CompKey): number | null {
  if (key === "end_sem") return m.end_sem != null ? scaleEndSem(m.end_sem) : null;
  return m[key] ?? null;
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
  let count = 0;
  let sum = 0;
  let best: OverviewRow | null = null;
  let worst: OverviewRow | null = null;

  for (const s of subjects) {
    const m = marks[s.code] ?? {};
    const grade = computeGrade(m);
    const hasMarks = grade.evaluatedMax > 0;
    const pct = Number(grade.grandTotal.toFixed(1));
    const row: OverviewRow = {
      subject: s.short_name,
      full_name: s.full_name,
      percentage: pct,
      hasMarks,
      color: getSubjectColor(s.code).accent,
    };
    overviewData.push(row);
    stackedData.push({
      subject: s.short_name,
      cia1: m.cia1 ?? 0,
      cia2: m.cia2 ?? 0,
      cp: m.class_participation ?? 0,
      cia3: m.cia3 ?? 0,
      end: grade.endSemScaled,
    });
    if (hasMarks) {
      count++;
      sum += pct;
      if (!best || pct > best.percentage) best = row;
      if (!worst || pct < worst.percentage) worst = row;
    }
  }

  const avg = count > 0 ? sum / count : 0;

  return {
    overviewData,
    stackedData,
    hasOverviewMarks: count > 0,
    overviewStats:
      count > 0 && best && worst
        ? {
            avg,
            max: MAX.grand_total,
            pct: avg,
            best: {
              subject: best.subject,
              fullName: best.full_name,
              score: best.percentage,
              pct: best.percentage,
            },
            worst: {
              subject: worst.subject,
              fullName: worst.full_name,
              score: worst.percentage,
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
  activeComps: CompDef[]
): ComponentAnalytics {
  if (activeComps.length === 0) {
    return {
      multiData: [],
      compAvgs: [],
      singleStats: null,
      multiStats: null,
      selectedMax: 0,
      hasComponentMarks: false,
    };
  }

  const selectedMax = activeComps.reduce((sum, c) => sum + c.max, 0);
  const sums = new Array<number>(activeComps.length).fill(0);
  const counts = new Array<number>(activeComps.length).fill(0);
  const rows: MultiSubjectRow[] = [];

  let totalSum = 0;
  let totalCount = 0;
  let partialCount = 0;
  let bestRow: MultiSubjectRow | null = null;
  let bestVal = -Infinity;
  let worstRow: MultiSubjectRow | null = null;
  let worstVal = Infinity;
  let anyData = false;

  for (const s of subjects) {
    const m = marks[s.code] ?? {};
    const row: MultiSubjectRow = {
      subject: s.short_name,
      full_name: s.full_name,
      code: s.code,
      color: getSubjectColor(s.code).accent,
      __total: null,
      __enteredMax: 0,
      __selectedMax: selectedMax,
      __pct: null,
      __enteredPct: null,
    };

    let rowSum = 0;
    let enteredCount = 0;
    let enteredMax = 0;

    for (let i = 0; i < activeComps.length; i++) {
      const c = activeComps[i];
      const v = getRaw(m, c.key);
      row[c.key] = v;
      if (v != null) {
        anyData = true;
        rowSum += v;
        enteredCount++;
        enteredMax += c.max;
        sums[i] += v;
        counts[i]++;
      }
    }

    const total = enteredCount > 0 ? Number(rowSum.toFixed(2)) : null;
    row.__total = total;
    row.__enteredMax = enteredMax;
    row.__pct = total != null && selectedMax > 0 ? (total / selectedMax) * 100 : null;
    row.__enteredPct = total != null && enteredMax > 0 ? (total / enteredMax) * 100 : null;
    rows.push(row);

    if (total != null) {
      totalSum += total;
      totalCount++;
      if (enteredMax < selectedMax) partialCount++;
      if (total > bestVal) {
        bestVal = total;
        bestRow = row;
      }
      if (total < worstVal) {
        worstVal = total;
        worstRow = row;
      }
    }
  }

  const compAvgs: CompAvg[] = activeComps.map((c, i) => {
    const avg = counts[i] > 0 ? sums[i] / counts[i] : null;
    return {
      key: c.key,
      avg,
      pct: avg != null && c.max > 0 ? (avg / c.max) * 100 : null,
      notEntered: subjects.length - counts[i],
    };
  });

  const combinedStats: SummaryStats | null =
    totalCount > 0 && bestRow && worstRow && bestRow.__total != null && worstRow.__total != null
      ? {
          avg: totalSum / totalCount,
          max: selectedMax,
          pct: selectedMax > 0 ? (totalSum / totalCount / selectedMax) * 100 : 0,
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
    selectedMax,
    hasComponentMarks: anyData,
  };
}
