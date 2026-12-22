import "server-only";
import crypto from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
import {
  MCQ_FIELDS,
  computeMcqClassParticipation,
  computeSubItemsScore,
  getDefaultSplitUp,
  getSubItemKeys,
  hasMcqPatchFields,
  isMcqSubject,
} from "@/lib/grading";
import { SUBJECT_COLORS } from "@/lib/subjectColors";
import { Marks, Subject, SubjectComponent } from "@/types";
import { runAfterResponse } from "./background";
import { generateSixDigitCode, hmacHex } from "./crypto";
import { logEvent } from "./logger";
import { getCachedSubjects, isValidSubjectCode } from "./subjectsCache";

const MARK_FIELDS = [
  "cia1",
  "cia2",
  "class_participation",
  "mcq1",
  "mcq2",
  "mcq3",
  "mcq4",
  "mcq5",
  "cia3",
  "end_sem",
] as const;

const MARK_FIELD_SET = new Set<string>(MARK_FIELDS);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const RESERVED_META_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "custom_marks",
  "profile_id",
  "subject_code",
  "updated_at",
]);

type MarkField = (typeof MARK_FIELDS)[number];
type MarkValues = Partial<Record<MarkField, number | null>>;
export type DynamicMarkValues = Partial<Record<MarkField, number | null>> &
  Record<string, number | null | Record<string, number | null> | undefined>;

export const MARKS_SELECT_WITH_CUSTOM =
  "cia1, cia2, class_participation, mcq1, mcq2, mcq3, mcq4, mcq5, cia3, end_sem, custom_marks";
export const MARKS_SELECT_LEGACY =
  "cia1, cia2, class_participation, mcq1, mcq2, mcq3, mcq4, mcq5, cia3, end_sem";

export interface ProfileSubjectDbRow {
  profile_id?: string;
  code: string;
  short_name: string;
  full_name: string;
  trimester: number;
  sort_order: number;
  color_hex: string | null;
  split_up: unknown;
  is_archived: boolean;
}

export interface ResolvedProfileSubject {
  subject: Subject;
  splitUp: SubjectComponent[];
  isCustomized: boolean;
}

/**
 * Checks whether a Postgres / PostgREST error indicates a missing table,
 * column, or RPC function during zero-downtime rolling deploys.
 */
export function isMissingRelationError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  if (
    code === "42P01" ||
    code === "42703" ||
    code === "42883" ||
    code === "PGRST205" ||
    code === "PGRST204" ||
    code === "PGRST202"
  ) {
    return true;
  }
  const msg = typeof e.message === "string" ? e.message.toLowerCase() : "";
  return (
    msg.includes("does not exist") ||
    msg.includes("could not find the table") ||
    msg.includes("could not find the function") ||
    msg.includes("schema cache")
  );
}

export function normalizeSplitUp(raw: unknown, code: string): SubjectComponent[] {
  if (Array.isArray(raw) && raw.length > 0) {
    return raw as SubjectComponent[];
  }
  return getDefaultSplitUp(code);
}

export function mapProfileSubjectRow(row: ProfileSubjectDbRow): Subject {
  return {
    code: row.code,
    short_name: row.short_name,
    full_name: row.full_name,
    sort_order: Number(row.sort_order ?? 0),
    trimester: Number(row.trimester),
    color_hex: row.color_hex ?? null,
    split_up: normalizeSplitUp(row.split_up, row.code),
    is_custom: true,
    is_archived: Boolean(row.is_archived),
  };
}

export function mapDefaultSubject(s: Subject): Subject {
  return {
    ...s,
    color_hex: s.color_hex ?? SUBJECT_COLORS[s.code]?.accent ?? null,
    split_up:
      Array.isArray(s.split_up) && s.split_up.length > 0
        ? s.split_up
        : getDefaultSplitUp(s.code),
    is_custom: false,
    is_archived: false,
  };
}

/**
 * Checks whether a subject's active split-up matches the legacy default
 * component structure and bounds for `subjectCode`.
 */
