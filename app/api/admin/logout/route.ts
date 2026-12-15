import { NextResponse } from "next/server";
import {
  clearAdminSessionCookie,
  requireAdminAsync,
  revokeAdminToken,
} from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/logout" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }

    const admin = await requireAdminAsync(req);
    if (admin) {
      const revoked = await revokeAdminToken(admin.jti, admin.exp);
      if (!revoked.ok) {
        logEvent("error", "admin_logout_revocation_failed", {
          requestId,
          route: "/api/admin/logout",
          username: admin.username,
        });
      }
      await logSecurityEvent({
        eventType: "admin_logout",
        ipHash: getClientIpHash(req),
        metadata: { username: admin.username, revokedPersisted: revoked.ok },
      });
    }

    const res = NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
    );
    clearAdminSessionCookie(res);
    return res;
  } catch (err) {
    logEvent("error", "admin_logout_error", {
      requestId,
      route: "/api/admin/logout",
      err,
    });
    const res = NextResponse.json(
      { error: "Failed to sign out cleanly" },
      { status: 500, headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
    );
    clearAdminSessionCookie(res);
    return res;
  }
}
