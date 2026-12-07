import { NextResponse } from "next/server";
import { clearAdminSessionCookie, requireAdmin } from "@/lib/server/adminAuth";
import { logSecurityEvent } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { verifySameOrigin } from "@/lib/server/origin";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }

  const admin = requireAdmin(req);
  if (admin) {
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