export function matchesDefaultSplitUp(
  subjectCode: string,
  splitUp: SubjectComponent[]
): boolean {
  const def = getDefaultSplitUp(subjectCode);
  if (splitUp.length !== def.length) return false;
  for (let i = 0; i < def.length; i++) {
    const a = splitUp[i];
    const b = def[i];
    if (
      !a ||
      a.key !== b.key ||
      a.group !== b.group ||
      a.maxRaw !== b.maxRaw ||
      a.weight !== b.weight
    ) {
      return false;
    }
    const subA = a.subItems;
    const subB = b.subItems;
    if (Boolean(subA) !== Boolean(subB)) return false;
    if (subA && subB) {
      if (
        subA.count !== subB.count ||
        subA.maxEach !== subB.maxEach ||
        subA.mode !== subB.mode ||
        (subA.keyPrefix ?? "") !== (subB.keyPrefix ?? "")
      ) {
        return false;
      }
      const keysA = getSubItemKeys(a);
      const keysB = getSubItemKeys(b);
      if (keysA.length !== keysB.length || keysA.some((k, idx) => k !== keysB[idx])) {
        return false;
      }
    }
  }
  return true;
}

async function checkProfileHasCustomSubjects(
  supabase: SupabaseClient,
  profileId: string
): Promise<{
  hasCustom: boolean;
  known: boolean;
  error: { message: string } | null;
}> {
  const profTable = supabase.from("profiles") as unknown as {
    select?: (...args: unknown[]) => any;
  };
  if (typeof profTable?.select !== "function") {
    return { hasCustom: false, known: false, error: null };
  }

  const query = profTable.select("has_custom_subjects").eq("id", profileId);
  let res: { data?: { has_custom_subjects?: unknown } | null; error?: { code?: string; message: string } | null } | null = null;
  if (typeof query?.maybeSingle === "function") {
    res = await query.maybeSingle();
  } else if (typeof query?.single === "function") {
    res = await query.single();
  } else {
    return { hasCustom: false, known: false, error: null };
  }

  if (res?.error) {
    if (isMissingRelationError(res.error)) {
      return { hasCustom: false, known: false, error: null };
    }
    return { hasCustom: false, known: false, error: { message: res.error.message } };
  }

  if (typeof res?.data?.has_custom_subjects === "boolean") {
    return { hasCustom: res.data.has_custom_subjects, known: true, error: null };
  }

  return { hasCustom: false, known: false, error: null };
}

/**
 * Loads active (and optionally archived) subjects for a profile, falling back to
 * global defaults if the profile has not customized subjects or migration is pending.
 * When `profiles.has_custom_subjects` is true and 0 rows exist (all subjects purged),
 * returns `[]` instead of resurrecting defaults.
 */
export async function loadProfileSubjectsOrDefaults(
  supabase: SupabaseClient,
  profileId: string,
  options: { includeArchived?: boolean } = {}
): Promise<{
  subjects: Subject[];
  customized: boolean;
  error: { message: string } | null;
}> {
  const psTable = supabase.from("profile_subjects") as unknown as {
    select?: (...args: unknown[]) => any;
  };

  if (typeof psTable?.select === "function") {
    const { data, error } = await psTable
      .select(
        "code, short_name, full_name, trimester, sort_order, color_hex, split_up, is_archived"
      )
      .eq("profile_id", profileId)
      .order("trimester")
      .order("sort_order");

    if (error) {
      if (!isMissingRelationError(error)) {
        return { subjects: [], customized: false, error: { message: error.message } };
      }
    } else if (Array.isArray(data)) {
      if (data.length > 0) {
        const mapped = (data as ProfileSubjectDbRow[]).map(mapProfileSubjectRow);
        const filtered = options.includeArchived
          ? mapped
          : mapped.filter((s) => !s.is_archived);
        return { subjects: filtered, customized: true, error: null };
      }

      const customState = await checkProfileHasCustomSubjects(supabase, profileId);
      if (customState.error) {
        return { subjects: [], customized: false, error: customState.error };
      }
      if (customState.hasCustom) {
        return { subjects: [], customized: true, error: null };
      }
    }
  }

  const { data: defaults, error: defErr } = await getCachedSubjects();
  if (defErr) {
    return { subjects: [], customized: false, error: defErr };
  }
  return {
    subjects: (defaults ?? []).map(mapDefaultSubject),
    customized: false,
    error: null,
  };
}

