import "server-only";
import crypto from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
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
 * Allocates a short-lived 6-digit sync code hashed with HMAC-SHA256 under a random surrogate PK.
 */
export async function allocateSyncCode(
  supabase: SupabaseClient,
  profileId: string
): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
  const code = generateSixDigitCode();
  const codeHash = hmacHex(code, "sync_code");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  for (let attempt = 0; attempt < 5; attempt++) {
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
