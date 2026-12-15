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
