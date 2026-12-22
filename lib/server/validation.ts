import { z } from "zod";
import { LEGACY_MARK_KEYS, MAX, MCQ_FIELDS, getSubItemKeys } from "@/lib/grading";
import { SubjectComponent } from "@/types";
import { canonicalizeIdentifier, normalizeDisplayText, stripUnsafeMultilineUnicode, stripUnsafeUnicode } from "./normalize";
export { EXTRA_MAX, isExtraKey } from "@/lib/extraMarks";

export const googleResolveSchema = z
  .object({
    choice: z.enum(["merge", "use_cloud"]),
  })
  .strict();

export const firebaseGoogleAuthSchema = z
  .object({
    idToken: z.string().min(64).max(8192),
  })
  .strict();

export function extractBaseUpdatedAt(rawBody: unknown): {
  baseUpdatedAt: string | null;
  cleanedBody: Record<string, unknown>;
  invalid: boolean;
} {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { baseUpdatedAt: null, cleanedBody: {}, invalid: false };
  }
  const copy: Record<string, unknown> = { ...(rawBody as Record<string, unknown>) };
  if (!Object.prototype.hasOwnProperty.call(copy, "baseUpdatedAt")) {
    return { baseUpdatedAt: null, cleanedBody: copy, invalid: false };
  }
  const rawVal = copy.baseUpdatedAt;
  delete copy.baseUpdatedAt;
  if (rawVal === undefined || rawVal === null || rawVal === "") {
    return { baseUpdatedAt: null, cleanedBody: copy, invalid: false };
  }
  if (typeof rawVal !== "string" || rawVal.length > 64) {
    return { baseUpdatedAt: null, cleanedBody: copy, invalid: true };
  }
  const parsedMs = Date.parse(rawVal);
  if (!Number.isFinite(parsedMs)) {
    return { baseUpdatedAt: null, cleanedBody: copy, invalid: true };
  }
  return {
    baseUpdatedAt: new Date(parsedMs).toISOString(),
    cleanedBody: copy,
    invalid: false,
  };
}

export const uuidSchema = z.string().uuid();

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const RESERVED_PARENT_COMPONENT_KEYS = new Set<string>(MCQ_FIELDS);
const RESERVED_MARK_META_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "custom_marks",
  "profile_id",
  "subject_code",
  "updated_at",
  "baseUpdatedAt",
]);

interface JsonBounds {
  maxDepth: number;
  maxNodes: number;
  maxKeys: number;
}

function hasForbiddenObjectKeys(
  value: unknown,
  bounds: JsonBounds = { maxDepth: 16, maxNodes: 1000, maxKeys: 128 },
  depth = 0,
  state = { visited: 0 }
): boolean {
  if (depth > bounds.maxDepth) return true;
  state.visited += 1;
  if (state.visited > bounds.maxNodes) return true;
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    if (value.length > bounds.maxNodes) return true;
    return value.some((item) => hasForbiddenObjectKeys(item, bounds, depth + 1, state));
  }
  const keys = Object.getOwnPropertyNames(value);
  if (keys.length > bounds.maxKeys) return true;
  for (const key of keys) {
    if (FORBIDDEN_JSON_KEYS.has(key)) return true;
    const child = (value as Record<string, unknown>)[key];
    if (hasForbiddenObjectKeys(child, bounds, depth + 1, state)) return true;
  }
  return false;
}

export type ReadJsonResult =
  | { ok: true; data: unknown; empty?: boolean }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Reads and parses a bounded JSON request body, rejecting oversized payloads,
 * wide/deep DoS structures, and prototype-pollution keys (__proto__, constructor, prototype).
 */
