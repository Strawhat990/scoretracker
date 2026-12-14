import "server-only";

export function getServerEnv() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const sessionSecret = process.env.SESSION_SIGNING_SECRET;

  if (!supabaseUrl) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL");
  }
  if (!serviceRoleKey) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");
  }
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("Missing or short SESSION_SIGNING_SECRET (min 32 chars)");
  }

  return {
    supabaseUrl,
    serviceRoleKey,
    sessionSecret,
  };
}

export interface AdminEnv {
  adminUsername: string;
  adminPasswordHash: string;
  sessionSecret: string;
  adminTotpSecret?: string;
}

export function getAdminEnv(): AdminEnv | null {
  const adminUsername = process.env.ADMIN_USERNAME?.trim();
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

  if (requireTotp && !adminTotpSecret) {
    return null;
  }

  return {
    adminUsername,
    adminPasswordHash,
    sessionSecret,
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
    const trimmed = val?.trim();
    return trimmed ? trimmed : null;
  };

  return {
    contactEmail: clean(
      process.env.SUPPORT_CONTACT_EMAIL ?? process.env.NEXT_PUBLIC_SUPPORT_EMAIL
    ),
    resendApiKey: clean(process.env.RESEND_API_KEY),
    supportFromEmail: clean(process.env.SUPPORT_FROM_EMAIL),
    supportToEmail: clean(process.env.SUPPORT_TO_EMAIL),
  };
}
