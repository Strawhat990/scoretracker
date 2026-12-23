import "server-only";

const STATIC_ALLOWED_ORIGINS = new Set(
  [
    "https://scoretracker-lyart.vercel.app",
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : undefined,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",") : []),
  ]
    .filter(Boolean)
    .map((url) => {
      try {
        const parsed = new URL(String(url).trim());
        if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") {
          return "";
        }
        return parsed.origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean)
);

const HOST_HEADER_RE = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

function isAllowedOrigin(origin: string, req: Request): boolean {
  if (STATIC_ALLOWED_ORIGINS.has(origin)) return true;

  const extraOriginsRaw = process.env.ALLOWED_ORIGINS;
  if (extraOriginsRaw) {
    for (const candidate of extraOriginsRaw.split(",")) {
      try {
        if (!candidate.trim()) continue;
        const parsedCandidate = new URL(candidate.trim());
        if (process.env.NODE_ENV === "production" && parsedCandidate.protocol !== "https:") {
          continue;
        }
        if (parsedCandidate.origin === origin) {
          return true;
        }
      } catch {
        /* ignore malformed entry */
      }
    }
  }

  let reqUrlHost: string | undefined;
  try {
    reqUrlHost = new URL(req.url).host;
  } catch {
    reqUrlHost = undefined;
  }
  const rawHost =
    reqUrlHost ||
    (process.env.NODE_ENV !== "production" ? req.headers.get("host")?.trim() : undefined);

  if (rawHost && HOST_HEADER_RE.test(rawHost)) {
    try {
      const parsed = new URL(origin);
      if (parsed.host === rawHost) {
        if (process.env.NODE_ENV !== "production") return true;
        return parsed.protocol === "https:";
      }
    } catch {
      return false;
    }
  }

  if (process.env.NODE_ENV !== "production") {
    try {
      const parsed = new URL(origin);
      return (
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
      );
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Enforces same-origin requests on mutating endpoints to block CSRF.
 * In production, rejects mutations lacking Origin, Referer, and Sec-Fetch-Site.
 */
export function verifySameOrigin(req: Request): boolean {
  const secFetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
    return false;
  }

  const origin = req.headers.get("origin")?.trim();
  if (origin) {
    return isAllowedOrigin(origin, req);
  }

  const referer = req.headers.get("referer")?.trim();
  if (referer) {
    try {
      return isAllowedOrigin(new URL(referer).origin, req);
    } catch {
      return false;
    }
  }

  if (process.env.NODE_ENV === "production") {
    return secFetchSite === "same-origin";
  }

  return true;
}

/**
 * Enforces explicit same-origin or allowed Origin/Referer headers on sensitive
 * admin mutations in production (blocks stripped-header cross-site submissions).
 */
export function verifySameOriginStrict(req: Request): boolean {
  if (!verifySameOrigin(req)) return false;
  if (process.env.NODE_ENV !== "production") return true;

  const secFetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "same-origin") return true;

  const origin = req.headers.get("origin")?.trim();
  const referer = req.headers.get("referer")?.trim();
  return Boolean(origin || referer);
}

const DISALLOWED_FORM_MIME_RE =
  /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)(?:;|$)/i;

/**
 * Blocks simple-request HTML form MIME types on JSON mutation endpoints so
 * browsers cannot submit cross-site forms even without preflight.
 * When `Content-Type` is omitted, allows only empty-body requests (unless
 * `allowEmptyBody: false` is specified).
 */
export function verifyJsonContentType(
  req: Request,
  options: { allowEmptyBody?: boolean } = {}
): boolean {
  const rawType = req.headers.get("content-type")?.trim();
  if (!rawType) {
    if (options.allowEmptyBody === false) return false;
    const contentLen = req.headers.get("content-length");
    const parsedLen = contentLen !== null ? Number(contentLen) : NaN;
    const hasBody =
      req.body !== null ||
      (Number.isFinite(parsedLen) && parsedLen > 0) ||
      req.headers.has("transfer-encoding");
    return !hasBody;
  }
  if (DISALLOWED_FORM_MIME_RE.test(rawType)) return false;
  const baseType = rawType.split(";")[0]?.trim().toLowerCase() ?? "";
  return baseType === "application/json" || baseType.endsWith("+json");
}