export async function readJsonBody(
  req: Request,
  options: {
    maxBytes?: number;
    allowEmpty?: boolean;
    maxDepth?: number;
    maxNodes?: number;
    maxKeys?: number;
  } = {}
): Promise<ReadJsonResult> {
  const maxBytes = options.maxBytes ?? 16_384;
  const bounds: JsonBounds = {
    maxDepth: options.maxDepth ?? 16,
    maxNodes: options.maxNodes ?? 1000,
    maxKeys: options.maxKeys ?? 128,
  };
  const contentLen = req.headers.get("content-length");
  if (contentLen !== null) {
    const parsedLen = Number(contentLen);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return { ok: false, status: 413, error: "Payload too large" };
    }
  }

  let text: string;
  if (req.body && typeof req.body.getReader === "function") {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return { ok: false, status: 413, error: "Payload too large" };
          }
          chunks.push(value);
        }
      }
    } catch {
      return { ok: false, status: 400, error: "Invalid JSON" };
    }
    text = Buffer.concat(chunks, totalBytes).toString("utf8");
  } else {
    try {
      text = await req.text();
    } catch {
      return { ok: false, status: 400, error: "Invalid JSON" };
    }
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return { ok: false, status: 413, error: "Payload too large" };
    }
  }

  if (!text.trim()) {
    if (options.allowEmpty) {
      return { ok: true, data: {}, empty: true };
    }
    return { ok: false, status: 400, error: "Invalid JSON" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }

  if (hasForbiddenObjectKeys(parsed, bounds)) {
    return { ok: false, status: 400, error: "Invalid JSON keys" };
  }

  return { ok: true, data: parsed };
}

export function isBoundedMarkPatchObject(
  rawBody: unknown,
  maxKeys = 64
): rawBody is Record<string, unknown> {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return false;
  }
  const keys = Object.keys(rawBody);
  if (keys.length === 0 || keys.length > maxKeys) {
    return false;
  }
  const custom = (rawBody as Record<string, unknown>).custom_marks;
  if (custom !== undefined) {
    if (!custom || typeof custom !== "object" || Array.isArray(custom)) {
      return false;
    }
    if (Object.keys(custom).length > maxKeys) {
      return false;
    }
  }
  return true;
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
    includeDashboard: z.boolean().optional(),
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
  .strict()
  .refine(
    (d) => d.name !== undefined || d.reg_no !== undefined || d.recoveryPin !== undefined,
    "At least one field to update is required"
  );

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
  .strict()
  .refine(
    (d) =>
      d.name !== undefined ||
      d.reg_no !== undefined ||
      d.recoveryPin !== undefined ||
      d.clearRecoveryPin !== undefined ||
      d.clearRecoveryKey !== undefined,
    "At least one profile field to update is required"
  );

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
    id: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
    path: z
      .string()
      .max(128)
      .regex(/^\/[a-zA-Z0-9/_-]{0,120}$/)
      .optional(),
    navigationType: z.string().regex(/^[a-z0-9_-]{1,40}$/i).optional(),
  })
  .strict();

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const COMPONENT_KEY_RE = /^[a-z0-9_]{1,32}$/;
const SUB_KEY_PREFIX_RE = /^[a-z0-9_]{1,16}$/;
const SUBJECT_CODE_RE = /^[A-Za-z0-9_-]{2,16}$/;

const subjectCodeField = z
  .string()
  .max(32)
  .transform(canonicalizeIdentifier)
  .pipe(
    z
      .string()
      .regex(SUBJECT_CODE_RE, "Subject code must be 2 to 16 letters, numbers, _ or -")
  );

const optionalHexColorNullField = z
  .union([
    z
      .string()
      .trim()
      .regex(HEX_COLOR_RE, "Color must be a 6-digit hex code like #60A5FA"),
    z.literal(""),
    z.null(),
  ])
  .optional()
  .transform((v) => {
    if (v === undefined) return undefined;
    return typeof v === "string" && v ? v.toUpperCase() : null;
  });

const optionalHexColorUndefField = z
  .union([
    z
      .string()
      .trim()
      .regex(HEX_COLOR_RE, "Color must be a 6-digit hex code like #60A5FA"),
    z.literal(""),
    z.null(),
  ])
  .optional()
  .transform((v) => (typeof v === "string" && v ? v.toUpperCase() : undefined));