/**
 * Materializes per-profile subjects via `ensure_profile_subjects` RPC on first customization.
 */
export async function ensureProfileSubjectsInitialized(
  supabase: SupabaseClient,
  profileId: string,
  requestId?: string
): Promise<
  | { ok: true; rows: ProfileSubjectDbRow[] }
  | { ok: false; status: 500 | 503; error: string }
> {
  const { data, error } = await supabase.rpc("ensure_profile_subjects", {
    p_profile_id: profileId,
  });

  if (error) {
    if (isMissingRelationError(error)) {
      logEvent("error", "profile_subjects_migration_missing", {
        requestId,
        code: error.code,
        error: error.message,
      });
      return {
        ok: false,
        status: 503,
        error: "Custom subjects require the latest database migration.",
      };
    }
    return { ok: false, status: 500, error: "Failed to initialize profile subjects" };
  }

  return { ok: true, rows: (data ?? []) as ProfileSubjectDbRow[] };
}

/**
 * Resolves a subject for marks reads/writes from `profile_subjects` first,
 * falling back to global `subjects` + default split-up when uncustomized or
 * when the `profile_subjects` table is absent.
 */
export async function resolveProfileSubject(
  supabase: SupabaseClient,
  profileId: string,
  subjectCode: string
): Promise<ResolvedProfileSubject | null> {
  const psTable = supabase.from("profile_subjects") as unknown as {
    select?: (...args: unknown[]) => any;
  };

  if (typeof psTable?.select === "function") {
    const { data: matchRow, error: matchErr } = await psTable
      .select(
        "code, short_name, full_name, trimester, sort_order, color_hex, split_up, is_archived"
      )
      .eq("profile_id", profileId)
      .eq("code", subjectCode)
      .maybeSingle();

    if (matchErr) {
      if (!isMissingRelationError(matchErr)) {
        throw new Error(matchErr.message);
      }
    } else if (matchRow) {
      const typed = matchRow as ProfileSubjectDbRow;
      if (typed.is_archived) {
        return null;
      }
      const subject = mapProfileSubjectRow(typed);
      return {
        subject,
        splitUp: subject.split_up ?? getDefaultSplitUp(typed.code),
        isCustomized: true,
      };
    } else {
      const customState = await checkProfileHasCustomSubjects(supabase, profileId);
      if (customState.error) {
        throw new Error(customState.error.message);
      }
      if (customState.hasCustom) {
        return null;
      }

      if (!customState.known) {
        const { data: anyRow, error: anyErr } = await psTable
          .select("id")
          .eq("profile_id", profileId)
          .limit(1)
          .maybeSingle();

        if (anyErr) {
          if (!isMissingRelationError(anyErr)) {
            throw new Error(anyErr.message);
          }
        } else if (anyRow) {
          return null;
        }
      }
    }
  }

  const validDefault = await isValidSubjectCode(subjectCode);
  if (!validDefault) {
    return null;
  }

  const splitUp = getDefaultSplitUp(subjectCode);
  return {
    subject: {
      code: subjectCode,
      short_name: subjectCode,
      full_name: subjectCode,
      sort_order: 0,
      trimester: 1,
      color_hex: SUBJECT_COLORS[subjectCode]?.accent ?? null,
      split_up: splitUp,
      is_custom: false,
      is_archived: false,
    },
    splitUp,
    isCustomized: false,
  };
}

/**
 * Loads an existing marks row including `custom_marks`, gracefully falling back
 * to legacy columns when the `custom_marks` column has not yet been migrated.
 */
