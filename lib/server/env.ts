import "server-only";
import { canonicalizeIdentifier } from "./normalize";

const BASE32_RE = /^[A-Z2-7]{16,}$/;
const EMAIL_LIKE_RE = /[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/;

function parsePreviousSessionSecrets(activeSecret: string): string[] {
  const raw = process.env.SESSION_SIGNING_SECRET_PREVIOUS?.trim();
  if (!raw) return [];
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry.length < 32) {
      throw new Error("SESSION_SIGNING_SECRET_PREVIOUS entries must be at least 32 characters");
    }
  }
  return Array.from(new Set(entries)).filter((s) => s !== activeSecret);
}

export function getServerEnv() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const sessionSecret = process.env.SESSION_SIGNING_SECRET;
  const explicitRecoveryPepper = process.env.RECOVERY_KEY_PEPPER?.trim();
  const explicitPinPepper = process.env.PIN_HASH_PEPPER?.trim();

  if (!supabaseUrl) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL");
  }
  if (!serviceRoleKey) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");
  }
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("Missing or short SESSION_SIGNING_SECRET (min 32 chars)");
  }
  if (explicitRecoveryPepper && explicitRecoveryPepper.length < 32) {
    throw new Error("RECOVERY_KEY_PEPPER must be at least 32 characters when configured");
  }
  if (explicitPinPepper && explicitPinPepper.length < 32) {
    throw new Error("PIN_HASH_PEPPER must be at least 32 characters when configured");
  }

  const previousSessionSecrets = parsePreviousSessionSecrets(sessionSecret);
  const recoveryKeyPepper = explicitRecoveryPepper || sessionSecret;
  const pinHashPepper = explicitPinPepper || recoveryKeyPepper;
  const legacyPinHashSecrets = Array.from(
    new Set(
      [
        explicitPinPepper ? recoveryKeyPepper : null,
        explicitRecoveryPepper ? sessionSecret : null,
      ].filter((s): s is string => Boolean(s) && s !== pinHashPepper)
    )
  );

  return {
    supabaseUrl,
    serviceRoleKey,
    sessionSecret,
    previousSessionSecrets,
    recoveryKeyPepper,
    legacyRecoveryKeySecret: explicitRecoveryPepper ? sessionSecret : null,
    pinHashPepper,
    legacyPinHashSecrets,
  };
}

export interface AdminEnv {
  adminUsername: string;
  adminPasswordHash: string;
  sessionSecret: string;
  previousSessionSecrets?: string[];
  adminTotpSecret?: string;
}

export function getAdminEnv(): AdminEnv | null {
  const rawUsername = process.env.ADMIN_USERNAME;
  const adminUsername = rawUsername ? canonicalizeIdentifier(rawUsername) : "";
  const adminPasswordHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  const sessionSecret = process.env.SESSION_SIGNING_SECRET;
  const adminTotpSecret = process.env.ADMIN_TOTP_SECRET?.trim() || undefined;
  const requireTotp = process.env.REQUIRE_ADMIN_TOTP === "1";

  if (
    !adminUsername ||
    !adminPasswordHash ||
    !adminPasswordHash.startsWith("scrypt:") ||
    !sessionSecret ||
    sessionSecret.length < 32
  ) {
    return null;
  }

  let previousSessionSecrets: string[] = [];
  try {
    previousSessionSecrets = parsePreviousSessionSecrets(sessionSecret);
  } catch {
    return null;
  }

  if (adminTotpSecret) {
    const cleaned = adminTotpSecret.replace(/[\s-]+/g, "").replace(/=+$/, "").toUpperCase();
    if (!BASE32_RE.test(cleaned)) {
      return null;
    }
  }

  if (requireTotp && !adminTotpSecret) {
    return null;
  }

  return {
    adminUsername,
    adminPasswordHash,
    sessionSecret,
    previousSessionSecrets,
    adminTotpSecret,
  };
}

export interface SupportEnv {
  contactEmail: string | null;
  resendApiKey: string | null;
  supportFromEmail: string | null;
  supportToEmail: string | null;
}

export function getSupportEnv(): SupportEnv {
  const clean = (val: string | undefined): string | null => {
    const trimmed = val?.replace(/[\r\n\x00-\x1f\x7f]/g, "").trim();
    return trimmed ? trimmed : null;
  };
  const cleanEmailLike = (val: string | undefined): string | null => {
    const c = clean(val);
    return c && EMAIL_LIKE_RE.test(c) ? c : null;
  };

  return {
    contactEmail: cleanEmailLike(
      process.env.SUPPORT_CONTACT_EMAIL ?? process.env.NEXT_PUBLIC_SUPPORT_EMAIL
    ),
    resendApiKey: clean(process.env.RESEND_API_KEY),
    supportFromEmail: cleanEmailLike(process.env.SUPPORT_FROM_EMAIL),
    supportToEmail: cleanEmailLike(process.env.SUPPORT_TO_EMAIL),
  };
}

