import { describe, expect, it } from "vitest";
import {
  clampInput,
  computeGrade,
  computeMcqClassParticipation,
  isMcqSubject,
  parseMarkDraft,
  scaleEndSem,
} from "@/lib/grading";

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
});