export async function loadExistingMarksRow(
  supabase: SupabaseClient,
  profileId: string,
  subjectCode: string
): Promise<{
  data: (Partial<Marks> & Record<string, unknown>) | null;
  error: { message: string } | null;
}> {
  const first = await supabase
    .from("marks")
    .select(MARKS_SELECT_WITH_CUSTOM)
    .eq("profile_id", profileId)
    .eq("subject_code", subjectCode)
    .maybeSingle();

  if (!first.error) {
    return {
      data: first.data as (Partial<Marks> & Record<string, unknown>) | null,
      error: null,
    };
  }

  if (!isMissingRelationError(first.error)) {
    return { data: null, error: { message: first.error.message } };
  }

  const fallback = await supabase
    .from("marks")
    .select(MARKS_SELECT_LEGACY)
    .eq("profile_id", profileId)
    .eq("subject_code", subjectCode)
    .maybeSingle();

  if (fallback.error) {
    return { data: null, error: { message: fallback.error.message } };
  }
  return {
    data: fallback.data as (Partial<Marks> & Record<string, unknown>) | null,
    error: null,
  };
}

/**
 * Validates and reconciles 5-MCQ Class Participation updates against the
 * merged DB row so `class_participation` cannot drift from `mcq1..5`.
 */
export function reconcileMcqPatch(
  subjectCode: string,
  patch: MarkValues,
  existing: MarkValues | null | undefined
): { ok: true; patch: MarkValues } | { ok: false; error: string } {
  if (!hasMcqPatchFields(patch)) {
    if (
      isMcqSubject(subjectCode) &&
      Object.prototype.hasOwnProperty.call(patch, "class_participation") &&
      MCQ_FIELDS.some((field) => existing?.[field] != null)
    ) {
      return {
        ok: true,
        patch: {
          ...patch,
          class_participation: computeMcqClassParticipation(existing ?? {}),
        },
      };
    }
    return { ok: true, patch };
  }
  if (!isMcqSubject(subjectCode)) {
    const cleaned: MarkValues = { ...patch };
    for (const field of MCQ_FIELDS) {
      if (cleaned[field] != null) {
        return { ok: false, error: "MCQ fields are only supported for MCQ subjects" };
      }
      delete cleaned[field];
    }
    if (Object.keys(cleaned).length === 0) {
      return { ok: false, error: "MCQ fields are only supported for MCQ subjects" };
    }
    return { ok: true, patch: cleaned };
  }
  const merged: Partial<Marks> = {
    ...(existing ?? {}),
    ...patch,
  };
  return {
    ok: true,
    patch: {
      ...patch,
      class_participation: computeMcqClassParticipation(merged),
    },
  };
}

function sanitizeCustomMarksRecord(raw: unknown): Record<string, number | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (RESERVED_META_KEYS.has(k) || MARK_FIELD_SET.has(k)) continue;
    if (v === null || (typeof v === "number" && Number.isFinite(v))) {
      out[k] = v;
    }
  }
  return out;
}