export type GoogleAuthMode = "firebase" | "oauth" | "disabled";

const FIREBASE_PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export function isValidFirebaseProjectId(val: string | undefined | null): val is string {
  return typeof val === "string" && FIREBASE_PROJECT_ID_RE.test(val.trim());
}

function getAllowedProdSiteOrigins(includeNextPublicSiteUrl = true): Set<string> {
  const allowedOrigins = new Set<string>(["https://scoretracker-lyart.vercel.app"]);
  const rawCandidates = [
    includeNextPublicSiteUrl ? process.env.NEXT_PUBLIC_SITE_URL : undefined,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",") : []),
  ];
  for (const candidate of rawCandidates) {
    if (!candidate) continue;
    try {
      allowedOrigins.add(new URL(candidate.trim()).origin);
    } catch {
      /* ignore malformed optional origin */
    }
  }
  return allowedOrigins;
}

export interface FirebaseAuthEnv {
  projectId: string;
  redirectOrigin: string;
  sessionSecret: string;
  previousSessionSecrets: string[];
}

export function getFirebaseAuthEnv(): FirebaseAuthEnv | null {
  if (process.env.GOOGLE_AUTH_ENABLED !== "1") {
    return null;
  }
  if (process.env.GOOGLE_AUTH_PROVIDER?.trim().toLowerCase() !== "firebase") {
    return null;
  }

  const projectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    ""
  ).trim();
  const sessionSecret = process.env.SESSION_SIGNING_SECRET?.trim() ?? "";

  if (!isValidFirebaseProjectId(projectId) || !sessionSecret || sessionSecret.length < 32) {
    return null;
  }

  const rawOrigin =
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : process.env.NODE_ENV === "production"
        ? "https://scoretracker-lyart.vercel.app"
        : "http://localhost:3000");

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(rawOrigin.trim());
  } catch {
    return null;
  }

  if (process.env.NODE_ENV === "production") {
    if (parsedOrigin.protocol !== "https:") return null;
    if (!getAllowedProdSiteOrigins(false).has(parsedOrigin.origin)) {
      return null;
    }
  }

  let previousSessionSecrets: string[] = [];
  try {
    previousSessionSecrets = parsePreviousSessionSecrets(sessionSecret);
  } catch {
    return null;
  }

  return {
    projectId,
    redirectOrigin: parsedOrigin.origin,
    sessionSecret,
    previousSessionSecrets,
  };
}

export interface GoogleAuthEnv {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  redirectOrigin: string;
  sessionSecret: string;
  previousSessionSecrets: string[];
}

export function getGoogleAuthEnv(): GoogleAuthEnv | null {
  if (process.env.GOOGLE_AUTH_ENABLED !== "1") {
    return null;
  }
  // Prevent mixed-mode /start + /callback exposure when Firebase mode is selected
  if (process.env.GOOGLE_AUTH_PROVIDER?.trim().toLowerCase() === "firebase") {
    return null;
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim() ?? "";
  const sessionSecret = process.env.SESSION_SIGNING_SECRET?.trim() ?? "";

  if (
    !clientId ||
    clientId.length > 256 ||
    !clientSecret ||
    clientSecret.length > 512 ||
    !redirectUri ||
    !sessionSecret ||
    sessionSecret.length < 32
  ) {
    return null;
  }

  let parsedRedirect: URL;
  try {
    parsedRedirect = new URL(redirectUri);
  } catch {
    return null;
  }

  if (
    parsedRedirect.pathname !== "/api/auth/google/callback" ||
    parsedRedirect.search ||
    parsedRedirect.hash ||
    parsedRedirect.username ||
    parsedRedirect.password
  ) {
    return null;
  }

  const isLocalDev =
    process.env.NODE_ENV !== "production" &&
    parsedRedirect.protocol === "http:" &&
    (parsedRedirect.hostname === "localhost" || parsedRedirect.hostname === "127.0.0.1");
  if (!isLocalDev && parsedRedirect.protocol !== "https:") {
    return null;
  }

  // In production, pin redirect URI origin to canonical allowed site origins so
  // a misconfigured env var fails closed (503) rather than redirecting off-domain.
  if (process.env.NODE_ENV === "production") {
    if (!getAllowedProdSiteOrigins().has(parsedRedirect.origin)) {
      return null;
    }
  }

  let previousSessionSecrets: string[] = [];
  try {
    previousSessionSecrets = parsePreviousSessionSecrets(sessionSecret);
  } catch {
    return null;
  }

  return {
    clientId,
    clientSecret,
    redirectUri: parsedRedirect.toString(),
    redirectOrigin: parsedRedirect.origin,
    sessionSecret,
    previousSessionSecrets,
  };
}

export function getGoogleAuthMode(): GoogleAuthMode {
  if (getFirebaseAuthEnv()) return "firebase";
  if (getGoogleAuthEnv()) return "oauth";
  return "disabled";
}

export function isGoogleAuthEnabled(): boolean {
  return getGoogleAuthMode() !== "disabled";
}
