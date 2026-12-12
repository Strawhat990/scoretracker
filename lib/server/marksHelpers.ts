import "server-only";
import crypto from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
import {
  MCQ_FIELDS,
  computeMcqClassParticipation,
  hasMcqPatchFields,
  isMcqSubject,
} from "@/lib/grading";
import { Marks } from "@/types";
import { generateSixDigitCode, hmacHex } from "./crypto";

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

type MarkField = (typeof MARK_FIELDS)[number];
type MarkValues = Partial<Record<MarkField, number | null>>;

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

/**
 * Merges a partial mark patch over an existing DB row without wiping untouched columns.
 */
export function buildMergedMarksRow(
  profileId: string,
  subjectCode: string,
  patch: MarkValues,
  existing: MarkValues | null | undefined,
  now: string
) {
  const merged: Record<string, string | number | null> = {
    profile_id: profileId,
    subject_code: subjectCode,
    updated_at: now,
  };
  for (const field of MARK_FIELDS) {
    merged[field] = field in patch ? patch[field] ?? null : existing?.[field] ?? null;
  }
  return merged;
}

/**
 * Updates only patched columns when a marks row already exists to prevent
 * concurrent partial saves from overwriting unrelated fields; falls back to
 * full upsert when creating the initial row.
 */
export async function saveMarksPatch(
  supabase: SupabaseClient,
  profileId: string,
  subjectCode: string,
  patch: MarkValues,
  existing: MarkValues | null | undefined,
  now: string
): Promise<{ error: { message: string } | null }> {
  if (existing) {
    return supabase
      .from("marks")
      .update({ ...patch, updated_at: now })
      .eq("profile_id", profileId)
      .eq("subject_code", subjectCode);
  }
  const merged = buildMergedMarksRow(profileId, subjectCode, patch, existing, now);
  return supabase
    .from("marks")
    .upsert(merged, { onConflict: "profile_id,subject_code" });
}

/**
 * Allocates a short-lived 6-digit sync code hashed with HMAC-SHA256 under a random surrogate PK,
 * verifying no active code collides on code_hash and probabilistically pruning expired codes.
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
    Promise.resolve(supabase.from("sync_codes").delete().lt("expires_at", pruneBefore)).catch(
      () => {}
    );
  }

  // Expire any prior unused sync codes for this profile to shrink guess window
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
      console.error("Sync code collision check error:", checkErr.message);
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
      console.error("Sync code insert error:", error.message);
      return { ok: false, error: "Failed to create sync code" };
    }
  }

  return { ok: false, error: "Could not allocate sync code" };
}
