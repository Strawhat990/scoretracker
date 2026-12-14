import { describe, expect, it } from "vitest";
import {
  clampInput,
  computeGrade,
  computeMcqClassParticipation,
  computeSubItemsScore,
  getComponentRawValue,
  getComponentScaledValue,
  getDefaultSplitUp,
  getSubItemKeys,
  hasEnteredMarks,
  isMcqSubject,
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
  });

  it("weights evaluatedMax proportionally for partial MCQ class participation", () => {
    const res = computeGrade({
      class_participation: 6,
      mcq1: 15,
      mcq2: 15,
    });
    expect(res.evaluatedMax).toBe(6);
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
  });
});