function readExistingDynamicField(
  existing: (Partial<Marks> & Record<string, unknown>) | null | undefined,
  key: string
): number | null {
  if (!existing) return null;
  if (MARK_FIELD_SET.has(key)) {
    const v = existing[key];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  const custom = existing.custom_marks;
  if (custom && typeof custom === "object" && !Array.isArray(custom)) {
    const cv = (custom as Record<string, unknown>)[key];
    return typeof cv === "number" && Number.isFinite(cv) ? cv : null;
  }
  return null;
}

/**
 * Validates sub-item writes against `splitUp` and computes rollup parent
 * component scores using `computeSubItemsScore`.
 */
export function reconcileDynamicMarksPatch(
  splitUp: SubjectComponent[],
  patch: DynamicMarkValues,
  existing: (Partial<Marks> & Record<string, unknown>) | null | undefined
): { ok: true; patch: Record<string, number | null> } | { ok: false; error: string } {
  if (!Array.isArray(splitUp) || splitUp.length === 0) {
    return { ok: false, error: "Subject grading split-up is missing" };
  }

  const allowedLimits = new Map<string, number>();
  const subKeyToParent = new Map<string, SubjectComponent>();

  for (const comp of splitUp) {
    if (!comp || RESERVED_META_KEYS.has(comp.key)) continue;
    allowedLimits.set(comp.key, comp.maxRaw);
    if (comp.subItems && comp.subItems.count > 0) {
      for (const sk of getSubItemKeys(comp)) {
        if (!RESERVED_META_KEYS.has(sk)) {
          allowedLimits.set(sk, comp.subItems.maxEach);
          subKeyToParent.set(sk, comp);
        }
      }
    }
  }

  const flatPatch: Record<string, number | null> = {};
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return { ok: false, error: "Invalid mark key" };
    }
    const rawVal = patch[key];
    if (rawVal === undefined) continue;

    if (key === "custom_marks") {
      if (!rawVal || typeof rawVal !== "object" || Array.isArray(rawVal)) {
        return { ok: false, error: "Invalid custom_marks object" };
      }
      for (const ck of Object.keys(rawVal)) {
        if (FORBIDDEN_KEYS.has(ck) || RESERVED_META_KEYS.has(ck)) {
          return { ok: false, error: "Invalid custom mark key" };
        }
        const limit = allowedLimits.get(ck);
        if (limit === undefined) {
          return { ok: false, error: `Unknown mark field: ${ck}` };
        }
        const cv = rawVal[ck];
        if (cv === undefined) continue;
        if (cv !== null && (typeof cv !== "number" || !Number.isFinite(cv) || cv < 0 || cv > limit)) {
          return { ok: false, error: `Invalid value for ${ck} (0..${limit})` };
        }
        flatPatch[ck] = cv;
      }
      continue;
    }

    const limit = allowedLimits.get(key);
    if (limit === undefined) {
      return { ok: false, error: `Unknown mark field: ${key}` };
    }
    if (
      rawVal !== null &&
      (typeof rawVal !== "number" || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > limit)
    ) {
      return { ok: false, error: `Invalid value for ${key} (0..${limit})` };
    }
    flatPatch[key] = rawVal;
  }

  if (Object.keys(flatPatch).length === 0) {
    return { ok: false, error: "Empty patch" };
  }

  const nextPatch: Record<string, number | null> = { ...flatPatch };

  for (const comp of splitUp) {
    if (!comp.subItems || comp.subItems.count <= 0) continue;
    const subKeys = getSubItemKeys(comp);
    const touchesSubKey = subKeys.some((sk) => Object.prototype.hasOwnProperty.call(flatPatch, sk));
    const touchesParentKey = Object.prototype.hasOwnProperty.call(flatPatch, comp.key);
    if (!touchesSubKey && !touchesParentKey) continue;

    const mergedSubValues: Record<string, number | null> = {};
    let hasAnySubValue = false;
    for (const sk of subKeys) {
      const val = Object.prototype.hasOwnProperty.call(flatPatch, sk)
        ? flatPatch[sk]
        : readExistingDynamicField(existing, sk);
      mergedSubValues[sk] = val;
      if (val !== null) hasAnySubValue = true;
    }

    if (!touchesSubKey && !hasAnySubValue) {
      continue;
    }

    const rollup = computeSubItemsScore(
      mergedSubValues,
      { ...comp.subItems, keys: subKeys },
      comp.maxRaw
    );
    nextPatch[comp.key] = rollup;
  }

  return { ok: true, patch: nextPatch };
}

function splitLegacyAndCustomPatch(patch: DynamicMarkValues): {
  legacyPatch: MarkValues;
  customPatch: Record<string, number | null>;
} {
  const legacyPatch: MarkValues = {};
  const customPatch: Record<string, number | null> = {};

  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined || FORBIDDEN_KEYS.has(key)) continue;
    if (key === "custom_marks") {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        for (const [ck, cv] of Object.entries(val)) {
          if (cv === undefined || RESERVED_META_KEYS.has(ck) || MARK_FIELD_SET.has(ck)) continue;
          if (cv === null || (typeof cv === "number" && Number.isFinite(cv))) {
            customPatch[ck] = cv;
          }
        }
      }
      continue;
    }
    if (RESERVED_META_KEYS.has(key)) continue;
    if (MARK_FIELD_SET.has(key)) {
      if (val === null || (typeof val === "number" && Number.isFinite(val))) {
        legacyPatch[key as MarkField] = val;
      }
    } else if (val === null || (typeof val === "number" && Number.isFinite(val))) {
      customPatch[key] = val;
    }
  }

  return { legacyPatch, customPatch };
}

