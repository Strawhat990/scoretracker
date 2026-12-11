import { NextResponse } from "next/server";
import { attachAdminSessionCookie, verifyAdminCredentials } from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getAdminEnv } from "@/lib/server/env";
import { verifySameOrigin } from "@/lib/server/origin";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { adminLoginSchema, readJsonBody } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }

    const adminEnv = getAdminEnv();
    if (!adminEnv) {
      return NextResponse.json(
        { error: "Admin authentication is not configured" },
        { status: 503 }
      );
    }

    const ipHash = getClientIpHash(req);
    const [ipRl, globalRl] = await Promise.all([
      checkRateLimit(`admin_login_ip:${ipHash}`, 5, 900, true),
      checkRateLimit("admin_login_global", 25, 900, true),
    ]);

    if (!ipRl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(ipRl.retryAfterSeconds, globalRl.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many login attempts. Please wait 15 minutes." },
        {
          status: 429,
          headers: {
            "Retry-After": String(retryAfter),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 8192 });
    if (!bodyResult.ok) {
      return NextResponse.json(
        { error: bodyResult.error },
        { status: bodyResult.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    const rawBody = bodyResult.data;

    const parsed = adminLoginSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Username and password are required" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const ok = verifyAdminCredentials(parsed.data.username, parsed.data.password, adminEnv);
    if (!ok) {
      await logSecurityEvent({
        eventType: "admin_login_failed",
        ipHash,
        metadata: { usernameLength: parsed.data.username.length },
      });
      return NextResponse.json(
        { error: "Invalid username or password" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    await logSecurityEvent({
      eventType: "admin_login_succeeded",
      ipHash,
      metadata: { username: adminEnv.adminUsername },
    });

    const res = NextResponse.json(
      { ok: true, username: adminEnv.adminUsername },
      { headers: { "Cache-Control": "no-store" } }
    );
    attachAdminSessionCookie(res, adminEnv.adminUsername);
    return res;
  } catch (err) {
    console.error("POST /api/admin/login error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
