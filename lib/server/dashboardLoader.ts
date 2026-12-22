import "server-only";
import { SupabaseClient } from "@supabase/supabase-js";
import type { DashboardResponse } from "@/lib/device";
import { Marks, Subject } from "@/types";
import {
  AuthenticatedDevice,
  DeviceAuthRecord,
  SESSION_COOKIE_NAME,
  authenticateDevice,
  shouldRefreshLastSeen,
  verifyCookiePayloadAgainstDevice,
} from "./auth";
import { runAfterResponse } from "./background";
import {
  getClientIpHash,
  parseCookieValues,
  sha256Hex,
  timingSafeEqualHex,
  verifySessionTokenWithKeyStatus,
} from "./crypto";
import { getGoogleAuthMode, isGoogleAuthEnabled } from "./env";
import { logEvent } from "./logger";
import {
  MARKS_SELECT_LEGACY,
  MARKS_SELECT_WITH_CUSTOM,
  ProfileSubjectDbRow,
  isMissingRelationError,
  loadProfileSubjectsOrDefaults,
  mapDefaultSubject,
  mapProfileSubjectRow,
} from "./marksHelpers";
import { checkMemoryRateLimit, checkRateLimit, isMemoryRateLimited } from "./rateLimit";
import { getCachedSubjects } from "./subjectsCache";
import { uuidSchema } from "./validation";

async function loadDashboardMarks(supabase: SupabaseClient, profileId: string) {
  const withCustom = await supabase
    .from("marks")
    .select(`subject_code, ${MARKS_SELECT_WITH_CUSTOM}, updated_at`)
    .eq("profile_id", profileId);

  if (!withCustom.error || !isMissingRelationError(withCustom.error)) {
    return withCustom;
  }

  return supabase
    .from("marks")
    .select(`subject_code, ${MARKS_SELECT_LEGACY}, updated_at`)
    .eq("profile_id", profileId);
}

function mapRpcSubjects(raw: {
  customized?: boolean;
  profileSubjects?: unknown;
  defaultSubjects?: unknown;
}): Subject[] {
  const profRows = Array.isArray(raw.profileSubjects) ? raw.profileSubjects : [];
  if (profRows.length > 0 || raw.customized) {
    return (profRows as ProfileSubjectDbRow[])
      .map(mapProfileSubjectRow)
      .filter((s) => !s.is_archived);
  }
  const defRows = Array.isArray(raw.defaultSubjects) ? raw.defaultSubjects : [];
  return (defRows as Subject[]).map(mapDefaultSubject);
}

async function loadGoogleIdentitySafe(
  supabase: SupabaseClient,
  profileId: string
): Promise<{ googleLinked: boolean; googleEmail: string | null }> {
  try {
    const table = supabase.from("auth_identities") as unknown as {
      select?: (cols: string) => {
        eq: (c1: string, v1: string) => {
          eq: (c2: string, v2: string) => {
            maybeSingle: () => PromiseLike<{
              data?: { email?: string | null } | null;
              error?: { code?: string; message: string } | null;
            }>;
          };
        };
      };
    };
    if (typeof table?.select !== "function") {
      return { googleLinked: false, googleEmail: null };
    }
    const { data, error } = await table
      .select("email")
      .eq("profile_id", profileId)
      .eq("provider", "google")
      .maybeSingle();
    if (error) {
      if (!isMissingRelationError(error)) {
        logEvent("warn", "google_identity_fallback_lookup_failed", {
          profileId,
          code: error.code,
          error: error.message,
        });
      }
      return { googleLinked: false, googleEmail: null };
    }
    if (!data) return { googleLinked: false, googleEmail: null };
    return { googleLinked: true, googleEmail: data.email ?? null };
  } catch {
    return { googleLinked: false, googleEmail: null };
  }
}

/**
 * Loads full dashboard data for an already-authenticated device in minimal RTTs
 * (using `get_dashboard_payload` RPC when available).
 */