export const subjectSubItemsSchema = z
  .object({
    count: z.number().int().min(1).max(20),
    maxEach: z.number().finite().gt(0, "Sub-item max must be greater than 0").max(999),
    mode: z.enum(["avg", "sum"]),
    labelPrefix: z
      .union([
        z
          .string()
          .max(32)
          .transform(normalizeDisplayText)
          .pipe(z.string().min(1).max(16)),
        z.literal(""),
        z.null(),
      ])
      .optional()
      .transform((v) => (typeof v === "string" && v ? v : undefined)),
    keyPrefix: z
      .union([
        z
          .string()
          .max(32)
          .transform(canonicalizeIdentifier)
          .pipe(z.string().regex(SUB_KEY_PREFIX_RE))
          .refine(
            (k) =>
              !RESERVED_MARK_META_KEYS.has(k) &&
              !RESERVED_PARENT_COMPONENT_KEYS.has(k) &&
              !LEGACY_MARK_KEYS.has(k),
            "Reserved key prefix"
          ),
        z.literal(""),
        z.null(),
      ])
      .optional()
      .transform((v) => (typeof v === "string" && v ? v : undefined)),
    keys: z
      .array(
        z
          .string()
          .max(48)
          .transform(canonicalizeIdentifier)
          .pipe(z.string().regex(COMPONENT_KEY_RE))
          .refine(
            (k) =>
              !RESERVED_MARK_META_KEYS.has(k) &&
              !RESERVED_PARENT_COMPONENT_KEYS.has(k) &&
              !LEGACY_MARK_KEYS.has(k),
            "Reserved sub-item key"
          )
      )
      .max(20)
      .optional(),
  })
  .strict()
  .superRefine((sub, ctx) => {
    if (sub.keys) {
      if (sub.keys.length !== sub.count) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "subItems.keys length must match subItems.count",
          path: ["keys"],
        });
      }
      if (new Set(sub.keys).size !== sub.keys.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "subItems.keys must be unique",
          path: ["keys"],
        });
      }
    }
  });

export const subjectSplitUpComponentSchema = z
  .object({
    key: z
      .string()
      .max(48)
      .transform(canonicalizeIdentifier)
      .pipe(
        z
          .string()
          .regex(COMPONENT_KEY_RE, "Component key must be 1–32 lowercase alphanumeric/underscore characters")
      )
      .refine(
        (k) => !RESERVED_MARK_META_KEYS.has(k) && !RESERVED_PARENT_COMPONENT_KEYS.has(k),
        "Reserved component key"
      ),
    label: z
      .string()
      .max(96)
      .transform(normalizeDisplayText)
      .pipe(z.string().min(1, "Component label is required").max(64)),
    shortLabel: z
      .string()
      .max(32)
      .transform(normalizeDisplayText)
      .pipe(z.string().min(1, "Short label is required").max(16)),
    group: z.enum(["internal", "end"]),
    maxRaw: z.number().finite().gt(0, "Max marks must be greater than 0").max(999),
    weight: z.number().finite().gt(0, "Weight must be greater than 0").max(1000),
    color: optionalHexColorUndefField,
    subItems: subjectSubItemsSchema.nullable().optional().transform((v) => v ?? undefined),
  })
  .strict();

export const subjectSplitUpArraySchema = z
  .array(subjectSplitUpComponentSchema)
  .min(1, "At least one grading component is required")
  .max(16, "At most 16 grading components allowed")
  .superRefine((items, ctx) => {
    const seenKeys = new Set<string>();
    const seenSubKeys = new Set<string>();
    items.forEach((comp, idx) => {
      if (seenKeys.has(comp.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate component key "${comp.key}"`,
          path: [idx, "key"],
        });
      }
      seenKeys.add(comp.key);
    });
    items.forEach((comp, idx) => {
      if (!comp.subItems) return;
      const subKeys = getSubItemKeys(comp);
      for (const sk of subKeys) {
        if (
          RESERVED_MARK_META_KEYS.has(sk) ||
          RESERVED_PARENT_COMPONENT_KEYS.has(sk) ||
          LEGACY_MARK_KEYS.has(sk) ||
          seenKeys.has(sk) ||
          seenSubKeys.has(sk)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Sub-item key "${sk}" collides with another or reserved field key`,
            path: [idx, "subItems"],
          });
          break;
        }
        seenSubKeys.add(sk);
      }
    });
  });

const shortNameText = z
  .string()
  .max(64)
  .transform(normalizeDisplayText)
  .pipe(z.string().min(1, "Short name is required").max(32));

const fullNameText = z
  .string()
  .max(160)
  .transform(normalizeDisplayText)
  .pipe(z.string().min(1, "Full name is required").max(120));

const trimesterField = z.number().int().min(1).max(12);
const sortOrderField = z.number().int().min(0).max(1000);

