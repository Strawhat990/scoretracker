import "server-only";
import crypto from "crypto";
import { NextResponse } from "next/server";

export type LogLevel = "info" | "warn" | "error";

const REDACT_KEY_RE =
  /password|secret|token|cookie|authorization|recovery_?key|recovery_?pin|totp|hash|sender_?email|reg_?no|^email$/i;
const REQUEST_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

function sanitizeValue(key: string, value: unknown, depth = 0): unknown {
  if (REDACT_KEY_RE.test(key)) {
    return "[REDACTED]";
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message.slice(0, 500),
    };
  }
  if (depth >= 3) return "[Truncated]";
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(key, item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      out[k] = sanitizeValue(k, v, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, 200);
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
    event,
  };
  for (const [k, v] of Object.entries(context)) {
    sanitized[k] = sanitizeValue(k, v);
  }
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