/**
 * Merges a partial mark patch over an existing DB row without wiping untouched columns.
 * Includes `custom_marks` only when non-empty custom keys are present (zero-downtime safe).
 */
export function buildMergedMarksRow(
  profileId: string,
  subjectCode: string,
  patch: DynamicMarkValues,
  existing: (MarkValues & { custom_marks?: Record<string, number | null> | null }) | null | undefined,
  now: string
) {
  const { legacyPatch, customPatch } = splitLegacyAndCustomPatch(patch);
  const merged: Record<string, string | number | null | Record<string, number | null>> = {
    profile_id: profileId,
    subject_code: subjectCode,
    updated_at: now,
  };
  for (const field of MARK_FIELDS) {
    merged[field] =
      field in legacyPatch ? (legacyPatch[field] ?? null) : (existing?.[field] ?? null);
  }
  if (Object.keys(customPatch).length > 0) {
    merged.custom_marks = {
      ...sanitizeCustomMarksRecord(existing?.custom_marks),
      ...customPatch,
    };
  }
  return merged;
}

/**
 * Builds the merged Marks object returned in API responses after a successful save,
 * preserving any pre-existing `custom_marks` entries even when only legacy fields changed.
 */
export function buildResponseMarksRow(
  profileId: string,
  subjectCode: string,
  patch: DynamicMarkValues,
  existing: (MarkValues & { custom_marks?: Record<string, number | null> | null }) | null | undefined,
  now: string
) {
  const merged = buildMergedMarksRow(profileId, subjectCode, patch, existing, now);
  if (!("custom_marks" in merged)) {
    const existingCustom = sanitizeCustomMarksRecord(existing?.custom_marks);
    if (Object.keys(existingCustom).length > 0) {
      merged.custom_marks = existingCustom;
    }
  }
  return merged;
}

/**
 * Updates only patched columns when a marks row already exists to prevent
 * concurrent partial saves from overwriting unrelated fields; falls back to
 * full upsert when creating the initial row. Omits `custom_marks` unless
 * non-empty custom keys exist so pre-migration deploys remain unaffected.
 */
export async function saveMarksPatch(
  supabase: SupabaseClient,
  profileId: string,
  subjectCode: string,
  patch: DynamicMarkValues,
  existing: (MarkValues & { custom_marks?: Record<string, number | null> | null }) | null | undefined,
  now: string
): Promise<{ error: { message: string; code?: string } | null }> {
  const { legacyPatch, customPatch } = splitLegacyAndCustomPatch(patch);
  const hasCustom = Object.keys(customPatch).length > 0;

  if (existing) {
    const updatePayload: Record<string, unknown> = {
      ...legacyPatch,
      updated_at: now,
    };
    if (hasCustom) {
      updatePayload.custom_marks = {
        ...sanitizeCustomMarksRecord(existing.custom_marks),
        ...customPatch,
      };
    }
    return supabase
      .from("marks")
      .update(updatePayload)
      .eq("profile_id", profileId)
      .eq("subject_code", subjectCode);
  }

  const merged = buildMergedMarksRow(profileId, subjectCode, patch, existing, now);
  return supabase
    .from("marks")
    .upsert(merged, { onConflict: "profile_id,subject_code" });
}

function buildSqlRollupSpecs(
  splitUp: SubjectComponent[],
  providedKeys: Set<string>
): Record<string, unknown>[] {
  const specs: Record<string, unknown>[] = [];
  for (const comp of splitUp) {
    if (!comp.subItems || comp.subItems.count <= 0) continue;
    const subKeys = getSubItemKeys(comp);
    const touchedSub = subKeys.some((sk) => providedKeys.has(sk));
    const touchedParent = providedKeys.has(comp.key);
    if (!touchedSub && !touchedParent) continue;
    specs.push({
      parentKey: comp.key,
      subKeys,
      count: comp.subItems.count,
      maxEach: comp.subItems.maxEach,
      weight: comp.maxRaw,
      mode: comp.subItems.mode,
      touchedSub,
    });
  }
  return specs;
}

