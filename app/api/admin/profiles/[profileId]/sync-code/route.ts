import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { allocateSyncCode } from "@/lib/server/marksHelpers";
import { verifySameOrigin } from "@/lib/server/origin";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: { profileId: string } }
) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const profileId = context.params.profileId?.trim();
    if (!uuidSchema.safeParse(profileId).success) {
      return NextResponse.json({ error: "Invalid profile ID" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: profile, error: profErr } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", profileId)
      .maybeSingle();

    if (profErr) {
      console.error("Admin sync lookup error:", profErr.message);
      return NextResponse.json({ error: "Failed to verify profile" }, { status: 500 });
    }
    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    const allocated = await allocateSyncCode(supabase, profileId);
    if (!allocated.ok) {
      return NextResponse.json({ error: allocated.error }, { status: 500 });
    }
    const code = allocated.code;

    await logSecurityEvent({
      eventType: "admin_sync_code_created",
      profileId,
      ipHash: getClientIpHash(req),
      metadata: { admin: admin.username },
    });

    return NextResponse.json(
      { code, expiresInSeconds: 600 },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("POST /api/admin/profiles/[profileId]/sync-code error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