export const createSubjectSchema = z
  .object({
    code: subjectCodeField,
    short_name: shortNameText.optional(),
    shortName: shortNameText.optional(),
    full_name: fullNameText.optional(),
    fullName: fullNameText.optional(),
    trimester: trimesterField,
    color_hex: optionalHexColorNullField,
    colorHex: optionalHexColorNullField,
    split_up: subjectSplitUpArraySchema.optional(),
    splitUp: subjectSplitUpArraySchema.optional(),
    sort_order: sortOrderField.optional(),
    sortOrder: sortOrderField.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!(data.short_name ?? data.shortName)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Short name is required", path: ["short_name"] });
    }
    if (!(data.full_name ?? data.fullName)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Full name is required", path: ["full_name"] });
    }
    if (!(data.split_up ?? data.splitUp)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Mark split-up is required", path: ["split_up"] });
    }
  })
  .transform((data) => ({
    code: data.code,
    short_name: (data.short_name ?? data.shortName)!,
    full_name: (data.full_name ?? data.fullName)!,
    trimester: data.trimester,
    color_hex: data.color_hex !== undefined ? data.color_hex : (data.colorHex ?? null),
    split_up: (data.split_up ?? data.splitUp)! as SubjectComponent[],
    sort_order: data.sort_order ?? data.sortOrder,
  }));

export const updateSubjectSchema = z
  .object({
    code: subjectCodeField.optional(),
    short_name: shortNameText.optional(),
    shortName: shortNameText.optional(),
    full_name: fullNameText.optional(),
    fullName: fullNameText.optional(),
    trimester: trimesterField.optional(),
    sort_order: sortOrderField.optional(),
    sortOrder: sortOrderField.optional(),
    color_hex: optionalHexColorNullField,
    colorHex: optionalHexColorNullField,
    split_up: subjectSplitUpArraySchema.optional(),
    splitUp: subjectSplitUpArraySchema.optional(),
    is_archived: z.boolean().optional(),
    isArchived: z.boolean().optional(),
  })
  .strict()
  .transform((data) => ({
    code: data.code,
    short_name: data.short_name ?? data.shortName,
    full_name: data.full_name ?? data.fullName,
    trimester: data.trimester,
    sort_order: data.sort_order ?? data.sortOrder,
    color_hex: data.color_hex !== undefined ? data.color_hex : data.colorHex,
    split_up: (data.split_up ?? data.splitUp) as SubjectComponent[] | undefined,
    is_archived: data.is_archived ?? data.isArchived,
  }))
  .refine(
    (d) =>
      d.code !== undefined ||
      d.short_name !== undefined ||
      d.full_name !== undefined ||
      d.trimester !== undefined ||
      d.sort_order !== undefined ||
      d.color_hex !== undefined ||
      d.split_up !== undefined ||
      d.is_archived !== undefined,
    "At least one field to update is required"
  );

export const subjectsBulkSchema = z.union([
  z
    .object({
      action: z.literal("reorder"),
      items: z
        .array(
          z
            .object({
              code: subjectCodeField,
              trimester: trimesterField.optional(),
              sort_order: sortOrderField,
            })
            .strict()
        )
        .min(1)
        .max(100),
    })
    .strict(),
  z
    .object({
      action: z.literal("reorder"),
      codes: z.array(subjectCodeField).min(1).max(100),
      trimester: trimesterField.optional(),
    })
    .strict(),
  z
    .object({
      action: z.enum(["reset", "reset_defaults"]),
    })
    .strict(),
]);

const supportSenderNameField = z
  .string()
  .max(132)
  .transform(normalizeDisplayText)
  .pipe(z.string().max(100))
  .nullable()
  .optional();

const supportEmailField = z
  .string()
  .max(254)
  .transform((v) => stripUnsafeUnicode(v).trim().toLowerCase())
  .pipe(z.string().email("Please enter a valid email address").max(254));

const supportRegNoField = z
  .string()
  .max(72)
  .transform(canonicalizeIdentifier)
  .pipe(z.string().max(40))
  .nullable()
  .optional();

const supportSubjectField = z
  .string()
  .max(240)
  .transform(normalizeDisplayText)
  .pipe(z.string().min(1, "Subject is required").max(160));

const supportMessageField = z
  .string()
  .max(5500)
  .transform((v) => stripUnsafeMultilineUnicode(v.normalize("NFC")).trim())
  .pipe(z.string().min(1, "Message is required").max(5000));

export const supportQuerySchema = z
  .object({
    sender_name: supportSenderNameField,
    senderName: supportSenderNameField,
    sender_email: supportEmailField.optional(),
    senderEmail: supportEmailField.optional(),
    reg_no: supportRegNoField,
    regNo: supportRegNoField,
    category: z.enum(["bug", "sync_recovery", "feature", "grading", "other"]),
    subject: supportSubjectField,
    message: supportMessageField,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!(data.sender_email ?? data.senderEmail)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Email is required",
        path: ["sender_email"],
      });
    }
  })
  .transform((data) => ({
    sender_name: data.sender_name ?? data.senderName ?? null,
    sender_email: (data.sender_email ?? data.senderEmail)!,
    reg_no: data.reg_no ?? data.regNo ?? null,
    category: data.category,
    subject: data.subject,
    message: data.message,
  }));

