import "server-only";
import { SupabaseClient } from "@supabase/supabase-js";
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
