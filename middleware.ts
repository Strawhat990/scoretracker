import { NextRequest, NextResponse } from "next/server";

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

const FIREBASE_PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export interface CspFirebaseOptions {
  enabled: boolean;
  projectId: string;
  authDomain?: string;
  emulatorUrl?: string;
}

function resolveFirebaseCspOptions(): CspFirebaseOptions | null {
  if (
    process.env.GOOGLE_AUTH_ENABLED !== "1" ||
    process.env.GOOGLE_AUTH_PROVIDER?.trim().toLowerCase() !== "firebase"
  ) {
    return null;
  }
  const projectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    ""
  ).trim();
  if (!FIREBASE_PROJECT_ID_RE.test(projectId)) {
    return null;
  }
  return {
    enabled: true,
    projectId,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() || undefined,
    emulatorUrl: process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_URL?.trim() || undefined,
  };
}

function parseLocalEmulatorOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return parsed.origin;
    }
  } catch {
    /* ignore malformed optional emulator URL */
  }
  return null;
}

export function buildCspHeader(
  nonce: string,
  isDev = process.env.NODE_ENV !== "production",
  firebaseOverride?: CspFirebaseOptions | null
): string {
  const fb = firebaseOverride === undefined ? resolveFirebaseCspOptions() : firebaseOverride;
  const connectSources = ["'self'"];
  if (isDev) {
    connectSources.push("ws:", "wss:");
  }
  let frameSrc = "'none'";

  if (fb?.enabled && FIREBASE_PROJECT_ID_RE.test(fb.projectId)) {
    connectSources.push(
      "https://identitytoolkit.googleapis.com",
      "https://securetoken.googleapis.com",
      "https://apis.google.com"
    );
    const frameSources = ["'self'"];
    const fbHost = `https://${fb.projectId}.firebaseapp.com`;
    const authDomain = fb.authDomain?.trim().toLowerCase() ?? "";
    const usesCrossOriginFbDomain =
      isDev ||
      authDomain === `${fb.projectId}.firebaseapp.com` ||
      authDomain.endsWith(".firebaseapp.com");
    if (usesCrossOriginFbDomain) {
      connectSources.push(fbHost);
      frameSources.push(fbHost);
    }
    if (isDev) {
      const emulatorOrigin = parseLocalEmulatorOrigin(fb.emulatorUrl);
      if (emulatorOrigin) {
        connectSources.push(emulatorOrigin);
        frameSources.push(emulatorOrigin);
      }
    }
    frameSrc = frameSources.join(" ");
  }

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    `frame-src ${frameSrc}`,
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "report-uri /api/csp-report",
    "report-to csp-endpoint",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

export function middleware(request: NextRequest) {
  const nonce = generateNonce();
  const csp = buildCspHeader(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    "/((?!api/|_next/static/|_next/image/|__/auth/|favicon\\.ico|icon\\.png|apple-icon\\.png|opengraph-image\\.png|robots\\.txt|sitemap\\.xml|manifest\\.webmanifest|sw\\.js|\\.well-known/).*)",
  ],
};
