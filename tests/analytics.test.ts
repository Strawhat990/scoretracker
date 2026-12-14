import { describe, expect, it } from "vitest";
import {
  COMPS,
  computeComponentAnalytics,
  computeOverviewAnalytics,
  fmt,
  getComponentAnalyticsValue,
  getTrimesterComponents,
  toStackKey,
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

describe("heterogeneous split-up analytics", () => {
  const HETERO_SUBJECTS: Subject[] = [
    {
      code: "MBA101",
      short_name: "STD",
      full_name: "Standard 100",
      sort_order: 1,
      trimester: 1,
      color_hex: "#60A5FA",
      split_up: [
        { key: "cia1", label: "CIA 1", shortLabel: "CIA1", group: "internal", maxRaw: 15, weight: 15 },
        { key: "cia2", label: "CIA 2", shortLabel: "CIA2", group: "internal", maxRaw: 25, weight: 25 },
        { key: "end_sem", label: "End Sem", shortLabel: "END", group: "end", maxRaw: 60, weight: 60 },
      ],
    },
    {
      code: "MBA102",
      short_name: "LAB",
      full_name: "Lab Course 50",
      sort_order: 2,
      trimester: 1,
      color_hex: "#34D399",
      split_up: [
        { key: "cia1", label: "CIA 1", shortLabel: "CIA1", group: "internal", maxRaw: 20, weight: 20 },
        { key: "lab", label: "Lab", shortLabel: "LAB", group: "internal", maxRaw: 20, weight: 10 },
        { key: "end_sem", label: "End Sem", shortLabel: "END", group: "end", maxRaw: 40, weight: 20 },
      ],
    },
  ];

  const HETERO_MARKS: Record<string, Partial<Marks>> = {
    MBA101: { cia1: 12, cia2: 20, end_sem: 48 }, // 80 / 100 = 80%
    MBA102: { cia1: 18, end_sem: 36, custom_marks: { lab: 18 } }, // 18 + 9 + 18 = 45 / 50 = 90%
  };

  it("derives deduplicated trimester components ordered internals-then-end with hasMixedMax", () => {
    expect(getTrimesterComponents([])).toHaveLength(5);

    const comps = getTrimesterComponents(HETERO_SUBJECTS);
    expect(comps.map((c) => c.key)).toEqual(["cia1", "cia2", "lab", "end_sem"]);

    const cia1 = comps.find((c) => c.key === "cia1")!;
    expect(cia1).toMatchObject({ max: 20, group: "internal", hasMixedMax: true, subjectCount: 2 });

    const cia2 = comps.find((c) => c.key === "cia2")!;
    expect(cia2).toMatchObject({ max: 25, group: "internal", hasMixedMax: false, subjectCount: 1 });

    const lab = comps.find((c) => c.key === "lab")!;
    expect(lab).toMatchObject({ max: 10, group: "internal", hasMixedMax: false, subjectCount: 1 });

    const endSem = comps.find((c) => c.key === "end_sem")!;
    expect(endSem).toMatchObject({ max: 60, group: "end", hasMixedMax: true, subjectCount: 2 });
  });

  it("normalizes overview analytics when subjects have differing totalMax", () => {
    const res = computeOverviewAnalytics(HETERO_SUBJECTS, HETERO_MARKS);

    expect(res.isNormalized).toBe(true);
    expect(res.uniformTotalMax).toBeNull();
    expect(res.stackComponents.map((s) => s.compKey)).toEqual([
      "cia1",
      "cia2",
      "lab",
      "end_sem",
    ]);

    expect(res.overviewStats).not.toBeNull();
    expect(res.overviewStats!.isNormalized).toBe(true);
    expect(res.overviewStats!.max).toBe(100);
    expect(res.overviewStats!.avg).toBe(85);
    expect(res.overviewStats!.best).toMatchObject({ subject: "LAB", score: 90, pct: 90 });
    expect(res.overviewStats!.worst).toMatchObject({ subject: "STD", score: 80, pct: 80 });

    // Stacked bars normalized to % of subject totalMax
    expect(res.stackedData[0]).toMatchObject({ subject: "STD", cia1: 12, cia2: 20, lab: 0, end: 48 });
    expect(res.stackedData[1]).toMatchObject({ subject: "LAB", cia1: 36, cia2: 0, lab: 18, end: 36 });
  });

  it("populates __compValues, __compMaxes, and normalized stats in computeComponentAnalytics", () => {
    const comps = getTrimesterComponents(HETERO_SUBJECTS);
    const res = computeComponentAnalytics(HETERO_SUBJECTS, HETERO_MARKS, comps);

    expect(res.isNormalized).toBe(true);
    expect(res.multiStats).not.toBeNull();
    expect(res.multiStats!.isNormalized).toBe(true);
    expect(res.multiStats!.max).toBe(100);
    expect(res.multiStats!.best).toMatchObject({ subject: "LAB", pct: 90 });
    expect(res.multiStats!.worst).toMatchObject({ subject: "STD", pct: 80 });

    const stdRow = res.multiData[0];
    expect(stdRow.__compValues).toEqual({
      cia1: 12,
      cia2: 20,
      lab: null,
      end_sem: 48,
    });
    expect(stdRow.__compMaxes).toEqual({
      cia1: 15,
      cia2: 25,
      end_sem: 60,
    });
    expect(getComponentAnalyticsValue(stdRow, "lab")).toBeNull();
    expect(getComponentAnalyticsValue(stdRow, "cia1")).toBe(12);

    const labRow = res.multiData[1];
    expect(labRow.__compValues).toEqual({
      cia1: 18,
      cia2: null,
      lab: 9,
      end_sem: 18,
    });
    expect(labRow.__compMaxes).toEqual({
      cia1: 20,
      lab: 10,
      end_sem: 20,
    });
    expect(getComponentAnalyticsValue(labRow, "lab")).toBe(9);

    const cia1Avg = res.compAvgs.find((a) => a.key === "cia1")!;
    expect(cia1Avg.hasMixedMax).toBe(true);
    expect(cia1Avg.applicableCount).toBe(2);
    expect(cia1Avg.notEntered).toBe(0);
    expect(cia1Avg.avg).toBe(15);
    // (12/15*100 + 18/20*100) / 2 = (80 + 90) / 2 = 85
    expect(cia1Avg.pct).toBe(85);

    const labAvg = res.compAvgs.find((a) => a.key === "lab")!;
    expect(labAvg.applicableCount).toBe(1);
    expect(labAvg.notEntered).toBe(0);
    expect(labAvg.avg).toBe(9);
  });

  it("avoids stackKey collisions between legacy cp/end aliases and custom cp/end/subject keys", () => {
    expect(toStackKey("class_participation")).toBe("cp");
    expect(toStackKey("end_sem")).toBe("end");
    expect(toStackKey("cp")).toBe("comp_cp");
    expect(toStackKey("end")).toBe("comp_end");
    expect(toStackKey("subject")).toBe("comp_subject");
    expect(new Set([
      toStackKey("class_participation"),
      toStackKey("cp"),
      toStackKey("end_sem"),
      toStackKey("end"),
      toStackKey("subject"),
    ]).size).toBe(5);

    const collisionSubjects: Subject[] = [
      {
        code: "MBA201",
        short_name: "LEG",
        full_name: "Legacy Aliased",
        sort_order: 1,
        trimester: 1,
        split_up: [
          { key: "class_participation", label: "Class Part", shortLabel: "CP", group: "internal", maxRaw: 40, weight: 40 },
          { key: "end_sem", label: "End Sem", shortLabel: "END", group: "end", maxRaw: 60, weight: 60 },
        ],
      },
      {
        code: "MBA202",
        short_name: "CUST",
        full_name: "Custom Colliding Keys",
        sort_order: 2,
        trimester: 1,
        split_up: [
          { key: "cp", label: "Case Paper", shortLabel: "CASE", group: "internal", maxRaw: 30, weight: 30 },
          { key: "comp_cp", label: "Comp CP", shortLabel: "CCP", group: "internal", maxRaw: 20, weight: 20 },
          { key: "end", label: "End Viva", shortLabel: "VIVA", group: "end", maxRaw: 50, weight: 50 },
        ],
      },
    ];

    const res = computeOverviewAnalytics(collisionSubjects, {
      MBA201: { class_participation: 32, end_sem: 48 },
      MBA202: { custom_marks: { cp: 24, comp_cp: 15, end: 40 } },
    });

    const stackKeys = res.stackComponents.map((s) => s.key);
    expect(new Set(stackKeys).size).toBe(stackKeys.length);
    expect(res.stackComponents.map((s) => s.compKey)).toEqual([
      "class_participation",
      "cp",
      "comp_cp",
      "end_sem",
      "end",
    ]);

    expect(res.stackedData[0]).toMatchObject({
      subject: "LEG",
      cp: 32,
      end: 48,
      comp_cp: 0,
      comp_end: 0,
    });
    expect(res.stackedData[1]).toMatchObject({
      subject: "CUST",
      cp: 0,
      end: 0,
      comp_cp: 24,
      comp_cp_2: 15,
      comp_end: 40,
    });
  });
});
