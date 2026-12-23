import { NextResponse } from "next/server";
import { attachAdminSessionCookie, verifyAdminCredentialsAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getAdminEnv } from "@/lib/server/env";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit, isRateLimited } from "@/lib/server/rateLimit";
import { verifyTotpCodeAsync } from "@/lib/server/totp";
import { adminLoginSchema, readJsonBody } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/login" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }

    const adminEnv = getAdminEnv();
    if (!adminEnv) {
      return NextResponse.json(
        { error: "Admin authentication is not configured" },
        { status: 503 }
      );
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`admin_login_mem:${ipHash}`, 15, 60);
    if (!memRl.allowed) {
      logEvent("warn", "rate_limit_exceeded", {
        requestId,
        route: "/api/admin/login",
        ipTag: ipHash.slice(0, 12),
        layer: "memory",
        retryAfter: memRl.retryAfterSeconds,
      });
      return NextResponse.json(
        { error: "Too many login attempts. Please wait briefly." },
        {
          status: 429,
          headers: {
            "Retry-After": String(memRl.retryAfterSeconds),
            "Cache-Control": "no-store",
            "x-request-id": requestId,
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

    const [ipRl, globalFailRl, globalBurstRl] = await Promise.all([
      checkRateLimit(`admin_login_ip:${ipHash}`, 5, 900, true),
      isRateLimited("admin_login_fail_global", 100, 900, false),
      checkRateLimit("admin_login_global", 250, 900, true),
    ]);

    if (!ipRl.allowed || !globalFailRl.allowed || !globalBurstRl.allowed) {
      const retryAfter = Math.max(
        ipRl.retryAfterSeconds,
        globalFailRl.retryAfterSeconds,
        globalBurstRl.retryAfterSeconds
      );
      await logSecurityEventBackground({
        eventType: "admin_login_blocked",
        ipHash,
        metadata: { retryAfter },
      });
      logEvent("warn", "rate_limit_exceeded", {
        requestId,
        route: "/api/admin/login",
        ipTag: ipHash.slice(0, 12),
        layer: "db",
        retryAfter,
      });
      return NextResponse.json(
        { error: "Too many login attempts. Please wait 15 minutes." },
        {
          status: 429,
          headers: {
            "Retry-After": String(retryAfter),
            "Cache-Control": "no-store",
            "x-request-id": requestId,
          },
        }
      );
    }

    const credentialsOk = await verifyAdminCredentialsAsync(
      parsed.data.username,
      parsed.data.password,
      adminEnv
    );
    const totpOk = adminEnv.adminTotpSecret
      ? await verifyTotpCodeAsync(adminEnv.adminTotpSecret, parsed.data.totp ?? "", {
          enforceReplay: credentialsOk,
        })
      : true;

    if (!credentialsOk || !totpOk) {
      await checkRateLimit("admin_login_fail_global", 100, 900, false);
      await logSecurityEventBackground({
        eventType: "admin_login_failed",
        ipHash,
        metadata: {
          usernameLength: parsed.data.username.length,
          totpRequired: Boolean(adminEnv.adminTotpSecret),
          totpProvided: Boolean(parsed.data.totp),
        },
      });
      logEvent("warn", "admin_login_failed", {
        requestId,
        route: "/api/admin/login",
        ipTag: ipHash.slice(0, 12),
        durationMs: Date.now() - startedAt,
      });
      return NextResponse.json(
        { error: "Invalid username or password" },
        { status: 401, headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
      );
    }

    await logSecurityEventBackground({
      eventType: "admin_login_succeeded",
      ipHash,
      metadata: {
        username: adminEnv.adminUsername,
        mfaVerified: Boolean(adminEnv.adminTotpSecret),
      },
    });
    logEvent("info", "admin_login_succeeded", {
      requestId,
      route: "/api/admin/login",
      mfaVerified: Boolean(adminEnv.adminTotpSecret),
      durationMs: Date.now() - startedAt,
    });

    const res = NextResponse.json(
      { ok: true, username: adminEnv.adminUsername },
      { headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
    );
    attachAdminSessionCookie(res, adminEnv.adminUsername);
    return res;
  } catch (err) {
    logEvent("error", "admin_login_error", {
      requestId,
      route: "/api/admin/login",
      durationMs: Date.now() - startedAt,
      err,
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500, headers: { "x-request-id": requestId } }
    );
  }
}
