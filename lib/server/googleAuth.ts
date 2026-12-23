import "server-only";
import crypto from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { NextResponse } from "next/server";
import {
  generateDeviceSecret,
  hmacDigest,
  hmacHex,
  parseCookieValues,
  sha256Buf,
  sha256Hex,
  timingSafeEqualHexAgainstBuf,
} from "./crypto";
import { logSecurityEventBackground } from "./audit";
import type { AuthenticatedDevice } from "./auth";
import { GoogleAuthEnv, getGoogleAuthEnv, getServerEnv } from "./env";
import { logEvent } from "./logger";
import { isMissingRelationError } from "./marksHelpers";
import { normalizeDisplayText } from "./normalize";

export const OAUTH_STATE_COOKIE_NAME = "mba_oauth_state";
export const GOOGLE_PENDING_COOKIE_NAME = "mba_google_pending";
export const OAUTH_DONE_COOKIE_NAME = "mba_oauth_done";
export const OAUTH_COOKIE_PATH = "/api/auth/google";
export const OAUTH_TTL_SECONDS = 600; // 10 minutes
export const OAUTH_DONE_TTL_SECONDS = 120; // 2 minutes

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const DEFAULT_FIREBASE_MAX_AUTH_AGE_SECONDS = 600; // 10 minutes

export type GoogleAuthOutcome = "linked" | "signed_in" | "conflict" | "error";

export type GoogleAuthErrorReason =
  | "disabled"
  | "cancelled"
  | "invalid_state"
  | "expired"
  | "no_session"
  | "already_linked_other"
  | "token_invalid"
  | "rate_limited"
  | "provider_error"
  | "server_error";

const ALLOWED_OUTCOMES = new Set<GoogleAuthOutcome>([
  "linked",
  "signed_in",
  "conflict",
  "error",
]);

const ALLOWED_ERROR_REASONS = new Set<GoogleAuthErrorReason>([
  "disabled",
  "cancelled",
  "invalid_state",
  "expired",
  "no_session",
  "already_linked_other",
  "token_invalid",
  "rate_limited",
  "provider_error",
  "server_error",
]);

let cachedGoogleJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let cachedFirebaseJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getGoogleJwks() {
  if (!cachedGoogleJwks) {
    cachedGoogleJwks = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), {
      cooldownDuration: 30_000,
      timeoutDuration: 8_000,
    });
  }
  return cachedGoogleJwks;
}

function getFirebaseJwks() {
  if (!cachedFirebaseJwks) {
    cachedFirebaseJwks = createRemoteJWKSet(new URL(FIREBASE_JWKS_URL), {
      cooldownDuration: 30_000,
      timeoutDuration: 8_000,
    });
  }
  return cachedFirebaseJwks;
}

export interface OAuthStatePayload {
  jti: string;
  state: string;
  nonce: string;
  cv: string; // PKCE code verifier
  did: string; // deviceId bound at /start
  pid: string; // profileId bound at /start
  exp: number;
}

export interface GooglePendingLinkPayload {
  jti: string;
  sid: string; // source profileId
  tid: string; // target (Google-linked) profileId
  did: string; // calling deviceId
  sub: string; // verified Google sub
  email: string | null;
  name: string | null;
  exp: number;
}

export interface OAuthDonePayload {
  jti: string;
  did: string;
  pid: string;
  outcome: "linked" | "signed_in";
  exp: number;
}

