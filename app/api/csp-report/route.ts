import { NextResponse } from "next/server";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";

export const dynamic = "force-dynamic";

const MAX_CSP_REPORT_BYTES = 4096;
const ALLOWED_REPORT_CT_RE =
  /^(application\/csp-report|application\/reports\+json|application\/json)(?:;|$)/i;

function sanitizeReportUri(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const trimmed = raw.trim().slice(0, 300);
  if (/^data:/i.test(trimmed)) return "data:[redacted]";
  if (/^blob:/i.test(trimmed)) return "blob:[redacted]";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return trimmed.split("?")[0]?.split("#")[0]?.slice(0, 200);
  }
}

function sanitizeDirectiveLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, " ").trim().slice(0, 80) || undefined;
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  const ct = req.headers.get("content-type")?.trim();
  if (ct && !ALLOWED_REPORT_CT_RE.test(ct)) {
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

  const contentLen = req.headers.get("content-length");
  if (contentLen !== null) {
    const len = Number(contentLen);
    if (Number.isFinite(len) && len > MAX_CSP_REPORT_BYTES) {
      return new NextResponse(null, { status: 413 });
    }
  }

  let rawText = "";
  if (req.body && typeof req.body.getReader === "function") {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          totalBytes += value.byteLength;
          if (totalBytes > MAX_CSP_REPORT_BYTES) {
            await reader.cancel().catch(() => {});
            return new NextResponse(null, { status: 413 });
          }
          chunks.push(value);
        }
      }
    } catch {
      return new NextResponse(null, { status: 400 });
    }
    rawText = Buffer.concat(chunks, totalBytes).toString("utf8");
  } else {
    try {
      rawText = await req.text();
    } catch {
      return new NextResponse(null, { status: 400 });
    }

    if (Buffer.byteLength(rawText, "utf8") > MAX_CSP_REPORT_BYTES) {
      return new NextResponse(null, { status: 413 });
    }
  }
  if (!rawText.trim()) {
    return new NextResponse(null, { status: 204 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText, (key, value) =>
      key === "__proto__" || key === "constructor" || key === "prototype" ? undefined : value
    );
  } catch {
    return new NextResponse(null, { status: 400 });
  }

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