/**
 * Atomically saves a marks patch via `save_device_mark` RPC (eliminating concurrent
 * custom_marks clobber, null-overwrites on row creation, and stale parent rollups),
 * falling back cleanly to JS-merged update/upsert when the RPC is absent.
 */
export async function saveMarksPatchAtomic(
  supabase: SupabaseClient,
  profileId: string,
  subjectCode: string,
  splitUp: SubjectComponent[],
  patch: DynamicMarkValues,
  existing: (MarkValues & { custom_marks?: Record<string, number | null> | null; updated_at?: string | null }) | null | undefined,
  now: string,
  expectedUpdatedAt?: string | null
): Promise<{
  error: { message: string; code?: string } | null;
  row?: Partial<Marks> & Record<string, unknown>;
  conflict?: boolean;
}> {
  if (expectedUpdatedAt && existing?.updated_at) {
    const existingMs = Date.parse(existing.updated_at);
    const expectedMs = Date.parse(expectedUpdatedAt);
    if (Number.isFinite(existingMs) && Number.isFinite(expectedMs) && existingMs > expectedMs) {
      return {
        error: null,
        conflict: true,
        row: existing as Partial<Marks> & Record<string, unknown>,
      };
    }
  }

  const effectiveNow =
    existing?.updated_at && Number.isFinite(Date.parse(existing.updated_at))
      ? new Date(Math.max(Date.parse(now), Date.parse(existing.updated_at) + 1)).toISOString()
      : now;

  const { legacyPatch, customPatch } = splitLegacyAndCustomPatch(patch);
  const providedKeys = Array.from(
    new Set([...Object.keys(legacyPatch), ...Object.keys(customPatch)])
  );

  if (typeof supabase?.rpc === "function") {
    const providedSet = new Set(providedKeys);
    const isMcq = isMcqSubject(subjectCode) && matchesDefaultSplitUp(subjectCode, splitUp);
    const rollups = isMcq ? [] : buildSqlRollupSpecs(splitUp, providedSet);

    try {
      const rpcArgs: Record<string, unknown> = {
        p_profile_id: profileId,
        p_subject_code: subjectCode,
        p_legacy_patch: legacyPatch,
        p_custom_patch: customPatch,
        p_provided_keys: providedKeys,
        p_is_mcq: isMcq,
        p_rollups: rollups,
        p_now: effectiveNow,
      };
      if (expectedUpdatedAt) {
        rpcArgs.p_expected_updated_at = expectedUpdatedAt;
      }

      try {
        const checkedRes = await supabase.rpc("save_device_mark_checked", rpcArgs);
        if (
          !checkedRes.error &&
          Array.isArray(checkedRes.data) &&
          checkedRes.data.length > 0 &&
          "conflict" in checkedRes.data[0]
        ) {
          const rec = checkedRes.data[0] as {
            conflict?: boolean;
            row_data?: (Partial<Marks> & Record<string, unknown>) | null;
          };
          if (rec.conflict) {
            return {
              error: null,
              conflict: true,
              row: rec.row_data ?? (existing as Partial<Marks> & Record<string, unknown> | undefined),
            };
          }
          if (rec.row_data && typeof rec.row_data === "object") {
            return { error: null, row: rec.row_data };
          }
        }
        if (checkedRes.error && !isMissingRelationError(checkedRes.error)) {
          return { error: checkedRes.error };
        }
      } catch {
        /* fall back cleanly to legacy save_device_mark RPC in isolated tests or pre-migration deploys */
      }

      const { data, error } = await supabase.rpc("save_device_mark", rpcArgs);

      if (!error && Array.isArray(data) && data.length > 0 && data[0]?.subject_code) {
        const saved = data[0] as Partial<Marks> & Record<string, unknown>;
        if (expectedUpdatedAt && typeof saved.updated_at === "string") {
          const savedMs = Date.parse(saved.updated_at);
          const expectedMs = Date.parse(expectedUpdatedAt);
          const existingMs = existing?.updated_at ? Date.parse(existing.updated_at) : NaN;
          const effMs = Date.parse(effectiveNow);
          const unchangedExisting =
            Number.isFinite(existingMs) && Number.isFinite(savedMs) && savedMs === existingMs;
          if (
            Number.isFinite(savedMs) &&
            Number.isFinite(expectedMs) &&
            savedMs > expectedMs &&
            (unchangedExisting || (Number.isFinite(effMs) && savedMs < effMs))
          ) {
            return { error: null, conflict: true, row: saved };
          }
        }
        return { error: null, row: saved };
      }
      if (error && !isMissingRelationError(error)) {
        return { error };
      }
    } catch {
      /* fall back gracefully in isolated unit tests or pre-migration deploys */
    }
  }

  const { error } = await saveMarksPatch(supabase, profileId, subjectCode, patch, existing, effectiveNow);
  return { error };
}