export function generateRandomBase64Url(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function computePkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function buildGoogleAuthorizeUrl(
  env: GoogleAuthEnv,
  params: { state: string; nonce: string; codeChallenge: string }
): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set("client_id", env.clientId);
  url.searchParams.set("redirect_uri", env.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

function signDomainPayload<T extends { exp: number }>(
  payload: T,
  domain: "google_oauth_state" | "google_pending_link" | "google_oauth_done",
  secret?: string
): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacHex(encoded, domain, secret);
  return `${encoded}.${sig}`;
}

function verifyDomainPayload<T extends { exp: number }>(
  token: string | undefined,
  domain: "google_oauth_state" | "google_pending_link" | "google_oauth_done",
  secretsOverride?: string[]
): T | null {
  if (!token || token.length > 3500) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig || !SHA256_HEX_RE.test(sig)) return null;

  let secrets: string[];
  if (secretsOverride && secretsOverride.length > 0) {
    secrets = secretsOverride;
  } else {
    const env = getServerEnv();
    secrets = [env.sessionSecret, ...env.previousSessionSecrets];
  }

  let sigValid = false;
  for (const s of secrets) {
    if (timingSafeEqualHexAgainstBuf(sig, hmacDigest(encoded, domain, s))) {
      sigValid = true;
      break;
    }
  }
  if (!sigValid) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp < Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function signOAuthStateToken(payload: OAuthStatePayload, secret?: string): string {
  return signDomainPayload(payload, "google_oauth_state", secret);
}

export function verifyOAuthStateToken(
  token: string | undefined,
  secretsOverride?: string[]
): OAuthStatePayload | null {
  const parsed = verifyDomainPayload<OAuthStatePayload>(
    token,
    "google_oauth_state",
    secretsOverride
  );
  if (
    !parsed ||
    typeof parsed.jti !== "string" ||
    parsed.jti.length < 16 ||
    parsed.jti.length > 128 ||
    typeof parsed.state !== "string" ||
    parsed.state.length < 16 ||
    typeof parsed.nonce !== "string" ||
    parsed.nonce.length < 16 ||
    typeof parsed.cv !== "string" ||
    parsed.cv.length < 32 ||
    typeof parsed.did !== "string" ||
    typeof parsed.pid !== "string"
  ) {
    return null;
  }
  return parsed;
}

export function signPendingLinkToken(payload: GooglePendingLinkPayload, secret?: string): string {
  const safePayload: GooglePendingLinkPayload = {
    ...payload,
    name: payload.name ? payload.name.slice(0, 80) : null,
  };
  return signDomainPayload(safePayload, "google_pending_link", secret);
}

export function verifyPendingLinkToken(
  token: string | undefined,
  secretsOverride?: string[]
): GooglePendingLinkPayload | null {
  const parsed = verifyDomainPayload<GooglePendingLinkPayload>(
    token,
    "google_pending_link",
    secretsOverride
  );
  if (
    !parsed ||
    typeof parsed.jti !== "string" ||
    parsed.jti.length < 16 ||
    parsed.jti.length > 128 ||
    typeof parsed.sid !== "string" ||
    typeof parsed.tid !== "string" ||
    typeof parsed.did !== "string" ||
    typeof parsed.sub !== "string" ||
    parsed.sub.length === 0 ||
    parsed.sub.length > 255
  ) {
    return null;
  }
  return parsed;
}

export function signOAuthDoneToken(payload: OAuthDonePayload, secret?: string): string {
  return signDomainPayload(payload, "google_oauth_done", secret);
}

export function verifyOAuthDoneToken(
  token: string | undefined,
  secretsOverride?: string[]
): OAuthDonePayload | null {
  const parsed = verifyDomainPayload<OAuthDonePayload>(
    token,
    "google_oauth_done",
    secretsOverride
  );
  if (
    !parsed ||
    typeof parsed.jti !== "string" ||
    parsed.jti.length < 16 ||
    parsed.jti.length > 128 ||
    typeof parsed.did !== "string" ||
    typeof parsed.pid !== "string" ||
    (parsed.outcome !== "linked" && parsed.outcome !== "signed_in")
  ) {
    return null;
  }
  return parsed;
}

export function readSignedCookie(req: Request, name: string): string | undefined {
  return parseCookieValues(req.headers.get("cookie"), name)[0];
}

export function attachOAuthCookie(
  res: NextResponse,
  name: string,
  value: string,
  maxAge = OAUTH_TTL_SECONDS
): void {
  res.cookies.set(name, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: OAUTH_COOKIE_PATH,
    maxAge,
  });
}

export function clearOAuthCookie(res: NextResponse, name: string): void {
  res.cookies.set(name, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: OAUTH_COOKIE_PATH,
    maxAge: 0,
  });
}

export function clearAllOAuthCookies(res: NextResponse): void {
  clearOAuthCookie(res, OAUTH_STATE_COOKIE_NAME);
  clearOAuthCookie(res, GOOGLE_PENDING_COOKIE_NAME);
  clearOAuthCookie(res, OAUTH_DONE_COOKIE_NAME);
}

export function timingSafeEqualString(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

export function sanitizeGoogleEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, "").trim().toLowerCase();
  if (!cleaned || cleaned.length > 254 || !EMAIL_RE.test(cleaned)) return null;
  return cleaned;
}

export function sanitizeGoogleName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = normalizeDisplayText(raw).slice(0, 120);
  return cleaned || null;
}

export function resolveSafeAuthOrigin(req: Request): string {
  const googleEnv = getGoogleAuthEnv();
  if (googleEnv) return googleEnv.redirectOrigin;
  try {
    return new URL(req.url).origin;
  } catch {
    return "https://scoretracker-lyart.vercel.app";
  }
}

