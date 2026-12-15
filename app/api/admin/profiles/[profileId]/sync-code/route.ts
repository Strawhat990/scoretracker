import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { allocateSyncCode } from "@/lib/server/marksHelpers";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ profileId: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/profiles/[profileId]/sync-code" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const adminRl = checkMemoryRateLimit(`admin_mut:${admin.username}`, 120, 60);
    if (!adminRl.allowed) {
      return NextResponse.json(
        { error: "Too many admin actions. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(adminRl.retryAfterSeconds) } }
      );
    }

    const profileId = params.profileId?.trim();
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
      logEvent("error", "admin_sync_lookup_failed", {
        requestId,
        route: "/api/admin/profiles/[profileId]/sync-code",
        error: profErr.message,
      });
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

    await logSecurityEventBackground({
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
    logEvent("error", "admin_sync_code_error", {
      requestId,
      route: "/api/admin/profiles/[profileId]/sync-code",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
