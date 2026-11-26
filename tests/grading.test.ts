import { describe, expect, it } from "vitest";
import { clampInput, computeGrade, scaleEndSem } from "@/lib/grading";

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
});
