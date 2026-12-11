import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { EXTRA_MAX, extraMarkPatchSchema, isExtraKey, readJsonBody } from "@/lib/server/validation";

export async function PUT(
  req: Request,
  context: { params: { type: string } }
) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    const auth = await authenticateDevice(req);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const type = context.params.type?.trim();
    if (!type || !isExtraKey(type)) {
      return NextResponse.json({ error: "Invalid extra mark type" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }
    const rawBody = bodyResult.data;

    const parsed = extraMarkPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid mark value" }, { status: 400 });
    }

    const maxAllowed = EXTRA_MAX[type];
    if (parsed.data.marks !== null && parsed.data.marks > maxAllowed) {
      return NextResponse.json(
        { error: `Marks for ${type} cannot exceed ${maxAllowed}` },
        { status: 400 }
      );
    }

    const burstRl = checkMemoryRateLimit(`extra_write:${auth.deviceId}`, 60, 60);
    if (!burstRl.allowed) {
      return NextResponse.json(
        { error: "Too many save requests. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(burstRl.retryAfterSeconds) } }
      );
    }

    const supabase = getSupabaseAdmin();
    const now = new Date().toISOString();

    const { error } = await supabase.from("extra_marks").upsert(
      {
        profile_id: auth.profileId,
        type,
        marks: parsed.data.marks,
        updated_at: now,
      },
      { onConflict: "profile_id,type" }
    );

    if (error) {
      console.error("Extra marks upsert error:", error.message);
      return NextResponse.json({ error: "Failed to save marks" }, { status: 500 });
    }

    return NextResponse.json({ ok: true, updatedAt: now });
  } catch (err) {
    console.error("PUT /api/extra-marks/[type] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
