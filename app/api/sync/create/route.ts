import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { allocateSyncCode } from "@/lib/server/marksHelpers";
import { verifySameOrigin } from "@/lib/server/origin";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";

export async function POST(req: Request) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rl = await checkRateLimit(`sync_create:${auth.profileId}`, 10, 900);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many sync codes generated. Please wait a few minutes." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();
    const allocated = await allocateSyncCode(supabase, auth.profileId);
    if (!allocated.ok) {
      return NextResponse.json({ error: allocated.error }, { status: 500 });
    }
    const code = allocated.code;

    await logSecurityEvent({
      eventType: "sync_code_created",
      profileId: auth.profileId,
      deviceId: auth.deviceId,
      ipHash: getClientIpHash(req),
    });

    return NextResponse.json({ code, expiresInSeconds: 600 });
  } catch (err) {
    console.error("POST /api/sync/create error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
