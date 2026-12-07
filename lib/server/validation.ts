import { z } from "zod";
import { MAX } from "@/lib/grading";

export const EXTRA_MAX = {
  mentoring: 50,
  aim: 100,
} as const;

export const uuidSchema = z.string().uuid();

const stripControlChars = (val: string) =>
  val.replace(/[\u0000-\u001F\u007F]/g, "").trim();

const cleanOptionalText = (max: number) =>
  z
    .string()
    .max(max + 20)
    .transform(stripControlChars)
    .pipe(z.string().max(max))
    .nullable()
    .optional();

const scoreField = (max: number) =>
  z.number().finite().min(0).max(max).nullable().optional();

export const sessionInitSchema = z
  .object({
    legacyDeviceId: uuidSchema.optional(),
    deviceSecret: z.string().min(16).max(256).optional(),
  })
  .strict();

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

export const extraMarkPatchSchema = z
  .object({
    marks: z.number().finite().min(0).max(100).nullable(),
  })
  .strict();

export const profileUpdateSchema = z
  .object({
    name: cleanOptionalText(100),
    reg_no: cleanOptionalText(40),
    recoveryPin: z
      .string()
      .trim()
      .regex(/^\d{4,6}$/, "Recovery PIN must be 4 to 6 digits")
      .optional(),
  })
  .strict();

export const syncRedeemSchema = z
  .object({
    code: z.string().trim().regex(/^\d{6}$/, "Code must be 6 digits"),
  })
  .strict();

export const recoverSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("key"),
      recoveryKey: z
        .string()
        .transform(stripControlChars)
        .pipe(z.string().min(10).max(64)),
    })
    .strict(),
  z
    .object({
      mode: z.literal("pin"),
      regNo: z
        .string()
        .transform(stripControlChars)
        .pipe(z.string().min(2).max(40)),
      pin: z.string().trim().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits"),
    })
    .strict(),
]);

export const adminLoginSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(256),
  })
  .strict();

export const adminProfilePatchSchema = z
  .object({
    name: cleanOptionalText(100),
    reg_no: cleanOptionalText(40),
    recoveryPin: z
      .string()
      .trim()
      .regex(/^\d{4,6}$/, "Recovery PIN must be 4 to 6 digits")
      .optional(),
    clearRecoveryPin: z.boolean().optional(),
    clearRecoveryKey: z.boolean().optional(),
  })
  .strict();

export const adminMarksPatchSchema = marksPatchSchema;

export const adminExtraMarkPatchSchema = extraMarkPatchSchema;

export const adminDevicePatchSchema = z
  .object({
    revoked: z.boolean(),
  })
  .strict();