/**
 * Allocates a short-lived 6-digit sync code hashed with HMAC-SHA256 under a random surrogate PK,
 * using atomic RPC when available and falling back to safe check-and-insert otherwise.
 */
export async function allocateSyncCode(
  supabase: SupabaseClient,
  profileId: string
): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + 10 * 60 * 1000).toISOString();

  if (Math.random() < 0.05) {
    const pruneBefore = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    void runAfterResponse(async () => {
      await supabase.from("sync_codes").delete().lt("expires_at", pruneBefore);
    });
  }

  if (typeof supabase?.rpc === "function") {
    let rpcMissing = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateSixDigitCode();
      const codeHash = hmacHex(code, "sync_code");
      const surrogateId = crypto.randomBytes(3).toString("hex");
      try {
        const { data, error } = await supabase.rpc("allocate_sync_code", {
          p_profile_id: profileId,
          p_code_hash: codeHash,
          p_surrogate_code: surrogateId,
          p_expires_at: expiresAt,
          p_now: nowIso,
        });
        if (error) {
          if (isMissingRelationError(error)) {
            rpcMissing = true;
            break;
          }
          logEvent("error", "sync_code_rpc_error", { error: error.message });
          return { ok: false, error: "Failed to create sync code" };
        }
        if (Array.isArray(data) && data.length > 0 && "allocated" in data[0]) {
          if (Boolean((data[0] as { allocated?: unknown }).allocated)) {
            return { ok: true, code };
          }
          continue;
        }
        rpcMissing = true;
        break;
      } catch {
        rpcMissing = true;
        break;
      }
    }
    if (!rpcMissing) {
      return { ok: false, error: "Could not allocate sync code" };
    }
  }

  // Fallback path for mocked Supabase stubs or pre-migration deploys
  const syncTable = supabase.from("sync_codes") as unknown as {
    update?: (patch: Record<string, unknown>) => {
      eq: (col: string, val: string) => {
        is: (col2: string, val2: null) => PromiseLike<unknown>;
      };
    };
  };
  if (typeof syncTable?.update === "function") {
    await Promise.resolve(
      syncTable.update({ used_at: nowIso }).eq("profile_id", profileId).is("used_at", null)
    ).catch(() => {});
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateSixDigitCode();
    const codeHash = hmacHex(code, "sync_code");

    const { data: activeCollision, error: checkErr } = await supabase
      .from("sync_codes")
      .select("code")
      .eq("code_hash", codeHash)
      .is("used_at", null)
      .gt("expires_at", nowIso)
      .limit(1)
      .maybeSingle();

    if (checkErr) {
      logEvent("error", "sync_code_collision_check_error", { error: checkErr.message });
      return { ok: false, error: "Failed to create sync code" };
    }
    if (activeCollision) {
      continue;
    }

    const surrogateId = crypto.randomBytes(3).toString("hex");
    const { error } = await supabase.from("sync_codes").insert({
      code: surrogateId,
      code_hash: codeHash,
      profile_id: profileId,
      expires_at: expiresAt,
    });
    if (!error) {
      return { ok: true, code };
    }
    if (!error.message.toLowerCase().includes("duplicate")) {
      logEvent("error", "sync_code_insert_error", { error: error.message });
      return { ok: false, error: "Failed to create sync code" };
    }
  }

  return { ok: false, error: "Could not allocate sync code" };
}
