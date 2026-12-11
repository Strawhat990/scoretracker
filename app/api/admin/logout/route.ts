import { NextResponse } from "next/server";
import {
  clearAdminSessionCookie,
  requireAdminAsync,
  revokeAdminToken,
} from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifySameOriginStrict } from "@/lib/server/origin";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!verifySameOriginStrict(req)) {
    logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/admin/logout" });
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }

  const admin = await requireAdminAsync(req);
  if (admin) {
    await revokeAdminToken(admin.jti, admin.exp);
    await logSecurityEvent({
      eventType: "admin_logout",
      ipHash: getClientIpHash(req),
      metadata: { username: admin.username },
    });
  }

  const res = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } }
  );
  clearAdminSessionCookie(res);
  return res;
}