export async function loadDashboardForAuth(
  supabase: SupabaseClient,
  auth: AuthenticatedDevice
): Promise<{
  ok: true;
  data: DashboardResponse;
} | {
  ok: false;
  error: { subjErr?: string; marksErr?: string; profErr?: string; extraErr?: string };
}> {
  const refreshLastSeen = shouldRefreshLastSeen(auth.lastSeenAt);

  if (typeof supabase?.rpc === "function") {
    try {
      const { data: rpcPayload, error: rpcErr } = await supabase.rpc("get_dashboard_payload", {
        p_device_id: auth.deviceId,
        p_touch_last_seen: refreshLastSeen,
      });

      if (!rpcErr && rpcPayload && typeof rpcPayload === "object" && "profile" in rpcPayload) {
        const typed = rpcPayload as {
          device?: DeviceAuthRecord;
          profile?: {
            name?: string | null;
            reg_no?: string | null;
            hasRecoveryPin?: boolean;
            hasRecoveryKey?: boolean;
            googleLinked?: boolean;
            googleEmail?: string | null;
          };
          customized?: boolean;
          profileSubjects?: unknown;
          defaultSubjects?: unknown;
          marks?: unknown;
          extraMarks?: unknown;
        };

        const rpcHasGoogleField =
          typed.profile !== undefined &&
          Object.prototype.hasOwnProperty.call(typed.profile, "googleLinked");
        const googleMeta = rpcHasGoogleField
          ? {
              googleLinked: Boolean(typed.profile?.googleLinked),
              googleEmail: typed.profile?.googleEmail ?? null,
            }
          : await loadGoogleIdentitySafe(supabase, auth.profileId);

        return {
          ok: true,
          data: {
            deviceId: auth.deviceId,
            profileId: auth.profileId,
            googleAuthEnabled: isGoogleAuthEnabled(),
            googleAuthProvider: getGoogleAuthMode(),
            subjects: mapRpcSubjects(typed),
            marks: (Array.isArray(typed.marks) ? typed.marks : []).map((m) => ({
              profile_id: auth.profileId,
              ...(m as Omit<Marks, "profile_id">),
            })),
            extraMarks: (Array.isArray(typed.extraMarks)
              ? typed.extraMarks
              : []) as DashboardResponse["extraMarks"],
            profile: {
              name: typed.profile?.name ?? null,
              reg_no: typed.profile?.reg_no ?? null,
              hasRecoveryPin: Boolean(typed.profile?.hasRecoveryPin),
              hasRecoveryKey: Boolean(typed.profile?.hasRecoveryKey),
              googleLinked: googleMeta.googleLinked,
              googleEmail: googleMeta.googleEmail,
            },
          },
        };
      }
      if (rpcErr && !isMissingRelationError(rpcErr)) {
        return { ok: false, error: { profErr: rpcErr.message } };
      }
    } catch {
      /* fall back cleanly to parallel queries */
    }
  }

  const [
    subjectsResult,
    { data: marks, error: marksErr },
    { data: profile, error: profErr },
    { data: extraMarks, error: extraErr },
    googleMeta,
  ] = await Promise.all([
    loadProfileSubjectsOrDefaults(supabase, auth.profileId, { includeArchived: false }),
    loadDashboardMarks(supabase, auth.profileId),
    supabase
      .from("profiles")
      .select("name, reg_no, recovery_pin_hash, recovery_key_hash")
      .eq("id", auth.profileId)
      .single(),
    supabase
      .from("extra_marks")
      .select("type, marks, updated_at")
      .eq("profile_id", auth.profileId),
    loadGoogleIdentitySafe(supabase, auth.profileId),
    ...(refreshLastSeen
      ? [
          runAfterResponse(async () => {
            await supabase
              .from("devices")
              .update({ last_seen_at: new Date().toISOString() })
              .eq("device_id", auth.deviceId);
          }),
        ]
      : []),
  ]);

  if (subjectsResult.error || marksErr || profErr || extraErr) {
    return {
      ok: false,
      error: {
        subjErr: subjectsResult.error?.message,
        marksErr: marksErr?.message,
        profErr: profErr?.message,
        extraErr: extraErr?.message,
      },
    };
  }

  return {
    ok: true,
    data: {
      deviceId: auth.deviceId,
      profileId: auth.profileId,
      googleAuthEnabled: isGoogleAuthEnabled(),
            googleAuthProvider: getGoogleAuthMode(),
      subjects: subjectsResult.subjects,
      marks: (marks ?? []).map((m) => ({
        profile_id: auth.profileId,
        ...(m as Omit<Marks, "profile_id">),
      })),
      extraMarks: extraMarks ?? [],
      profile: {
        name: profile?.name ?? null,
        reg_no: profile?.reg_no ?? null,
        hasRecoveryPin: Boolean(profile?.recovery_pin_hash),
        hasRecoveryKey: Boolean(profile?.recovery_key_hash),
        googleLinked: googleMeta.googleLinked,
        googleEmail: googleMeta.googleEmail,
      },
    },
  };
}

/**
 * Authenticates the caller AND loads full dashboard payload in 1 single DB RPC
 * (`get_dashboard_payload`) when cookie/header matches and RPC is deployed.
 */
