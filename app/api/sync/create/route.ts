import { NextResponse } from "next/server";
import crypto from "crypto";
import { authenticateDevice } from "@/lib/server/auth";
import { logSecurityEvent } from "@/lib/server/audit";
import { verifySameOrigin } from "@/lib/server/origin";
import {
  generateSixDigitCode,
  getClientIpHash,
  hmacHex,
} from "@/lib/server/crypto";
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

    const code = generateSixDigitCode();
    const codeHash = hmacHex(code, "sync_code");
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const supabase = getSupabaseAdmin();

    // Store a random 6-char hex surrogate in `code` PK so plaintext code is never persisted
    let inserted = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const surrogateId = crypto.randomBytes(3).toString("hex");
      const { error } = await supabase.from("sync_codes").insert({
        code: surrogateId,
        code_hash: codeHash,
        profile_id: auth.profileId,
        expires_at: expiresAt,
      });
      if (!error) {
        inserted = true;
        break;
      }
      if (!error.message.toLowerCase().includes("duplicate")) {
        console.error("Sync code insert error:", error.message);
        return NextResponse.json({ error: "Failed to create sync code" }, { status: 500 });
      }
    }

    if (!inserted) {
      return NextResponse.json({ error: "Could not allocate sync code" }, { status: 500 });
    }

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
