import { NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "@/lib/server/auth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";

export const dynamic = "force-dynamic";

/**
 * Expires the HttpOnly device session cookie when a user explicitly resets
 * their local browser session so reload creates a fresh profile cleanly.
 */
export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!verifySameOrigin(req)) {
    logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/session/reset" });
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }
  if (!verifyJsonContentType(req)) {
    return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
  }

  const res = NextResponse.json(
    { ok: true },
    {
      headers: {
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "x-request-id": requestId,
      },
    }
  );
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}