export function safeAuthRedirect(
  origin: string,
  outcome: GoogleAuthOutcome,
  reason?: GoogleAuthErrorReason
): NextResponse {
  const safeOutcome = ALLOWED_OUTCOMES.has(outcome) ? outcome : "error";
  const target = new URL("/", origin);
  target.searchParams.set("auth", safeOutcome);
  if (safeOutcome === "error" && reason && ALLOWED_ERROR_REASONS.has(reason)) {
    target.searchParams.set("reason", reason);
  }
  const res = NextResponse.redirect(target, { status: 302 });
  res.headers.set("Cache-Control", "private, no-store, no-cache, must-revalidate");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

export async function consumeOAuthNonce(
  supabase: SupabaseClient,
  jti: string,
  expSec: number
): Promise<boolean> {
  if (typeof supabase?.rpc !== "function") {
    return process.env.NODE_ENV !== "production";
  }
  const expiresAt = new Date(Math.max(expSec, Math.floor(Date.now() / 1000) + 60) * 1000).toISOString();
  const { data, error } = await supabase.rpc("consume_oauth_nonce", {
    p_jti: jti,
    p_expires_at: expiresAt,
  });
  if (error) {
    if (isMissingRelationError(error)) {
      logEvent("error", "oauth_nonce_rpc_missing", { error: error.message });
      return false;
    }
    logEvent("error", "oauth_nonce_rpc_failed", { error: error.message });
    return false;
  }
  return data === true;
}

export async function exchangeGoogleCode(
  code: string,
  codeVerifier: string,
  env: GoogleAuthEnv,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; idToken: string } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: codeVerifier,
      client_id: env.clientId,
      client_secret: env.clientSecret,
      redirect_uri: env.redirectUri,
    });
    const res = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: controller.signal,
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as { id_token?: unknown; error?: unknown } | null;
    if (!res.ok || typeof json?.id_token !== "string" || !json.id_token) {
      return { ok: false, error: typeof json?.error === "string" ? json.error : "token_exchange_failed" };
    }
    return { ok: true, idToken: json.id_token };
  } catch {
    return { ok: false, error: "token_exchange_error" };
  } finally {
    clearTimeout(timer);
  }
}

export interface VerifiedGoogleClaims {
  sub: string;
  email: string | null;
  name: string | null;
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedNonce: string,
  env: GoogleAuthEnv,
  jwksOverride?: Parameters<typeof jwtVerify>[1]
): Promise<{ ok: true; claims: VerifiedGoogleClaims } | { ok: false; error: string }> {
  if (!idToken || idToken.length > 8192) {
    return { ok: false, error: "invalid_token_format" };
  }
  try {
    const keySource = jwksOverride ?? getGoogleJwks();
    const { payload } = await jwtVerify(
      idToken,
      keySource as Parameters<typeof jwtVerify>[1],
      {
        issuer: GOOGLE_ISSUERS,
        audience: env.clientId,
        algorithms: ["RS256"],
        clockTolerance: 30,
      }
    );

    if (payload.email_verified !== true) {
      return { ok: false, error: "email_not_verified" };
    }
    if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 255) {
      return { ok: false, error: "invalid_sub" };
    }
    if (typeof payload.nonce !== "string" || !timingSafeEqualString(payload.nonce, expectedNonce)) {
      return { ok: false, error: "nonce_mismatch" };
    }

    return {
      ok: true,
      claims: {
        sub: payload.sub,
        email: sanitizeGoogleEmail(payload.email),
        name: sanitizeGoogleName(payload.name),
      },
    };
  } catch {
    return { ok: false, error: "jwt_verify_failed" };
  }
}

export interface VerifiedFirebaseGoogleClaims extends VerifiedGoogleClaims {
  firebaseUid: string;
  authTime: number;
  exp: number;
}

/**
 * Verifies a Firebase Auth RS256 ID token against Google's securetoken JWKS,
 * enforcing Google sign-in provenance, verified email, recent auth_time, and
 * extracting the immutable Google `sub` from `firebase.identities["google.com"][0]`
 * (never falling back to Firebase `uid`).
 */
