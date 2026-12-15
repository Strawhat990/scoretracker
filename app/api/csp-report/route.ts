import { NextResponse } from "next/server";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { readJsonBody } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

const MAX_CSP_REPORT_BYTES = 4096;
const ALLOWED_REPORT_CT_RE =
  /^(application\/csp-report|application\/reports\+json|application\/json)(?:;|$)/i;

function sanitizeReportUri(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const cleaned = raw
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\r\n\x00-\x1f\x7f-\x9f]/g, "")
    .trim()
    .slice(0, 300);
  if (!cleaned) return undefined;
  if (/^data:/i.test(cleaned)) return "data:[redacted]";
  if (/^blob:/i.test(cleaned)) return "blob:[redacted]";
  try {
    const parsed = new URL(cleaned);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return cleaned.split("?")[0]?.split("#")[0]?.slice(0, 200) || undefined;
  }
}

function sanitizeDirectiveLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, " ").trim().slice(0, 80) || undefined;
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  const ct = req.headers.get("content-type")?.trim();
  if (!ct || !ALLOWED_REPORT_CT_RE.test(ct)) {
    return new NextResponse(null, { status: 415 });
  }

  let ipHash = "unknown";
  try {
    ipHash = getClientIpHash(req);
  } catch {
    /* ignore missing secret in isolated unit tests */
  }

  const rl = checkMemoryRateLimit(`csp_report:${ipHash}`, 20, 60);
  if (!rl.allowed) {
    return new NextResponse(null, {
      status: 429,
      headers: { "Retry-After": String(rl.retryAfterSeconds) },
    });
  }

  const bodyResult = await readJsonBody(req, {
    maxBytes: MAX_CSP_REPORT_BYTES,
    allowEmpty: true,
    maxDepth: 8,
    maxNodes: 128,
    maxKeys: 64,
  });
  if (!bodyResult.ok) {
    return new NextResponse(null, { status: bodyResult.status });
  }
  if (bodyResult.empty) {
    return new NextResponse(null, { status: 204 });
  }
  const parsed = bodyResult.data;

  let reportBody: Record<string, unknown> | null = null;
  if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "object" && parsed[0] !== null) {
    const first = parsed[0] as Record<string, unknown>;
    if (first.body && typeof first.body === "object") {
      reportBody = first.body as Record<string, unknown>;
    }
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (obj["csp-report"] && typeof obj["csp-report"] === "object") {
      reportBody = obj["csp-report"] as Record<string, unknown>;
    } else {
      reportBody = obj;
    }
  }

  if (reportBody) {
    logEvent("warn", "csp_violation", {
      requestId,
      route: "/api/csp-report",
      ipTag: ipHash.slice(0, 12),
      violatedDirective: sanitizeDirectiveLabel(
        reportBody["violated-directive"] ?? reportBody["violatedDirective"] ?? reportBody["effectiveDirective"]
      ),
      effectiveDirective: sanitizeDirectiveLabel(
        reportBody["effective-directive"] ?? reportBody["effectiveDirective"]
      ),
      blockedUri: sanitizeReportUri(reportBody["blocked-uri"] ?? reportBody["blockedURL"]),
      documentUri: sanitizeReportUri(reportBody["document-uri"] ?? reportBody["documentURL"]),
      disposition: sanitizeDirectiveLabel(reportBody["disposition"]),
    });
  }

  return new NextResponse(null, {
    status: 204,
    headers: {
      "Cache-Control": "private, no-store",
      "x-request-id": requestId,
    },
  });
}
