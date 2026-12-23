import { describe, expect, it } from "vitest";
import {
  clampInput,
  computeGrade,
  computeMcqClassParticipation,
  computeSubItemsScore,
  computeTargetScore,
  computeTrimesterGoalSummary,
  getComponentRawValue,
  getComponentScaledValue,
  getDefaultSplitUp,
  getSubItemKeys,
  hasEnteredMarks,
  isMcqSubject,
  mergeWhatIfMarks,
  parseMarkDraft,
  scaleEndSem,
} from "@/lib/grading";
import { SubjectComponent } from "@/types";

describe("grading calculations", () => {
  it("computes internal, end sem, total, and evaluatedMax accurately", () => {
    const res = computeGrade({
      cia1: 12,
      cia2: 20,
      class_participation: 12,
      cia3: 13,
      end_sem: 25,
    });

    expect(res.internalTotal).toBe(57);
    expect(res.endSemScaled).toBe(25);
    expect(res.grandTotal).toBe(82);
    expect(res.evaluatedMax).toBe(100);
    expect(res.internalEvaluatedMax).toBe(70);
    expect(res.endEvaluatedMax).toBe(30);
  });

  it("weights evaluatedMax proportionally for partial MCQ class participation", () => {
    const res = computeGrade({
      class_participation: 6,
      mcq1: 15,
      mcq2: 15,
    });
    expect(res.evaluatedMax).toBe(6);
    expect(res.internalEvaluatedMax).toBe(6);
    expect(res.endEvaluatedMax).toBe(0);
  });

  it("clamps numeric inputs within bounds and accepts empty string as null", () => {
    expect(clampInput("", 15)).toBeNull();
    expect(clampInput("-5", 15)).toBe(0);
    expect(clampInput("99", 15)).toBe(15);
    expect(clampInput("12.5", 15)).toBe(12.5);
    expect(scaleEndSem(45)).toBe(30);
  });

  it("preserves decimal drafts and rejects oversized ReDoS-like strings in linear time", () => {
    expect(parseMarkDraft("", 15)).toEqual({ accept: true, display: "", numeric: null, clampedHigh: false });
    expect(parseMarkDraft(".", 15)).toEqual({ accept: true, display: ".", numeric: null, clampedHigh: false });
    expect(parseMarkDraft("12.", 15)).toEqual({ accept: true, display: "12.", numeric: 12, clampedHigh: false });
    expect(parseMarkDraft(".5", 15)).toEqual({ accept: true, display: ".5", numeric: 0.5, clampedHigh: false });
    expect(parseMarkDraft("14.5", 15)).toEqual({ accept: true, display: "14.5", numeric: 14.5, clampedHigh: false });

    const start = performance.now();
    const evil = `${"1".repeat(50000)}!`;
    expect(parseMarkDraft(evil, 15).accept).toBe(false);
    expect(performance.now() - start).toBeLessThan(20);
  });

  it("identifies MCQ subjects and computes averaged class participation", () => {
    expect(isMcqSubject("MBA134")).toBe(true);
    expect(isMcqSubject("MBA236")).toBe(true);
    expect(isMcqSubject("MBA131")).toBe(false);

    expect(computeMcqClassParticipation({})).toBeNull();
    expect(computeMcqClassParticipation({ mcq1: 0 })).toBe(0);
    expect(computeMcqClassParticipation({ mcq1: 15, mcq2: 10 })).toBe(5);
    expect(
      computeMcqClassParticipation({ mcq1: 12, mcq2: 14, mcq3: 15, mcq4: 11, mcq5: 13 })
    ).toBe(13);
  });

  it("builds default split-ups with MCQ sub-items only for MCQ subjects", () => {
    const standard = getDefaultSplitUp("MBA131");
    expect(standard).toHaveLength(5);
    expect(standard.reduce((sum, c) => sum + c.weight, 0)).toBe(100);
    expect(standard.find((c) => c.key === "class_participation")?.subItems).toBeUndefined();

    const mcq = getDefaultSplitUp("MBA134");
    const cp = mcq.find((c) => c.key === "class_participation")!;
    expect(cp.subItems).toEqual({
      count: 5,
      maxEach: 15,
      mode: "avg",
      labelPrefix: "Q",
      keyPrefix: "mcq",
    });
    expect(getSubItemKeys(cp)).toEqual(["mcq1", "mcq2", "mcq3", "mcq4", "mcq5"]);
  });

  it("computes custom split-up math with varying totalMax (50 and 120) and raw-to-weight scaling", () => {
    const split50: SubjectComponent[] = [
      {
        key: "project",
        label: "Project",
        shortLabel: "PROJ",
        group: "internal",
        maxRaw: 60,
        weight: 30,
      },
      {
        key: "viva",
        label: "Viva",
        shortLabel: "VIVA",
        group: "end",
        maxRaw: 40,
        weight: 20,
      },
    ];

    const marks50 = { custom_marks: { project: 45, viva: 30 } };
    expect(getComponentRawValue(marks50, split50[0])).toBe(45);
    expect(getComponentScaledValue(marks50, split50[0])).toBe(22.5);
    expect(getComponentScaledValue(marks50, split50[1])).toBe(15);

    const grade50 = computeGrade(marks50, split50);
    expect(grade50.totalMax).toBe(50);
    expect(grade50.internalMax).toBe(30);
    expect(grade50.endMax).toBe(20);
    expect(grade50.internalTotal).toBe(22.5);
    expect(grade50.endSemScaled).toBe(15);
    expect(grade50.grandTotal).toBe(37.5);
    expect(grade50.evaluatedMax).toBe(50);
    expect(grade50.percentage).toBe(75);

    // Clamping raw values above maxRaw before scaling and partial entry on 120-mark course
    const split120: SubjectComponent[] = [
      {
        key: "cia1",
        label: "CIA 1",
        shortLabel: "CIA1",
        group: "internal",
        maxRaw: 50,
        weight: 20,
      },
      {
        key: "lab",
        label: "Lab Work",
        shortLabel: "LAB",
        group: "internal",
        maxRaw: 100,
        weight: 50,
      },
      {
        key: "end_sem",
        label: "End Sem",
        shortLabel: "END",
        group: "end",
        maxRaw: 100,
        weight: 50,
      },
    ];

    const grade120 = computeGrade(
      { cia1: 75, custom_marks: { lab: 80 }, end_sem: null },
      split120
    );
    expect(grade120.totalMax).toBe(120);
    expect(grade120.internalMax).toBe(70);
    expect(grade120.endMax).toBe(50);
    expect(grade120.internalTotal).toBe(60); // cia1 clamped 50 -> 20, lab 80/100*50 -> 40
    expect(grade120.endSemScaled).toBe(0);
    expect(grade120.grandTotal).toBe(60);
    expect(grade120.evaluatedMax).toBe(70);
    expect(grade120.percentage).toBe(50);
  });

  it("computes subItems scores in both avg and sum modes and reads custom_marks", () => {
    const avgComp: SubjectComponent = {
      key: "quizzes",
      label: "Quizzes",
      shortLabel: "QZ",
      group: "internal",
      maxRaw: 15,
      weight: 15,
      subItems: {
        count: 3,
        maxEach: 15,
        mode: "avg",
        keyPrefix: "quiz",
      },
    };
    const sumComp: SubjectComponent = {
      key: "assignments",
      label: "Assignments",
      shortLabel: "ASN",
      group: "end",
      maxRaw: 30,
      weight: 30,
      subItems: {
        count: 3,
        maxEach: 10,
        mode: "sum",
        keyPrefix: "asn",
      },
    };

    expect(getSubItemKeys(avgComp)).toEqual(["quiz1", "quiz2", "quiz3"]);
    expect(getSubItemKeys(sumComp)).toEqual(["asn1", "asn2", "asn3"]);

    expect(
      computeSubItemsScore(
        { quiz1: 12, quiz2: 9, quiz3: null },
        { ...avgComp.subItems!, keys: ["quiz1", "quiz2", "quiz3"] },
        15
      )
    ).toBe(7);
    expect(
      computeSubItemsScore(
        { asn1: 8, asn2: 9, asn3: 7 },
        { ...sumComp.subItems!, keys: ["asn1", "asn2", "asn3"] },
        30
      )
    ).toBe(24);
    expect(
      computeSubItemsScore(
        {},
        { ...sumComp.subItems!, keys: ["asn1", "asn2", "asn3"] },
        30
      )
    ).toBeNull();

    const marks = {
      custom_marks: {
        quiz1: 12,
        quiz2: 15,
        asn1: 8,
        asn2: 7,
        asn3: 9,
      },
    };

    expect(getComponentRawValue(marks, avgComp)).toBe(9);
    expect(getComponentRawValue(marks, sumComp)).toBe(24);

    const breakdown = computeGrade(marks, [avgComp, sumComp]);
    expect(breakdown.internalTotal).toBe(9);
    expect(breakdown.endSemScaled).toBe(24);
    expect(breakdown.grandTotal).toBe(33);
    expect(breakdown.totalMax).toBe(45);
    // 2/3 of avgComp (10) + 3/3 of sumComp (30)
    expect(breakdown.evaluatedMax).toBe(40);
  });

  it("detects entered marks across legacy fields, custom_marks, and sub-items", () => {
    const customSplit: SubjectComponent[] = [
      {
        key: "lab",
        label: "Lab",
        shortLabel: "LAB",
        group: "internal",
        maxRaw: 20,
        weight: 20,
        subItems: { count: 2, maxEach: 10, mode: "sum", keyPrefix: "lab_s" },
      },
    ];

    expect(hasEnteredMarks(undefined)).toBe(false);
    expect(hasEnteredMarks({ custom_marks: {} }, customSplit)).toBe(false);
    expect(hasEnteredMarks({ custom_marks: { lab: null, lab_s1: null } }, customSplit)).toBe(
      false
    );
    expect(hasEnteredMarks({ custom_marks: { lab: 0 } }, customSplit)).toBe(true);
    expect(hasEnteredMarks({ custom_marks: { lab_s1: 6 } }, customSplit)).toBe(true);
    expect(hasEnteredMarks({ custom_marks: { orphan_key: 5 } })).toBe(true);

    // Ignores removed legacy columns and orphaned custom_marks when splitUp is provided
    expect(
      hasEnteredMarks(
        { cia1: 12, mcq1: 10, custom_marks: { orphan_key: 9 } },
        customSplit
      )
    ).toBe(false);
    expect(
      hasEnteredMarks(
        { cia1: 12, custom_marks: { lab: 4, orphan_key: 9 } },
        customSplit
      )
    ).toBe(true);
  });

  it("honors subItems.mode sum vs avg when maxRaw differs from count*maxEach and resolves keys via keyPrefix", () => {
    const sumCappedComp: SubjectComponent = {
      key: "quizzes",
      label: "Quizzes",
      shortLabel: "QZ",
      group: "internal",
      maxRaw: 20,
      weight: 20,
      subItems: {
        count: 3,
        maxEach: 10,
        mode: "sum",
        keyPrefix: "quiz",
      },
    };
    const avgComp: SubjectComponent = {
      ...sumCappedComp,
      subItems: {
        count: 3,
        maxEach: 10,
        mode: "avg",
        keyPrefix: "quiz",
      },
    };

    // Resolves quiz1..quiz3 via getSubItemKeys when subItems.keys is omitted and ignores unrelated keys
    expect(
      computeSubItemsScore(
        { unrelated: 99, quiz1: 10, quiz2: 10 },
        sumCappedComp.subItems!,
        sumCappedComp.maxRaw
      )
    ).toBe(20);
    expect(
      computeSubItemsScore(
        { unrelated: 99, quiz1: 10, quiz2: 10, quiz3: 8 },
        sumCappedComp.subItems!,
        sumCappedComp.maxRaw
      )
    ).toBe(20); // capped at comp.maxRaw = 20
    expect(
      computeSubItemsScore(
        { unrelated: 99, quiz1: 10, quiz2: 10 },
        avgComp.subItems!,
        avgComp.maxRaw
      )
    ).toBe(13.3); // (20 / 30) * 20
  });

  it("uses computed sub-item score over stale parent class_participation when subEnteredCount > 0", () => {
    const editedMcqSplit: SubjectComponent[] = [
      {
        key: "class_participation",
        label: "Class Participation",
        shortLabel: "CP",
        group: "internal",
        maxRaw: 30,
        weight: 30,
        subItems: {
          count: 3,
          maxEach: 10,
          mode: "sum",
          keyPrefix: "mcq",
        },
      },
    ];

    const marksWithStaleParent = {
      class_participation: 15,
      mcq1: 9,
      mcq2: 8,
      mcq3: 7,
    };

    expect(getComponentRawValue(marksWithStaleParent, editedMcqSplit[0])).toBe(24);
    const grade = computeGrade(marksWithStaleParent, editedMcqSplit);
    expect(grade.internalTotal).toBe(24);
    expect(grade.evaluatedMax).toBe(30);

    // Falls back to parent class_participation only when subEnteredCount === 0
    expect(getComponentRawValue({ class_participation: 15 }, editedMcqSplit[0])).toBe(15);
  });

  it("clamps legacy fields and MCQ values when computeGrade is called without splitUp", () => {
    const overBounds = computeGrade({
      cia1: 99,
      cia2: 99,
      class_participation: 99,
      cia3: 99,
      end_sem: 99,
    });
    expect(overBounds.internalTotal).toBe(70);
    expect(overBounds.endSemScaled).toBe(30);
    expect(overBounds.grandTotal).toBe(100);
    expect(overBounds.percentage).toBe(100);

    const mcqOverBounds = computeGrade({
      class_participation: 99,
      mcq1: 30,
      mcq2: 30,
      cia1: -5,
    });
    expect(mcqOverBounds.internalTotal).toBe(6); // cia1 clamped to 0, mcq1..2 clamped to 15 -> (15+15)/5 = 6
    expect(mcqOverBounds.evaluatedMax).toBe(21); // 15 (cia1) + 6 (2/5 of 15)
  });

  it("computes target scores for achieved, achievable, impossible, and no_remaining states", () => {
    const partial = computeGrade({
      cia1: 12,
      cia2: 20,
      class_participation: 12,
      cia3: 11,
      end_sem: null,
    });
    // 55 / 70 evaluated, 30 remaining
    const achievable = computeTargetScore(partial, 75);
    expect(achievable.status).toBe("achievable");
    expect(achievable.neededPoints).toBe(20);
    expect(achievable.remainingMax).toBe(30);
    expect(achievable.neededPctOfRemaining).toBeCloseTo((20 / 30) * 100, 4);

    const impossible = computeTargetScore(partial, 90);
    expect(impossible.status).toBe("impossible");
    expect(impossible.maxPossibleTotal).toBe(85);
    expect(impossible.neededPctOfRemaining).toBeNull();

    const achieved = computeTargetScore(partial, 55);
    expect(achieved.status).toBe("achieved");
    expect(achieved.neededPoints).toBe(0);

    const complete = computeGrade({
      cia1: 12,
      cia2: 20,
      class_participation: 12,
      cia3: 11,
      end_sem: 20,
    });
    const noRemaining = computeTargetScore(complete, 80);
    expect(noRemaining.status).toBe("no_remaining");
    expect(noRemaining.neededPoints).toBe(5);
  });

  it("merges what-if mark overrides non-destructively including MCQ parent overrides", () => {
    const splitUp = getDefaultSplitUp("MBA134");
    const saved = {
      cia1: 12,
      cia2: 20,
      mcq1: 15,
      mcq2: 15,
      class_participation: 6,
      cia3: null,
      end_sem: null,
      custom_marks: { bonus: 2 },
    };
    const snapshot = JSON.stringify(saved);

    const merged = mergeWhatIfMarks(
      saved,
      { cia3: 13, class_participation: 12, custom_quiz: 4 },
      splitUp
    );
    expect(JSON.stringify(saved)).toBe(snapshot);
    expect(merged.cia3).toBe(13);
    expect(merged.class_participation).toBe(12);
    expect(merged.mcq1).toBeNull();
    expect(merged.mcq2).toBeNull();
    expect(merged.custom_marks?.custom_quiz).toBe(4);
    expect(merged.custom_marks?.bonus).toBe(2);

    const g = computeGrade(merged, splitUp);
    expect(g.internalTotal).toBe(57);
    expect(g.evaluatedMax).toBe(70);
  });

  it("summarizes trimester goal status counts and overall needed marks", () => {
    const subjects = [
      { code: "MBA131", short_name: "FIN", full_name: "Finance", sort_order: 1, trimester: 1 },
      { code: "MBA132", short_name: "MKT", full_name: "Marketing", sort_order: 2, trimester: 1 },
      { code: "MBA133", short_name: "OPS", full_name: "Ops", sort_order: 3, trimester: 1 },
    ];
    const marks = {
      MBA131: { cia1: 15, cia2: 25, class_participation: 15, cia3: 15, end_sem: 10 }, // 80/100 achieved @ 75%
      MBA132: { cia1: 12, cia2: 20, class_participation: 12, cia3: 11, end_sem: null }, // 55/70 achievable @ 75%
      MBA133: { cia1: 5, cia2: 10, class_participation: 5, cia3: 5, end_sem: null }, // 25/70 max 55% impossible @ 75%
    };
    const res = computeTrimesterGoalSummary(subjects, marks, 75);
    expect(res.achievedCount).toBe(1);
    expect(res.achievableCount).toBe(1);
    expect(res.impossibleCount).toBe(1);
    expect(res.completedCount).toBe(1);
    expect(res.totalEarned).toBe(160);
    expect(res.totalMax).toBe(300);
    expect(res.remainingMax).toBe(60);
    expect(res.overallTarget.neededPoints).toBe(65);
  });
});