export async function verifyFirebaseGoogleIdToken(
  idToken: string,
  expectedProjectId: string,
  jwksOverride?: Parameters<typeof jwtVerify>[1],
  options: { maxAuthAgeSec?: number; nowSec?: number } = {}
): Promise<{ ok: true; claims: VerifiedFirebaseGoogleClaims } | { ok: false; error: string }> {
  if (!idToken || idToken.length > 8192 || !expectedProjectId) {
    return { ok: false, error: "invalid_token_format" };
  }
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const maxAuthAgeSec = options.maxAuthAgeSec ?? DEFAULT_FIREBASE_MAX_AUTH_AGE_SECONDS;
  try {
    const keySource = jwksOverride ?? getFirebaseJwks();
    const { payload } = await jwtVerify(
      idToken,
      keySource as Parameters<typeof jwtVerify>[1],
      {
        issuer: `https://securetoken.google.com/${expectedProjectId}`,
        audience: expectedProjectId,
        algorithms: ["RS256"],
        clockTolerance: 30,
        currentDate: new Date(nowSec * 1000),
      }
    );

    if (
      typeof payload.sub !== "string" ||
      payload.sub.length === 0 ||
      payload.sub.length > 128
    ) {
      return { ok: false, error: "invalid_firebase_uid" };
    }
    if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || payload.iat > nowSec + 30) {
      return { ok: false, error: "invalid_iat" };
    }
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
      return { ok: false, error: "invalid_exp" };
    }
    const authTime = payload.auth_time;
    if (
      typeof authTime !== "number" ||
      !Number.isFinite(authTime) ||
      authTime > nowSec + 30 ||
      nowSec - authTime > maxAuthAgeSec
    ) {
      return { ok: false, error: "stale_auth_time" };
    }
    if (payload.email_verified !== true) {
      return { ok: false, error: "email_not_verified" };
    }

    const fbClaim = payload.firebase as
      | { sign_in_provider?: unknown; identities?: Record<string, unknown> }
      | undefined;
    if (!fbClaim || typeof fbClaim !== "object" || fbClaim.sign_in_provider !== "google.com") {
      return { ok: false, error: "invalid_sign_in_provider" };
    }
    const googleIdentities = fbClaim.identities?.["google.com"];
    const rawGoogleSub = Array.isArray(googleIdentities) ? googleIdentities[0] : undefined;
    if (typeof rawGoogleSub !== "string") {
      return { ok: false, error: "missing_google_sub" };
    }
    const googleSub = rawGoogleSub.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (!googleSub || googleSub.length > 255) {
      return { ok: false, error: "invalid_google_sub" };
    }

    return {
      ok: true,
      claims: {
        sub: googleSub,
        firebaseUid: payload.sub,
        email: sanitizeGoogleEmail(payload.email),
        name: sanitizeGoogleName(payload.name),
        authTime,
        exp: payload.exp,
      },
    };
  } catch {
    return { ok: false, error: "jwt_verify_failed" };
  }
}

export type ReconcileGoogleIdentityResult =
  | {
      kind: "linked" | "signed_in";
      profileId: string;
      secretHash: string | null;
      newSecret?: string;
      rotatedInDb: boolean;
    }
  | {
      kind: "conflict";
      pendingToken: string;
    }
  | {
      kind: "error";
      reason: GoogleAuthErrorReason;
      status: number;
    };

/**
 * Shared Cases 1-5 account reconciliation state machine used by both direct OAuth
 * `/callback` and Firebase Auth `/firebase` endpoints so identity linking, silent
 * empty-browser relinking, race fallthrough, conflict cookies, and audit logs never drift.
 */
