import { NextResponse } from "next/server";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { readJsonBody, webVitalSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const requestId = getRequestId(req);

  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }
  if (!verifyJsonContentType(req)) {
    return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
  }

  let ipHash = "unknown";
  try {
    ipHash = getClientIpHash(req);
  } catch {
    /* allow tests without SESSION_SIGNING_SECRET if needed */
  }

  const rl = checkMemoryRateLimit(`vitals:${ipHash}`, 60, 60);
  if (!rl.allowed) {
    return new NextResponse(null, {
      status: 429,
      headers: {
        "Retry-After": String(rl.retryAfterSeconds),
        "Cache-Control": "private, no-store",
      },
    });
  }

  const bodyResult = await readJsonBody(req, { maxBytes: 2048 });
  if (!bodyResult.ok) {
    return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
  }

  const parsed = webVitalSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid web vital payload" }, { status: 400 });
  }

  logEvent("info", "web_vital", {
    requestId,
    route: "/api/vitals",
    metric: parsed.data.name,
    value: Number(parsed.data.value.toFixed(2)),
    rating: parsed.data.rating ?? "unknown",
    path: parsed.data.path ?? "/",
    navigationType: parsed.data.navigationType ?? "navigate",
  });

  return new NextResponse(null, {
    status: 204,
    headers: {
      "Cache-Control": "private, no-store",
      "x-request-id": requestId,
    },
  });
}
