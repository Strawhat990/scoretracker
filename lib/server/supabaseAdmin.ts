import "server-only";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { getServerEnv } from "./env";

let cachedAdmin: SupabaseClient | null = null;

/**
 * Returns a privileged Supabase client using the server-only service role key.
 * Never import this module from client components.
 */
export function getSupabaseAdmin(): SupabaseClient {
  if (cachedAdmin) return cachedAdmin;
  const { supabaseUrl, serviceRoleKey } = getServerEnv();
  cachedAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      // Bypass Next.js 14 Data Cache inside GET Route Handlers
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
  return cachedAdmin;
}