export async function authenticateAndLoadDashboard(
  supabase: SupabaseClient,
  req: Request
): Promise<
  | { authenticated: false }
  | {
      authenticated: true;
      auth: AuthenticatedDevice;
      data?: DashboardResponse;
      loadError?: { subjErr?: string; marksErr?: string; profErr?: string; extraErr?: string };
    }
> {
  const cookieTokens = Array.from(
    new Set(parseCookieValues(req.headers.get("cookie"), SESSION_COOKIE_NAME))
  ).slice(0, 3);

  for (const cookieToken of cookieTokens) {
    const tokenRes = verifySessionTokenWithKeyStatus(cookieToken);
    const cookiePayload = tokenRes?.payload;
    if (!cookiePayload || !uuidSchema.safeParse(cookiePayload.deviceId).success) continue;

    if (typeof supabase?.rpc === "function") {
      try {
        const { data: rpcPayload, error: rpcErr } = await supabase.rpc("get_dashboard_payload", {
          p_device_id: cookiePayload.deviceId,
          p_touch_last_seen: true,
        });

        if (!rpcErr && rpcPayload && typeof rpcPayload === "object" && "device" in rpcPayload) {
          const typed = rpcPayload as {
            device: DeviceAuthRecord;
            profile: {
              name?: string | null;
              reg_no?: string | null;
              hasRecoveryPin?: boolean;
              hasRecoveryKey?: boolean;
              googleLinked?: boolean;
              googleEmail?: string | null;
            };
            customized?: boolean;
            profileSubjects?: unknown;
            defaultSubjects?: unknown;
            marks?: unknown;
            extraMarks?: unknown;
          };

          if (typed.device?.revoked_at) {
            logEvent("warn", "device_auth_rejected", {
              reason: "revoked_cookie",
              deviceId: cookiePayload.deviceId,
            });
            continue;
          }

          const verified = verifyCookiePayloadAgainstDevice(cookiePayload, typed.device);
          if (verified) {
            if (tokenRes?.rotated) verified.needsCookieRefresh = true;
            const rpcHasGoogleField =
              typed.profile !== undefined &&
              Object.prototype.hasOwnProperty.call(typed.profile, "googleLinked");
            const googleMeta = rpcHasGoogleField
              ? {
                  googleLinked: Boolean(typed.profile?.googleLinked),
                  googleEmail: typed.profile?.googleEmail ?? null,
                }
              : await loadGoogleIdentitySafe(supabase, verified.profileId);
            return {
              authenticated: true,
              auth: verified,
              data: {
                deviceId: verified.deviceId,
                profileId: verified.profileId,
                googleAuthEnabled: isGoogleAuthEnabled(),
            googleAuthProvider: getGoogleAuthMode(),
                subjects: mapRpcSubjects(typed),
                marks: (Array.isArray(typed.marks) ? typed.marks : []).map((m) => ({
                  profile_id: verified.profileId,
                  ...(m as Omit<Marks, "profile_id">),
                })),
                extraMarks: (Array.isArray(typed.extraMarks)
                  ? typed.extraMarks
                  : []) as DashboardResponse["extraMarks"],
                profile: {
                  name: typed.profile?.name ?? null,
                  reg_no: typed.profile?.reg_no ?? null,
                  hasRecoveryPin: Boolean(typed.profile?.hasRecoveryPin),
                  hasRecoveryKey: Boolean(typed.profile?.hasRecoveryKey),
                  googleLinked: googleMeta.googleLinked,
                  googleEmail: googleMeta.googleEmail,
                },
              },
            };
          }
        }
      } catch {
        /* fall back cleanly to authenticateDevice */
      }
    }
  }

  // Header fallback single-RPC fast path when cookie unavailable
  const headerDeviceId = req.headers.get("x-device-id")?.trim();
  const headerSecret = req.headers.get("x-device-secret")?.trim();
  if (
    headerDeviceId &&
    headerSecret &&
    headerSecret.length <= 256 &&
    uuidSchema.safeParse(headerDeviceId).success &&
    typeof supabase?.rpc === "function"
  ) {
    let failKey = "header_auth_fail:unknown";
    let ipHash = "unknown";
    try {
      ipHash = getClientIpHash(req);
      failKey = `header_auth_fail:${ipHash}`;
    } catch {
      /* ignore missing secret in isolated unit tests */
    }
    if (!isMemoryRateLimited(failKey, 30)) {
      try {
        const { data: rpcPayload, error: rpcErr } = await supabase.rpc("get_dashboard_payload", {
          p_device_id: headerDeviceId,
          p_touch_last_seen: true,
        });
        if (!rpcErr && rpcPayload && typeof rpcPayload === "object" && "device" in rpcPayload) {
          const typed = rpcPayload as {
            device: DeviceAuthRecord;
            profile: {
              name?: string | null;
              reg_no?: string | null;
              hasRecoveryPin?: boolean;
              hasRecoveryKey?: boolean;
              googleLinked?: boolean;
              googleEmail?: string | null;
            };
            customized?: boolean;
            profileSubjects?: unknown;
            defaultSubjects?: unknown;
            marks?: unknown;
            extraMarks?: unknown;
          };
          if (
            !typed.device.revoked_at &&
            typed.device.secret_hash &&
            timingSafeEqualHex(sha256Hex(headerSecret), typed.device.secret_hash)
          ) {
            const auth: AuthenticatedDevice = {
              deviceId: typed.device.device_id,
              profileId: typed.device.profile_id,
              via: "header",
              lastSeenAt: typed.device.last_seen_at ?? null,
              secretHash: typed.device.secret_hash,
              needsCookieRefresh: true,
            };
            const rpcHasGoogleField =
              typed.profile !== undefined &&
              Object.prototype.hasOwnProperty.call(typed.profile, "googleLinked");
            const googleMeta = rpcHasGoogleField
              ? {
                  googleLinked: Boolean(typed.profile?.googleLinked),
                  googleEmail: typed.profile?.googleEmail ?? null,
                }
              : await loadGoogleIdentitySafe(supabase, auth.profileId);
            return {
              authenticated: true,
              auth,
              data: {
                deviceId: auth.deviceId,
                profileId: auth.profileId,
                googleAuthEnabled: isGoogleAuthEnabled(),
            googleAuthProvider: getGoogleAuthMode(),
                subjects: mapRpcSubjects(typed),
                marks: (Array.isArray(typed.marks) ? typed.marks : []).map((m) => ({
                  profile_id: auth.profileId,
                  ...(m as Omit<Marks, "profile_id">),
                })),
                extraMarks: (Array.isArray(typed.extraMarks)
                  ? typed.extraMarks
                  : []) as DashboardResponse["extraMarks"],
                profile: {
                  name: typed.profile?.name ?? null,
                  reg_no: typed.profile?.reg_no ?? null,
                  hasRecoveryPin: Boolean(typed.profile?.hasRecoveryPin),
                  hasRecoveryKey: Boolean(typed.profile?.hasRecoveryKey),
                  googleLinked: googleMeta.googleLinked,
                  googleEmail: googleMeta.googleEmail,
                },
              },
            };
          }
          logEvent("warn", "device_auth_rejected", {
            reason: typed.device?.revoked_at ? "revoked_header" : "invalid_header_secret",
            ipTag: ipHash === "unknown" ? "unknown" : ipHash.slice(0, 12),
          });
          checkMemoryRateLimit(failKey, 30, 900);
          const dbRl = await checkRateLimit(failKey, 30, 900, true);
          if (!dbRl.allowed) {
            for (let i = 0; i < 30; i++) {
              if (isMemoryRateLimited(failKey, 30)) break;
              checkMemoryRateLimit(failKey, 30, 900);
            }
          }
          return { authenticated: false };
        }
      } catch {
        /* fall back cleanly */
      }
    } else {
      return { authenticated: false };
    }
  }

  const auth = await authenticateDevice(req);
  if (!auth) {
    return { authenticated: false };
  }

  const loaded = await loadDashboardForAuth(supabase, auth);
  if (!loaded.ok) {
    return { authenticated: true, auth, loadError: loaded.error };
  }
  return { authenticated: true, auth, data: loaded.data };
}

/** Loads static defaults only for brand-new profiles created inside session/init. */
export async function buildFreshDashboardForProfile(
  deviceId: string,
  profileId: string
): Promise<DashboardResponse | null> {
  const { data, error } = await getCachedSubjects();
  if (error || !data) return null;
  return {
    deviceId,
    profileId,
    googleAuthEnabled: isGoogleAuthEnabled(),
            googleAuthProvider: getGoogleAuthMode(),
    subjects: data.map(mapDefaultSubject),
    marks: [],
    extraMarks: [],
    profile: {
      name: null,
      reg_no: null,
      hasRecoveryPin: false,
      hasRecoveryKey: false,
      googleLinked: false,
      googleEmail: null,
    },
  };
}
