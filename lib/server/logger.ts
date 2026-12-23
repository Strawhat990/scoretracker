import "server-only";
import crypto from "crypto";
import { NextResponse } from "next/server";

export type LogLevel = "info" | "warn" | "error";

const REDACT_KEY_RE =
  /^(?:pin|email|password|secret|token|cookie|authorization|session|sub|provider_?sub|google_?email|sender_?email|sender_?name|admin_?notes|reg_?no|sync_?code|recovery_?(?:key|pin)|id_?token|access_?token|refresh_?token|code_?verifier|device_?secret|totp.*|.*(?:password|secret|token|hash|pepper|passphrase|credential|private_?key|api_?key|email|provider_?sub|code_?verifier))$/i;
const SAFE_STATUS_KEY_RE =
  /^(?:hasRecoveryPin|hasRecoveryKey|hasGoogleLink|hasPinLocked|emailSent|emailEnabled|totpRequired|totpProvided|mfaVerified|secretMatches|svValid)$/i;
const REQUEST_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const LOG_CTRL_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E]/g;

function scrubLogString(raw: string, maxLen = 500): string {
  const cleaned = raw
    .replace(ANSI_ESCAPE_RE, "")
    .replace(LOG_CTRL_RE, " ")
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgres://[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\bre_[A-Za-z0-9_]{8,}/g, "re_[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "jwt.[REDACTED]");
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export function sanitizeLogValue(key: string, value: unknown, depth = 0): unknown {
  if (!SAFE_STATUS_KEY_RE.test(key) && REDACT_KEY_RE.test(key)) {
    return "[REDACTED]";
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return scrubLogString(value, 500);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: scrubLogString(value.name || "Error", 80),
      message: scrubLogString(value.message || "", 500),
    };
  }
  if (depth >= 3) return "[Truncated]";
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogValue(key, item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[scrubLogString(k, 64)] = sanitizeLogValue(k, v, depth + 1);
    }
    return out;
  }
  return scrubLogString(String(value), 200);
}

export function sanitizeLogContext(context: Record<string, unknown> = {}): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(context).slice(0, 30)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    sanitized[scrubLogString(k, 64)] = sanitizeLogValue(k, v);
  }
  return sanitized;
}

/**
 * Extracts a bounded correlation ID from proxy headers or generates a fresh UUID.
 */
export function getRequestId(req?: Request): string {
  if (req) {
    const vercelId = req.headers.get("x-vercel-id")?.trim();
    if (vercelId && REQUEST_ID_RE.test(vercelId)) return vercelId;
    if (!process.env.VERCEL) {
      const headerId = req.headers.get("x-request-id")?.trim();
      if (headerId && REQUEST_ID_RE.test(headerId)) return headerId;
    }
  }
  return crypto.randomUUID();
}

/**
 * Emits single-line structured JSON logs for Vercel Runtime Logs & Log Drains.
 */
export function logEvent(
  level: LogLevel,
  event: string,
  context: Record<string, unknown> = {}
): void {
  const sanitized: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    event: scrubLogString(event, 80),
    ...sanitizeLogContext(context),
  };
  const line = JSON.stringify(sanitized);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export function jsonErrorResponse(
  error: string,
  status: number,
  req?: Request,
  extraHeaders?: Record<string, string>
): NextResponse {
  const requestId = getRequestId(req);
  return NextResponse.json(
    { error },
    {
      status,
      headers: {
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "x-request-id": requestId,
        ...extraHeaders,
      },
    }
  );
}
