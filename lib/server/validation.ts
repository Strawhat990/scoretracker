import { z } from "zod";
import { MAX } from "@/lib/grading";

export const EXTRA_MAX = {
  mentoring: 50,
  aim: 100,
} as const;

export const uuidSchema = z.string().uuid();

const scoreField = (max: number) =>
  z.number().finite().min(0).max(max).nullable().optional();

export const sessionInitSchema = z.object({
  legacyDeviceId: uuidSchema.optional(),
  deviceSecret: z.string().min(16).max(256).optional(),
});

export const marksPatchSchema = z
  .object({
    cia1: scoreField(MAX.cia1),
    cia2: scoreField(MAX.cia2),
    class_participation: scoreField(MAX.class_participation),
    mcq1: scoreField(MAX.cia1),
    mcq2: scoreField(MAX.cia1),
    mcq3: scoreField(MAX.cia1),
    mcq4: scoreField(MAX.cia1),
    mcq5: scoreField(MAX.cia1),
    cia3: scoreField(MAX.cia3),
    end_sem: scoreField(MAX.end_sem_scaled),
  })
  .strict();

export const extraMarkPatchSchema = z.object({
  marks: z.number().finite().min(0).max(100).nullable(),
});

export const profileUpdateSchema = z
  .object({
    name: z.string().trim().max(100).nullable().optional(),
    reg_no: z.string().trim().max(40).nullable().optional(),
    recoveryPin: z
      .string()
      .trim()
      .regex(/^\d{4,6}$/, "Recovery PIN must be 4 to 6 digits")
      .optional(),
  })
  .strict();

export const syncRedeemSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Code must be 6 digits"),
});

export const recoverSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("key"),
    recoveryKey: z.string().trim().min(10).max(64),
  }),
  z.object({
    mode: z.literal("pin"),
    regNo: z.string().trim().min(2).max(40),
    pin: z.string().trim().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits"),
  }),
]);
