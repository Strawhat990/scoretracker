import { describe, expect, it } from "vitest";
import {
  COMPS,
  computeComponentAnalytics,
  computeOverviewAnalytics,
  fmt,
} from "@/lib/analytics";
import { Marks, Subject } from "@/types";

const SUBJECTS: Subject[] = [
  { code: "MBA131", short_name: "A/C", full_name: "Financial Accounting", sort_order: 1, trimester: 1 },
  { code: "MBA132", short_name: "ME", full_name: "Managerial Economics", sort_order: 2, trimester: 1 },
  { code: "MBA133", short_name: "MM", full_name: "Marketing Management", sort_order: 3, trimester: 1 },
  { code: "MBA134", short_name: "SFB", full_name: "Statistics for Business", sort_order: 4, trimester: 1 },
  { code: "MBA135", short_name: "OB", full_name: "Organizational Behaviour", sort_order: 5, trimester: 1 },
  { code: "MBA136", short_name: "MDBS", full_name: "Managerial Decision Making", sort_order: 6, trimester: 1 },
];

const SAMPLE_MARKS: Record<string, Partial<Marks>> = {
  MBA131: { cia1: 11, cia2: 20, class_participation: 10, cia3: 12 },
  MBA132: { cia1: 14, cia2: 20, class_participation: 12, cia3: 12 },
  MBA133: { cia1: 11, cia2: 19, class_participation: 13, cia3: 12 },
  MBA134: { cia1: 13, cia2: 11, class_participation: 13, cia3: 11 },
  MBA135: { cia1: 11, cia2: 19, class_participation: 12, cia3: 12 },
  MBA136: { cia1: 11, cia2: 20, class_participation: 12, cia3: 13 },
};

describe("computeComponentAnalytics", () => {
  it("computes per-subject totals, overall avg, extremes, and individual avgs in multi-component mode", () => {
    const internals = COMPS.filter((c) => c.key !== "end_sem");
    const res = computeComponentAnalytics(SUBJECTS, SAMPLE_MARKS, internals);

    expect(res.selectedMax).toBe(70);
    expect(res.hasComponentMarks).toBe(true);
    expect(res.singleStats).toBeNull();

    expect(res.multiData.map((r) => ({ subject: r.subject, total: r.__total }))).toEqual([
      { subject: "A/C", total: 53 },
      { subject: "ME", total: 58 },
      { subject: "MM", total: 55 },
      { subject: "SFB", total: 48 },
      { subject: "OB", total: 54 },
      { subject: "MDBS", total: 56 },
    ]);

    expect(res.compAvgs.map((a) => fmt(a.avg))).toEqual(["11.8", "18.2", "12", "12"]);

    expect(res.multiStats).not.toBeNull();
    expect(res.multiStats!.avg).toBe(54);
    expect(res.multiStats!.max).toBe(70);
    expect(res.multiStats!.pct).toBeCloseTo((54 / 70) * 100, 4);
    expect(res.multiStats!.best).toMatchObject({ subject: "ME", score: 58 });
    expect(res.multiStats!.worst).toMatchObject({ subject: "SFB", score: 48 });
    expect(res.multiStats!.evaluatedCount).toBe(6);
    expect(res.multiStats!.partialCount).toBe(0);
  });

  it("handles partial and unentered subjects cleanly without polluting averages", () => {
    const pair = COMPS.filter((c) => c.key === "cia1" || c.key === "end_sem");
    const partialSubjects = SUBJECTS.slice(0, 3);
    const partialMarks: Record<string, Partial<Marks>> = {
      MBA131: { cia1: 12, end_sem: 24 }, // 36 / 45
      MBA132: { cia1: 12, end_sem: null }, // 12 / 15 entered (partial of 45)
      MBA133: { cia1: null, end_sem: null }, // unentered
    };

    const res = computeComponentAnalytics(partialSubjects, partialMarks, pair);

    expect(res.selectedMax).toBe(45);
    expect(res.multiData[0].__total).toBe(36);
    expect(res.multiData[0].__enteredMax).toBe(45);

    expect(res.multiData[1].__total).toBe(12);
    expect(res.multiData[1].__enteredMax).toBe(15);
    expect(res.multiData[1].__enteredPct).toBe(80);

    expect(res.multiData[2].__total).toBeNull();
    expect(res.multiData[2].__enteredMax).toBe(0);

    expect(res.multiStats).not.toBeNull();
    expect(res.multiStats!.evaluatedCount).toBe(2);
    expect(res.multiStats!.partialCount).toBe(1);
    expect(res.multiStats!.avg).toBe(24);
    expect(res.multiStats!.best).toMatchObject({ subject: "A/C", score: 36 });
    expect(res.multiStats!.worst).toMatchObject({ subject: "ME", score: 12 });
  });

  it("computes single-component stats including notEntered count", () => {
    const cia1 = COMPS.filter((c) => c.key === "cia1");
    const subsetMarks: Record<string, Partial<Marks>> = {
      MBA131: { cia1: 10 },
      MBA132: { cia1: 14 },
    };

    const res = computeComponentAnalytics(SUBJECTS.slice(0, 3), subsetMarks, cia1);

    expect(res.multiStats).toBeNull();
    expect(res.singleStats).not.toBeNull();
    expect(res.singleStats!.avg).toBe(12);
    expect(res.singleStats!.max).toBe(15);
    expect(res.singleStats!.notEntered).toBe(1);
    expect(res.singleStats!.best).toMatchObject({ subject: "ME", score: 14 });
    expect(res.singleStats!.worst).toMatchObject({ subject: "A/C", score: 10 });
  });
});

describe("computeOverviewAnalytics", () => {
  it("computes overview stats with exact best/worst scores and excludes unentered subjects", () => {
    const res = computeOverviewAnalytics(SUBJECTS.slice(0, 3), {
      MBA131: { cia1: 10, cia2: 20, class_participation: 10, cia3: 10, end_sem: 20 }, // 70
      MBA132: { cia1: 15, cia2: 25, class_participation: 15, cia3: 15, end_sem: 20 }, // 90
      MBA133: {},
    });

    expect(res.hasOverviewMarks).toBe(true);
    expect(res.overviewStats).not.toBeNull();
    expect(res.overviewStats!.avg).toBe(80);
    expect(res.overviewStats!.max).toBe(100);
    expect(res.overviewStats!.evaluatedCount).toBe(2);
    expect(res.overviewStats!.best).toMatchObject({ subject: "ME", score: 90, pct: 90 });
    expect(res.overviewStats!.worst).toMatchObject({ subject: "A/C", score: 70, pct: 70 });
  });

  it("formats numbers cleanly with fmt", () => {
    expect(fmt(null)).toBe("—");
    expect(fmt(undefined)).toBe("—");
    expect(fmt(Number.NaN)).toBe("—");
    expect(fmt(12)).toBe("12");
    expect(fmt(11.833)).toBe("11.8");
    expect(fmt(12.04)).toBe("12");
  });
});