const adminSupportNotesField = z
  .string()
  .max(2200)
  .transform((v) => stripUnsafeMultilineUnicode(v.normalize("NFC")).trim())
  .pipe(z.string().max(2000))
  .nullable()
  .optional();

export const adminSupportPatchSchema = z
  .object({
    status: z.enum(["open", "in_progress", "resolved"]).optional(),
    admin_notes: adminSupportNotesField,
    adminNotes: adminSupportNotesField,
  })
  .strict()
  .transform((data) => ({
    status: data.status,
    admin_notes: data.admin_notes !== undefined ? data.admin_notes : data.adminNotes,
  }))
  .refine(
    (d) => d.status !== undefined || d.admin_notes !== undefined,
    "Status or admin notes must be provided"
  );

export type DynamicMarksPatch = Record<string, number | null>;

export type ValidateDynamicMarksResult =
  | { ok: true; patch: DynamicMarksPatch }
  | { ok: false; error: string };

function isLegacyOrMcqKey(key: string): boolean {
  return LEGACY_MARK_KEYS.has(key) || (MCQ_FIELDS as readonly string[]).includes(key);
}

/**
 * Validates a dynamic marks patch against a subject's split-up components
 * and optional sub-item keys, accepting top-level keys and/or nested `custom_marks`.
 */
export function validateDynamicMarksPatch(
  payload: unknown,
  splitUp: SubjectComponent[]
): ValidateDynamicMarksResult {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "Invalid mark payload" };
  }
  if (hasForbiddenObjectKeys(payload)) {
    return { ok: false, error: "Invalid JSON keys" };
  }
  if (!Array.isArray(splitUp) || splitUp.length === 0) {
    return { ok: false, error: "Subject grading split-up is missing" };
  }

  const allowedLimits = new Map<string, number>();
  for (const comp of splitUp) {
    if (!comp || typeof comp.key !== "string" || RESERVED_MARK_META_KEYS.has(comp.key)) continue;
    if (typeof comp.maxRaw === "number" && Number.isFinite(comp.maxRaw) && comp.maxRaw > 0) {
      allowedLimits.set(comp.key, comp.maxRaw);
    }
    if (comp.subItems && comp.subItems.count > 0) {
      const maxEach = comp.subItems.maxEach;
      if (typeof maxEach === "number" && Number.isFinite(maxEach) && maxEach > 0) {
        for (const sk of getSubItemKeys(comp)) {
          if (!RESERVED_MARK_META_KEYS.has(sk)) {
            allowedLimits.set(sk, maxEach);
          }
        }
      }
    }
  }

  const patch: DynamicMarksPatch = {};

  const assignField = (field: string, rawVal: unknown, fromCustomMarks: boolean): string | null => {
    if (rawVal === undefined) return null;
    if (RESERVED_MARK_META_KEYS.has(field)) {
      return `Invalid field: ${field}`;
    }
    if (fromCustomMarks && isLegacyOrMcqKey(field)) {
      return `Field ${field} must not be nested inside custom_marks`;
    }
    const maxLimit = allowedLimits.get(field);
    if (maxLimit === undefined) {
      return `Unknown mark field: ${field}`;
    }
    if (rawVal !== null && (typeof rawVal !== "number" || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > maxLimit)) {
      return `Invalid value for ${field} (must be between 0 and ${maxLimit})`;
    }
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      return `Duplicate mark field: ${field}`;
    }
    patch[field] = rawVal;
    return null;
  };

  for (const key of Object.keys(payload)) {
    const rawVal = (payload as Record<string, unknown>)[key];
    if (key === "custom_marks") {
      if (rawVal === undefined) continue;
      if (!rawVal || typeof rawVal !== "object" || Array.isArray(rawVal)) {
        return { ok: false, error: "Invalid custom_marks object" };
      }
      for (const ck of Object.keys(rawVal as Record<string, unknown>)) {
        const err = assignField(ck, (rawVal as Record<string, unknown>)[ck], true);
        if (err) return { ok: false, error: err };
      }
      continue;
    }

    const err = assignField(key, rawVal, false);
    if (err) return { ok: false, error: err };
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: "Empty patch" };
  }

  return { ok: true, patch };
}
