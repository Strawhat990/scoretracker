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
}

export function getAdminEnv(): AdminEnv | null {
  const adminUsername = process.env.ADMIN_USERNAME?.trim();
  const adminPasswordHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  const sessionSecret = process.env.SESSION_SIGNING_SECRET;

  if (
    !adminUsername ||
    !adminPasswordHash ||
    !adminPasswordHash.startsWith("scrypt:") ||
    !sessionSecret ||
    sessionSecret.length < 32
  ) {
    return null;
  }

  return {
    adminUsername,
    adminPasswordHash,
    sessionSecret,
  };
}
