import { z } from "zod";
import { MAX } from "@/lib/grading";
import { canonicalizeIdentifier, normalizeDisplayText } from "./normalize";
export { EXTRA_MAX, isExtraKey } from "@/lib/extraMarks";

export const uuidSchema = z.string().uuid();

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasForbiddenObjectKeys(value: unknown, depth = 0): boolean {
  if (depth > 20 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenObjectKeys(item, depth + 1));
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) return true;
    const child = (value as Record<string, unknown>)[key];
    if (hasForbiddenObjectKeys(child, depth + 1)) return true;
  }
  return false;
}

export type ReadJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Reads and parses a bounded JSON request body, rejecting oversized payloads
 * and prototype-pollution keys (__proto__, constructor, prototype).
 */
export async function readJsonBody(
  req: Request,
  options: { maxBytes?: number; allowEmpty?: boolean } = {}
): Promise<ReadJsonResult> {
  const maxBytes = options.maxBytes ?? 16_384;
  const contentLen = req.headers.get("content-length");
  if (contentLen !== null) {
    const parsedLen = Number(contentLen);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return { ok: false, status: 413, error: "Payload too large" };
    }
  }

  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }

  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    return { ok: false, status: 413, error: "Payload too large" };
  }

  if (!text.trim()) {
    if (options.allowEmpty) {
      return { ok: true, data: {} };
    }
    return { ok: false, status: 400, error: "Invalid JSON" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }

  if (hasForbiddenObjectKeys(parsed)) {
    return { ok: false, status: 400, error: "Invalid JSON keys" };
  }

  return { ok: true, data: parsed };
}

const cleanOptionalDisplayText = (max: number) =>
  z
    .string()
    .max(max + 32)
    .transform(normalizeDisplayText)
    .pipe(z.string().max(max))
    .nullable()
    .optional();

const cleanOptionalIdentifier = (max: number) =>
  z
    .string()
    .max(max + 32)
    .transform(canonicalizeIdentifier)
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
    name: cleanOptionalDisplayText(100),
    reg_no: cleanOptionalIdentifier(40),
    recoveryPin: z
      .string()
      .max(16)
      .transform((v) => v.trim())
      .pipe(z.string().regex(/^\d{4,6}$/, "Recovery PIN must be 4 to 6 digits"))
      .optional(),
  })
  .strict();

export const syncRedeemSchema = z
  .object({
    code: z
      .string()
      .max(16)
      .transform((v) => v.trim())
      .pipe(z.string().regex(/^\d{6}$/, "Code must be 6 digits")),
  })
  .strict();

export const recoverSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("key"),
      recoveryKey: z
        .string()
        .max(128)
        .transform(canonicalizeIdentifier)
        .pipe(z.string().min(10).max(64)),
    })
    .strict(),
  z
    .object({
      mode: z.literal("pin"),
      regNo: z
        .string()
        .max(96)
        .transform(canonicalizeIdentifier)
        .pipe(z.string().min(2).max(40)),
      pin: z
        .string()
        .max(16)
        .transform((v) => v.trim())
        .pipe(z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits")),
    })
    .strict(),
]);

export const adminLoginSchema = z
  .object({
    username: z
      .string()
      .max(128)
      .transform(canonicalizeIdentifier)
      .pipe(z.string().min(1).max(64)),
    password: z.string().min(1).max(256),
    totp: z
      .string()
      .max(16)
      .transform((v) => v.trim())
      .refine((v) => v === "" || /^\d{6}$/.test(v), "Authenticator code must be 6 digits")
      .optional(),
  })
  .strict();

export const adminProfilePatchSchema = z
  .object({
    name: cleanOptionalDisplayText(100),
    reg_no: cleanOptionalIdentifier(40),
    recoveryPin: z
      .string()
      .max(16)
      .transform((v) => v.trim())
      .pipe(z.string().regex(/^\d{4,6}$/, "Recovery PIN must be 4 to 6 digits"))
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

export const webVitalSchema = z
  .object({
    name: z.enum(["LCP", "INP", "CLS", "FCP", "TTFB", "FID"]),
    value: z.number().finite().min(0).max(600_000),
    rating: z.enum(["good", "needs-improvement", "poor"]).optional(),
    id: z.string().max(128).optional(),
    path: z
      .string()
      .max(128)
      .regex(/^\/[a-zA-Z0-9/_-]{0,120}$/)
      .optional(),
    navigationType: z.string().max(40).optional(),
  })
  .strict();
