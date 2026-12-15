import "server-only";
import { SupabaseClient } from "@supabase/supabase-js";
import { isMissingRelationError } from "./marksHelpers";
import { canonicalFoldLower, escapeLikeExact } from "./normalize";

/**
 * Checks whether `regNo` is already claimed by another profile (case/Unicode folded),
 * allowing updates that preserve the target profile's own existing registration number.
 */
export async function checkRegNoCollision(
  supabase: SupabaseClient,
  targetProfileId: string,
  regNo: string,
  knownCurrentRegNo?: string | null
): Promise<{ ok: true; collision: boolean } | { ok: false; error: string }> {
  const targetFolded = canonicalFoldLower(regNo);

  const [currentResult, dupResult] = await Promise.all([
    knownCurrentRegNo === undefined
      ? supabase
          .from("profiles")
          .select("reg_no")
          .eq("id", targetProfileId)
          .maybeSingle()
      : Promise.resolve({ data: { reg_no: knownCurrentRegNo }, error: null }),
    supabase
      .from("profiles")
      .select("id, reg_no")
      .neq("id", targetProfileId)
      .ilike("reg_no", escapeLikeExact(regNo))
      .limit(10),
  ]);

  if (currentResult.error || dupResult.error) {
    return {
      ok: false,
      error:
        currentResult.error?.message ??
        dupResult.error?.message ??
        "Failed to verify registration number",
    };
  }

  const currentRegNo = currentResult.data?.reg_no;
  const currentFolded = currentRegNo ? canonicalFoldLower(currentRegNo) : null;
  const hasOtherOwner = (dupResult.data ?? []).some(
    (row) => row.reg_no && canonicalFoldLower(row.reg_no) === targetFolded
  );

  return {
    ok: true,
    collision: hasOtherOwner && currentFolded !== targetFolded,
  };
}

export interface SaveProfileUpdateInput {
  profileId: string;
  name?: string | null;
  reg_no?: string | null;
  knownCurrentRegNo?: string | null;
  pinHash?: string | null;
  clearPin?: boolean;
  clearRecoveryKey?: boolean;
  now: string;
}

export type SaveProfileUpdateResult =
  | { ok: true }
  | { ok: false; status: 404 | 409 | 500; error: string };

/**
 * Saves profile updates atomically via `update_profile_safe` (advisory-locked
 * `reg_no` collision check + PIN failure-budget reset), falling back cleanly
 * when the migration RPC is absent or mocked in unit tests.
 */
export async function saveProfileUpdate(
  supabase: SupabaseClient,
  input: SaveProfileUpdateInput
): Promise<SaveProfileUpdateResult> {
  const setName = input.name !== undefined;
  const setRegNo = input.reg_no !== undefined;
  const setPin = Boolean(input.clearPin) || input.pinHash !== undefined;
  const nextPinHash = input.clearPin ? null : (input.pinHash ?? null);
  const clearKey = Boolean(input.clearRecoveryKey);

  if (typeof supabase?.rpc === "function") {
    try {
      const { data: rpcRows, error: rpcErr } = await supabase.rpc("update_profile_safe", {
        p_profile_id: input.profileId,
        p_set_name: setName,
        p_name: setName ? (input.name || null) : null,
        p_set_reg_no: setRegNo,
        p_reg_no: setRegNo ? (input.reg_no || null) : null,
        p_set_pin: setPin,
        p_pin_hash: nextPinHash,
        p_clear_key: clearKey,
        p_now: input.now,
      });
      if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0 && "collision" in rpcRows[0]) {
        const row = rpcRows[0] as { updated?: boolean; collision?: boolean };
        if (row.collision) {
          return {
            ok: false,
            status: 409,
            error: "That registration number is already linked to another profile.",
          };
        }
        if (!row.updated) {
          return { ok: false, status: 404, error: "Profile not found" };
        }
        return { ok: true };
      }
      if (rpcErr && !isMissingRelationError(rpcErr)) {
        return { ok: false, status: 500, error: rpcErr.message };
      }
    } catch {
      /* fall back cleanly to query path in isolated tests or pre-migration deploys */
    }
  }

  if (input.reg_no) {
    const collisionCheck = await checkRegNoCollision(
      supabase,
      input.profileId,
      input.reg_no,
      input.knownCurrentRegNo
    );
    if (!collisionCheck.ok) {
      return { ok: false, status: 500, error: collisionCheck.error };
    }
    if (collisionCheck.collision) {
      return {
        ok: false,
        status: 409,
        error: "That registration number is already linked to another profile.",
      };
    }
  }

  const updatePayload: Record<string, unknown> = { updated_at: input.now };
  if (setName) updatePayload.name = input.name || null;
  if (setRegNo) updatePayload.reg_no = input.reg_no || null;
  if (setPin) {
    updatePayload.recovery_pin_hash = nextPinHash;
    updatePayload.recovery_pin_failed_attempts = 0;
    updatePayload.recovery_pin_locked_at = null;
  }
  if (clearKey) {
    updatePayload.recovery_key_hash = null;
  }

  let { error } = await supabase.from("profiles").update(updatePayload).eq("id", input.profileId);
  if (error && setPin && isMissingRelationError(error)) {
    const legacyPayload = { ...updatePayload };
    delete legacyPayload.recovery_pin_failed_attempts;
    delete legacyPayload.recovery_pin_locked_at;
    ({ error } = await supabase.from("profiles").update(legacyPayload).eq("id", input.profileId));
  }

  if (error) {
    return { ok: false, status: 500, error: error.message };
  }
  return { ok: true };
}
