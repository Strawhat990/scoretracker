import { NextResponse } from "next/server";
import crypto from "crypto";
import { requireAdmin } from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import {
  generateSixDigitCode,
  getClientIpHash,
  hmacHex,
} from "@/lib/server/crypto";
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
    const admin = requireAdmin(req);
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

    const code = generateSixDigitCode();
    const codeHash = hmacHex(code, "sync_code");
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    let inserted = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const surrogateId = crypto.randomBytes(3).toString("hex");
      const { error } = await supabase.from("sync_codes").insert({
        code: surrogateId,
        code_hash: codeHash,
        profile_id: profileId,
        expires_at: expiresAt,
      });
      if (!error) {
        inserted = true;
        break;
      }
      if (!error.message.toLowerCase().includes("duplicate")) {
        console.error("Admin sync insert error:", error.message);
        return NextResponse.json({ error: "Failed to create sync code" }, { status: 500 });
      }
    }

    if (!inserted) {
      return NextResponse.json({ error: "Could not allocate sync code" }, { status: 500 });
    }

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