export async function reconcileGoogleIdentityForDevice(params: {
  supabase: SupabaseClient;
  auth: AuthenticatedDevice;
  claims: VerifiedGoogleClaims;
  ipHash: string;
  requestId: string;
  route: string;
  _attempt?: number;
}): Promise<ReconcileGoogleIdentityResult> {
  const { supabase, auth, claims, ipHash, requestId, route, _attempt = 0 } = params;
  const { sub, email, name } = claims;

  const [existingBySubRes, existingByProfileRes] = await Promise.all([
    supabase
      .from("auth_identities")
      .select("profile_id")
      .eq("provider", "google")
      .eq("provider_sub", sub)
      .maybeSingle(),
    supabase
      .from("auth_identities")
      .select("provider_sub")
      .eq("profile_id", auth.profileId)
      .eq("provider", "google")
      .maybeSingle(),
  ]);

  if (existingBySubRes.error || existingByProfileRes.error) {
    logEvent("error", "google_identity_lookup_failed", {
      requestId,
      route,
      error: existingBySubRes.error?.message ?? existingByProfileRes.error?.message,
    });
    return { kind: "error", reason: "server_error", status: 500 };
  }

  const ownerProfileId =
    (existingBySubRes.data as { profile_id?: string } | null)?.profile_id ?? null;
  const currentSub =
    (existingByProfileRes.data as { provider_sub?: string } | null)?.provider_sub ?? null;

  // Case 5: Current profile already linked to a different Google account
  if (currentSub && currentSub !== sub) {
    await logSecurityEventBackground({
      eventType: "google_auth_failed",
      profileId: auth.profileId,
      deviceId: auth.deviceId,
      ipHash,
      metadata: { reason: "already_linked_other" },
    });
    return { kind: "error", reason: "already_linked_other", status: 409 };
  }

  // Case 1 & 2: Not linked yet OR already linked to this same profile
  if (!ownerProfileId || ownerProfileId === auth.profileId) {
    const { data: linkRows, error: linkErr } = await supabase.rpc("link_google_identity", {
      p_profile_id: auth.profileId,
      p_sub: sub,
      p_email: email,
      p_name: name,
    });

    const linkRow = Array.isArray(linkRows)
      ? (linkRows[0] as { linked?: boolean; reason?: string } | undefined)
      : undefined;

    if (linkErr || !linkRow?.linked) {
      if (linkRow?.reason === "already_linked_other") {
        return { kind: "error", reason: "already_linked_other", status: 409 };
      }
      if (linkRow?.reason === "profile_missing") {
        return { kind: "error", reason: "expired", status: 409 };
      }
      if (_attempt === 0 && (linkRow?.reason === "sub_taken" || linkRow?.reason === "conflict")) {
        logEvent("info", "google_link_race_retry", {
          requestId,
          route,
          reason: linkRow.reason,
        });
        return reconcileGoogleIdentityForDevice({ ...params, _attempt: 1 });
      }
      logEvent("error", "google_link_rpc_failed", {
        requestId,
        route,
        error: linkErr?.message ?? linkRow?.reason ?? "unknown",
      });
      return { kind: "error", reason: "server_error", status: 500 };
    }

    const outcome = linkRow.reason === "signed_in" ? "signed_in" : "linked";
    // Verified Google ownership unlocks any prior PIN-guessing lockout DoS on this profile
    if (typeof supabase?.rpc === "function") {
      try {
        await supabase.rpc("reset_recovery_pin_failures", {
          p_profile_id: auth.profileId,
        });
      } catch {
        /* non-fatal if migration RPC absent or mocked */
      }
    }
    await logSecurityEventBackground({
      eventType: outcome === "signed_in" ? "google_signin" : "google_link",
      profileId: auth.profileId,
      deviceId: auth.deviceId,
      ipHash,
      metadata: { provider: "google", outcome },
    });

    return {
      kind: outcome,
      profileId: auth.profileId,
      secretHash: auth.secretHash ?? null,
      rotatedInDb: false,
    };
  }

  // Case 3 & 4: Google sub belongs to another profile (ownerProfileId !== auth.profileId)
  const [sourceHasData, targetHasData] = await Promise.all([
    doesProfileHaveData(supabase, auth.profileId),
    doesProfileHaveData(supabase, ownerProfileId),
  ]);

  // Case 3: Current browser has NO marks/extra/custom subjects -> relink silently & safely
  if (!sourceHasData) {
    const newSecret = generateDeviceSecret();
    const newSecretHash = sha256Hex(newSecret);
    const { data: relinkRows, error: relinkErr } = await supabase.rpc(
      "relink_empty_profile_device",
      {
        p_device_id: auth.deviceId,
        p_source_id: auth.profileId,
        p_target_id: ownerProfileId,
        p_new_secret_hash: newSecretHash,
        p_copy_meta: true,
        p_expected_google_sub: sub,
      }
    );

    const relinkRow = Array.isArray(relinkRows)
      ? (relinkRows[0] as { relinked?: boolean; reason?: string } | undefined)
      : undefined;

    // Concurrent edit snuck onto source right before relink -> fall through to explicit conflict modal
    if (!relinkErr && relinkRow?.reason === "source_has_data") {
      logEvent("info", "google_relink_deferred_to_conflict", {
        requestId,
        route,
      });
    } else if (!relinkErr && relinkRow?.reason === "google_link_changed") {
      await logSecurityEventBackground({
        eventType: "google_auth_failed",
        profileId: auth.profileId,
        deviceId: auth.deviceId,
        ipHash,
        metadata: { reason: "google_link_changed" },
      });
      return { kind: "error", reason: "provider_error", status: 502 };
    } else if (relinkErr || !relinkRow?.relinked) {
      logEvent("error", "google_relink_empty_failed", {
        requestId,
        route,
        error: relinkErr?.message ?? relinkRow?.reason ?? "unknown",
      });
      return { kind: "error", reason: "server_error", status: 500 };
    } else {
      const { error: idUpdErr } = await supabase
        .from("auth_identities")
        .update({ email, name, last_login_at: new Date().toISOString() })
        .eq("provider", "google")
        .eq("provider_sub", sub);
      if (idUpdErr) {
        logEvent("warn", "google_identity_meta_update_failed", {
          requestId,
          route,
          error: idUpdErr.message,
        });
      }

      if (typeof supabase?.rpc === "function") {
        try {
          await supabase.rpc("reset_recovery_pin_failures", {
            p_profile_id: ownerProfileId,
          });
        } catch {
          /* non-fatal if migration RPC absent or mocked */
        }
      }

      await logSecurityEventBackground({
        eventType: "google_signin",
        profileId: ownerProfileId,
        deviceId: auth.deviceId,
        ipHash,
        metadata: { provider: "google", outcome: "relinked_empty", targetHasData },
      });

      return {
        kind: "signed_in",
        profileId: ownerProfileId,
        newSecret,
        secretHash: newSecretHash,
        rotatedInDb: true,
      };
    }
  }

  // Case 4: Both have data (or source has data while target is empty -> explicit consent)
  const pendingToken = signPendingLinkToken({
    jti: generateRandomBase64Url(24),
    sid: auth.profileId,
    tid: ownerProfileId,
    did: auth.deviceId,
    sub,
    email,
    name,
    exp: Math.floor(Date.now() / 1000) + OAUTH_TTL_SECONDS,
  });

  await logSecurityEventBackground({
    eventType: "google_conflict",
    profileId: auth.profileId,
    deviceId: auth.deviceId,
    ipHash,
    metadata: { provider: "google", sourceHasData, targetHasData },
  });

  return { kind: "conflict", pendingToken };
}

function markRowHasData(row: Record<string, unknown>): boolean {
  const legacyKeys = [
    "cia1",
    "cia2",
    "class_participation",
    "mcq1",
    "mcq2",
    "mcq3",
    "mcq4",
    "mcq5",
    "cia3",
    "end_sem",
  ];
  for (const k of legacyKeys) {
    if (typeof row[k] === "number" && Number.isFinite(row[k])) {
      return true;
    }
  }
  const custom = row.custom_marks;
  if (custom && typeof custom === "object" && !Array.isArray(custom)) {
    for (const val of Object.values(custom as Record<string, unknown>)) {
      if (typeof val === "number" && Number.isFinite(val)) {
        return true;
      }
    }
  }
  return false;
}

export async function doesProfileHaveData(
  supabase: SupabaseClient,
  profileId: string
): Promise<boolean> {
  if (typeof supabase?.rpc === "function") {
    try {
      const { data, error } = await supabase.rpc("profile_has_data", {
        p_profile_id: profileId,
      });
      if (!error && typeof data === "boolean") {
        return data;
      }
      if (error && !isMissingRelationError(error)) {
        throw new Error(error.message);
      }
    } catch (err) {
      if (err instanceof Error && !err.message.toLowerCase().includes("does not exist")) {
        throw err;
      }
    }
  }

  const [marksRes, extraRes, profRes] = await Promise.all([
    supabase
      .from("marks")
      .select("cia1, cia2, class_participation, mcq1, mcq2, mcq3, mcq4, mcq5, cia3, end_sem, custom_marks")
      .eq("profile_id", profileId)
      .limit(500),
    supabase
      .from("extra_marks")
      .select("marks")
      .eq("profile_id", profileId)
      .not("marks", "is", null)
      .limit(1),
    supabase
      .from("profiles")
      .select("has_custom_subjects")
      .eq("id", profileId)
      .maybeSingle(),
  ]);

  if (marksRes.error || extraRes.error || profRes.error) {
    throw new Error(
      marksRes.error?.message ?? extraRes.error?.message ?? profRes.error?.message ?? "profile_check_failed"
    );
  }

  if (Boolean(profRes.data?.has_custom_subjects)) return true;
  if (Array.isArray(extraRes.data) && extraRes.data.length > 0) return true;
  if (Array.isArray(marksRes.data)) {
    for (const row of marksRes.data) {
      if (markRowHasData(row as Record<string, unknown>)) return true;
    }
  }
  return false;
}
