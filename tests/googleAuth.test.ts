import crypto from "crypto";
import fs from "fs";
import path from "path";
import { SignJWT, createLocalJWKSet, exportJWK } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_ENV = { ...process.env };
const TEST_SECRET = "test-session-secret-0123456789abcdef0123456789abcdef";
const TEST_DEVICE_ID = "11111111-1111-4111-8111-111111111111";
const TEST_PROFILE_ID = "22222222-2222-4222-8222-222222222222";
const TEST_TARGET_PROFILE_ID = "33333333-3333-4333-8333-333333333333";
const TEST_CLIENT_ID = "12345-test.apps.googleusercontent.com";
const TEST_CLIENT_SECRET = "GOCSPX-test-secret";
const TEST_REDIRECT = "https://scoretracker-lyart.vercel.app/api/auth/google/callback";

const { mockSupabaseRef, mockGoogleOverridesRef, mockDashboardLoaderRef } = vi.hoisted(() => ({
  mockSupabaseRef: { current: null as any },
  mockGoogleOverridesRef: {
    current: {
      exchangeGoogleCode: null as ((...args: any[]) => Promise<any>) | null,
      verifyGoogleIdToken: null as ((...args: any[]) => Promise<any>) | null,
      verifyFirebaseGoogleIdToken: null as ((...args: any[]) => Promise<any>) | null,
    },
  },
  mockDashboardLoaderRef: { current: null as ((...args: any[]) => Promise<any>) | null },
}));

vi.mock("@/lib/server/supabaseAdmin", () => ({
  getSupabaseAdmin: () => mockSupabaseRef.current,
}));

vi.mock("@/lib/server/googleAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/server/googleAuth")>(
    "@/lib/server/googleAuth"
  );
  return {
    ...actual,
    exchangeGoogleCode: (...args: Parameters<typeof actual.exchangeGoogleCode>) =>
      mockGoogleOverridesRef.current.exchangeGoogleCode
        ? mockGoogleOverridesRef.current.exchangeGoogleCode(...args)
        : actual.exchangeGoogleCode(...args),
    verifyGoogleIdToken: (...args: Parameters<typeof actual.verifyGoogleIdToken>) =>
      mockGoogleOverridesRef.current.verifyGoogleIdToken
        ? mockGoogleOverridesRef.current.verifyGoogleIdToken(...args)
        : actual.verifyGoogleIdToken(...args),
    verifyFirebaseGoogleIdToken: (
      ...args: Parameters<typeof actual.verifyFirebaseGoogleIdToken>
    ) =>
      mockGoogleOverridesRef.current.verifyFirebaseGoogleIdToken
        ? mockGoogleOverridesRef.current.verifyFirebaseGoogleIdToken(...args)
        : actual.verifyFirebaseGoogleIdToken(...args),
  };
});

vi.mock("@/lib/server/dashboardLoader", async () => {
  const actual = await vi.importActual<typeof import("@/lib/server/dashboardLoader")>(
    "@/lib/server/dashboardLoader"
  );
  return {
    ...actual,
    loadDashboardForAuth: (...args: Parameters<typeof actual.loadDashboardForAuth>) =>
      mockDashboardLoaderRef.current
        ? mockDashboardLoaderRef.current(...args)
        : actual.loadDashboardForAuth(...args),
  };
});

function setGoogleEnv(enabled = true) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
  process.env.GOOGLE_AUTH_ENABLED = enabled ? "1" : "0";
  process.env.GOOGLE_AUTH_PROVIDER = "oauth";
  process.env.GOOGLE_CLIENT_ID = TEST_CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = TEST_CLIENT_SECRET;
  process.env.GOOGLE_REDIRECT_URI = TEST_REDIRECT;
}

const TEST_FIREBASE_PROJECT_ID = "mba-grade-tracker-test";

function setFirebaseEnv(enabled = true) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
  process.env.GOOGLE_AUTH_ENABLED = enabled ? "1" : "0";
  process.env.GOOGLE_AUTH_PROVIDER = "firebase";
  process.env.FIREBASE_PROJECT_ID = TEST_FIREBASE_PROJECT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_REDIRECT_URI;
}

describe("Google OAuth env, crypto, PKCE, and ID token verification", () => {
  beforeEach(() => {
    setGoogleEnv(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env = { ...ORIGINAL_ENV };
    mockSupabaseRef.current = null;
    mockGoogleOverridesRef.current.exchangeGoogleCode = null;
    mockGoogleOverridesRef.current.verifyGoogleIdToken = null;
    mockGoogleOverridesRef.current.verifyFirebaseGoogleIdToken = null;
    mockDashboardLoaderRef.current = null;
  });

  it("fails closed when GOOGLE_AUTH_ENABLED != 1 or redirect URI is malformed", async () => {
    const { getGoogleAuthEnv } = await import("@/lib/server/env");
    expect(getGoogleAuthEnv()).not.toBeNull();

    process.env.GOOGLE_AUTH_ENABLED = "0";
    expect(getGoogleAuthEnv()).toBeNull();

    process.env.GOOGLE_AUTH_ENABLED = "1";
    process.env.GOOGLE_REDIRECT_URI = "https://scoretracker-lyart.vercel.app/wrong-path";
    expect(getGoogleAuthEnv()).toBeNull();

    process.env.GOOGLE_REDIRECT_URI = "https://scoretracker-lyart.vercel.app/api/auth/google/callback?foo=bar";
    expect(getGoogleAuthEnv()).toBeNull();

    process.env.GOOGLE_REDIRECT_URI = "http://evil.example.com/api/auth/google/callback";
    expect(getGoogleAuthEnv()).toBeNull();

    // Production origin pinning rejects untrusted HTTPS hosts
    vi.stubEnv("NODE_ENV", "production");
    process.env.GOOGLE_REDIRECT_URI = "https://evil.example.com/api/auth/google/callback";
    expect(getGoogleAuthEnv()).toBeNull();

    process.env.GOOGLE_REDIRECT_URI = TEST_REDIRECT;
    expect(getGoogleAuthEnv()?.redirectOrigin).toBe("https://scoretracker-lyart.vercel.app");

    process.env.NEXT_PUBLIC_SITE_URL = "https://custom.example.edu";
    process.env.GOOGLE_REDIRECT_URI = "https://custom.example.edu/api/auth/google/callback";
    expect(getGoogleAuthEnv()?.redirectOrigin).toBe("https://custom.example.edu");
  });

  it("computes RFC 7636 PKCE S256 challenge and validates signed state/pending cookies", async () => {
    const {
      buildGoogleAuthorizeUrl,
      computePkceChallenge,
      signOAuthStateToken,
      signPendingLinkToken,
      verifyOAuthStateToken,
      verifyPendingLinkToken,
    } = await import("@/lib/server/googleAuth");
    const { getGoogleAuthEnv } = await import("@/lib/server/env");

    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(computePkceChallenge(verifier)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

    const env = getGoogleAuthEnv()!;
    const authUrl = new URL(
      buildGoogleAuthorizeUrl(env, {
        state: "state-token-0123456789",
        nonce: "nonce-token-0123456789",
        codeChallenge: computePkceChallenge(verifier),
      })
    );
    expect(authUrl.origin).toBe("https://accounts.google.com");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("prompt")).toBe("select_account");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(TEST_REDIRECT);

    const nowSec = Math.floor(Date.now() / 1000);
    const stateTok = signOAuthStateToken(
      {
        jti: "jti-0123456789abcdef",
        state: "state-0123456789abcdef",
        nonce: "nonce-0123456789abcdef",
        cv: "verifier-0123456789abcdef0123456789abcdef",
        did: TEST_DEVICE_ID,
        pid: TEST_PROFILE_ID,
        exp: nowSec + 600,
      },
      TEST_SECRET
    );
    expect(verifyOAuthStateToken(stateTok, [TEST_SECRET])?.did).toBe(TEST_DEVICE_ID);
    // Domain separation: state token must not verify as pending token
    expect(verifyPendingLinkToken(stateTok, [TEST_SECRET])).toBeNull();
    // Tampering fails
    const tampered = `${stateTok.slice(0, -1)}${stateTok.endsWith("a") ? "b" : "a"}`;
    expect(verifyOAuthStateToken(tampered, [TEST_SECRET])).toBeNull();
    // Expired fails
    const expired = signOAuthStateToken(
      {
        jti: "jti-0123456789abcdef",
        state: "state-0123456789abcdef",
        nonce: "nonce-0123456789abcdef",
        cv: "verifier-0123456789abcdef0123456789abcdef",
        did: TEST_DEVICE_ID,
        pid: TEST_PROFILE_ID,
        exp: nowSec - 10,
      },
      TEST_SECRET
    );
    expect(verifyOAuthStateToken(expired, [TEST_SECRET])).toBeNull();

    const pendingTok = signPendingLinkToken(
      {
        jti: "pjti-0123456789abcdef",
        sid: TEST_PROFILE_ID,
        tid: TEST_TARGET_PROFILE_ID,
        did: TEST_DEVICE_ID,
        sub: "google-sub-12345",
        email: "student@example.com",
        name: "Student",
        exp: nowSec + 600,
      },
      TEST_SECRET
    );
    expect(verifyPendingLinkToken(pendingTok, [TEST_SECRET])?.tid).toBe(TEST_TARGET_PROFILE_ID);
    expect(verifyOAuthStateToken(pendingTok, [TEST_SECRET])).toBeNull();
  });

  it("verifies RS256 Google ID tokens via JWKS and rejects bad aud, iss, exp, nonce, or email_verified", async () => {
    const { verifyGoogleIdToken } = await import("@/lib/server/googleAuth");
    const { getGoogleAuthEnv } = await import("@/lib/server/env");
    const env = getGoogleAuthEnv()!;

    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pubJwk = await exportJWK(publicKey);
    pubJwk.kid = "test-kid-1";
    pubJwk.alg = "RS256";
    pubJwk.use = "sig";
    const localJwks = createLocalJWKSet({ keys: [pubJwk] });

    const signId = async (claims: Record<string, unknown>, expSec = Math.floor(Date.now() / 1000) + 300) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "test-kid-1" })
        .setExpirationTime(expSec)
        .setIssuedAt()
        .sign(privateKey);

    const validTok = await signId({
      iss: "https://accounts.google.com",
      aud: TEST_CLIENT_ID,
      sub: "sub-immutable-001",
      email: "Student@Example.COM ",
      email_verified: true,
      name: "  Alice\u202E  ",
      nonce: "expected-nonce-123456",
    });
    const ok = await verifyGoogleIdToken(validTok, "expected-nonce-123456", env, localJwks as any);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.claims.sub).toBe("sub-immutable-001");
      expect(ok.claims.email).toBe("student@example.com");
      expect(ok.claims.name).toBe("Alice");
    }

    const wrongAud = await signId({
      iss: "https://accounts.google.com",
      aud: "other-client.apps.googleusercontent.com",
      sub: "sub-immutable-001",
      email_verified: true,
      nonce: "expected-nonce-123456",
    });
    expect((await verifyGoogleIdToken(wrongAud, "expected-nonce-123456", env, localJwks as any)).ok).toBe(false);

    const wrongIss = await signId({
      iss: "https://evil.example.com",
      aud: TEST_CLIENT_ID,
      sub: "sub-immutable-001",
      email_verified: true,
      nonce: "expected-nonce-123456",
    });
    expect((await verifyGoogleIdToken(wrongIss, "expected-nonce-123456", env, localJwks as any)).ok).toBe(false);

    const expired = await signId(
      {
        iss: "https://accounts.google.com",
        aud: TEST_CLIENT_ID,
        sub: "sub-immutable-001",
        email_verified: true,
        nonce: "expected-nonce-123456",
      },
      Math.floor(Date.now() / 1000) - 120
    );
    expect((await verifyGoogleIdToken(expired, "expected-nonce-123456", env, localJwks as any)).ok).toBe(false);

    const wrongNonce = await signId({
      iss: "https://accounts.google.com",
      aud: TEST_CLIENT_ID,
      sub: "sub-immutable-001",
      email_verified: true,
      nonce: "different-nonce",
    });
    expect((await verifyGoogleIdToken(wrongNonce, "expected-nonce-123456", env, localJwks as any)).ok).toBe(false);

    const unverifiedEmail = await signId({
      iss: "https://accounts.google.com",
      aud: TEST_CLIENT_ID,
      sub: "sub-immutable-001",
      email_verified: false,
      nonce: "expected-nonce-123456",
    });
    expect((await verifyGoogleIdToken(unverifiedEmail, "expected-nonce-123456", env, localJwks as any)).ok).toBe(false);

    const stringTrueEmail = await signId({
      iss: "https://accounts.google.com",
      aud: TEST_CLIENT_ID,
      sub: "sub-immutable-001",
      email_verified: "true",
      nonce: "expected-nonce-123456",
    });
    expect((await verifyGoogleIdToken(stringTrueEmail, "expected-nonce-123456", env, localJwks as any)).ok).toBe(false);
  });

  it("enforces fail-closed route guards, cross-site blocking, and cookie-only complete/unlink isolation", async () => {
    const { sha256Hex } = await import("@/lib/server/crypto");
    const secret = "backup-secret-value-0123456789";
    const secretHash = sha256Hex(secret);

    mockSupabaseRef.current = {
      rpc: vi.fn(async (name: string) => {
        if (name === "consume_rate_limit") {
          return { data: [{ allowed: true, remaining: 10, retry_after_seconds: 0 }], error: null };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "auth_identities") {
          return {
            delete: () => ({
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            }),
          };
        }
        return {
          insert: async () => ({ error: null }),
        };
      }),
    };

    const startRoute = await import("@/app/api/auth/google/start/route");
    const completeRoute = await import("@/app/api/auth/google/complete/route");
    const unlinkRoute = await import("@/app/api/auth/google/unlink/route");
    const { signSessionToken } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");

    // start blocks cross-site GET Login CSRF
    const crossSiteStart = await startRoute.GET(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/start", {
        headers: { "Sec-Fetch-Site": "cross-site" },
      })
    );
    expect(crossSiteStart.status).toBe(302);
    expect(crossSiteStart.headers.get("location")).toContain("auth=error");
    expect(crossSiteStart.headers.get("location")).toContain("reason=invalid_state");

    // start returns 503 when disabled
    process.env.GOOGLE_AUTH_ENABLED = "0";
    const disabledStart = await startRoute.GET(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/start")
    );
    expect(disabledStart.status).toBe(503);

    // unlink stays live even when GOOGLE_AUTH_ENABLED=0 (privacy control) with valid cookie
    const validCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      signSessionToken(TEST_DEVICE_ID, TEST_SECRET, secretHash)
    )}`;
    const unlinkRes = await unlinkRoute.POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/unlink", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: validCookie,
        },
        body: "{}",
      })
    );
    expect(unlinkRes.status).toBe(200);

    // complete rejects header-only auth (prevents stale localStorage hijack)
    process.env.GOOGLE_AUTH_ENABLED = "1";
    const headerOnlyComplete = await completeRoute.POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          "x-device-id": TEST_DEVICE_ID,
          "x-device-secret": secret,
        },
        body: "{}",
      })
    );
    expect(headerOnlyComplete.status).toBe(401);
  });

  it("extracts server-clock baseUpdatedAt cleanly before Zod validation", async () => {
    const { extractBaseUpdatedAt } = await import("@/lib/server/validation");
    const ok = extractBaseUpdatedAt({ cia1: 12, baseUpdatedAt: "2026-12-20T01:00:00.000Z" });
    expect(ok.invalid).toBe(false);
    expect(ok.baseUpdatedAt).toBe("2026-12-20T01:00:00.000Z");
    expect("baseUpdatedAt" in ok.cleanedBody).toBe(false);
    expect(ok.cleanedBody.cia1).toBe(12);

    const bad = extractBaseUpdatedAt({ cia1: 12, baseUpdatedAt: "not-a-date" });
    expect(bad.invalid).toBe(true);
  });

  it("enforces migration 20261221 security, RLS, trigger, lock-order, and client prefetch invariants", () => {
    const mig = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261221_google_auth_identities.sql"),
      "utf8"
    );
    expect(mig).toContain("CREATE TABLE IF NOT EXISTS public.auth_identities");
    expect(mig).toContain("CREATE TABLE IF NOT EXISTS public.oauth_used_nonces");
    expect(mig).toContain("REVOKE ALL ON public.auth_identities FROM public, anon, authenticated");
    expect(mig).toContain("REVOKE ALL ON public.oauth_used_nonces FROM public, anon, authenticated");
    expect(mig).toContain("CREATE TRIGGER marks_set_updated_at");
    expect(mig).toContain("CREATE TRIGGER extra_marks_set_updated_at");
    expect(mig).toContain("CREATE TRIGGER profile_subjects_set_updated_at");
    expect(mig).toContain("CREATE TRIGGER profiles_set_updated_at");
    expect(mig).toContain("hashtextextended('subjects:'");
    expect(mig).toContain("hashtextextended('profile:'");
    expect(mig).toContain("p_source_id < p_target_id");
    expect(mig).toContain("recovery_pin_failed_attempts");
    expect(mig).toContain("has_custom_subjects = true");
    expect(mig).toContain("date_trunc('milliseconds'");
    expect(mig).toContain("SET is_archived = false, updated_at = v_now");
    expect(mig).toContain("ON CONFLICT DO NOTHING");
    expect(mig).toContain("CREATE OR REPLACE FUNCTION public.profile_has_data");
    expect(mig).toContain("GREATEST(p_now, now(), COALESCE(v_row.updated_at + interval '1 millisecond', p_now))");
    expect(mig).toContain("'googleLinked'");
    expect(mig).not.toContain("'provider_sub'");

    const schemaSql = fs.readFileSync(path.join(process.cwd(), "supabase/schema.sql"), "utf8");
    expect(schemaSql).toContain("create table if not exists auth_identities");
    expect(schemaSql).toContain("create table if not exists oauth_used_nonces");
    expect(schemaSql).toContain("revoke all on function public.set_updated_at() from public, anon, authenticated");

    const dashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "components/DashboardClient.tsx"),
      "utf8"
    );
    const conflictBranch = dashboardSrc.slice(
      dashboardSrc.indexOf("else if (err.status === 409)"),
      dashboardSrc.indexOf("else if (err.status >= 400 && err.status < 500)")
    );
    expect(conflictBranch).toContain("onConflict?.(err.data)");
    expect(conflictBranch).not.toContain("dashboardSnapshotRef.current.marks");
    const flushExtraSlice = dashboardSrc.slice(dashboardSrc.indexOf("const flushExtra = useCallback"));
    const extraEnd = flushExtraSlice.indexOf("const flushAllPending = useCallback");
    const flushExtraBody = flushExtraSlice.slice(0, extraEnd);
    expect(flushExtraBody).toContain("extraMarks");
    expect(flushExtraBody).not.toContain(".marks.findIndex");

    // Dashboard Google sign-in buttons must initiate direct sign-in (never open ProfileModal first)
    expect(dashboardSrc).toContain("handleDirectGoogleSignIn");
    expect(dashboardSrc).toContain('window.location.assign("/api/auth/google/start")');
    const nudgeSlice = dashboardSrc.slice(dashboardSrc.indexOf("{showGoogleNudge && ("));
    const nudgeBody = nudgeSlice.slice(0, nudgeSlice.indexOf("{showPinNudge && ("));
    expect(nudgeBody).toContain("handleDirectGoogleSignIn()");
    expect(nudgeBody).not.toContain("openProfileModal");

    // Merge hardening SQL & client invariants
    expect(mig).toContain("DROP FUNCTION IF EXISTS public.relink_empty_profile_device(uuid, uuid, uuid, text, boolean);");
    expect(mig).toContain("DROP FUNCTION IF EXISTS public.merge_profiles(uuid, uuid, uuid, text);");
    expect(mig).toContain("p_expected_google_sub text DEFAULT NULL");
    expect(mig).toContain("google_link_changed");
    expect(mig).toContain("source_has_data");
    expect(mig).toContain("lower(ps.code) = lower(v_sm.subject_code)");
    expect(mig).toContain("upper(v_target_code) IN ('MBA134', 'MBA236')");
    expect(mig).toMatch(/FROM public\.marks\s+WHERE profile_id IN \(p_source_id, p_target_id\)\s+ORDER BY profile_id, subject_code\s+FOR UPDATE/);
    expect(mig).toMatch(/FROM public\.extra_marks\s+WHERE profile_id IN \(p_source_id, p_target_id\)\s+ORDER BY profile_id, type\s+FOR UPDATE/);

    const verifySql = fs.readFileSync(
      path.join(process.cwd(), "supabase/verify_google_auth_merge.sql"),
      "utf8"
    );
    expect(verifySql).toContain("BEGIN;");
    expect(verifySql).toContain("ROLLBACK;");

    expect(dashboardSrc).toContain("const startProfileId =");
    expect(dashboardSrc).toContain("isSameProfile()");
    expect(dashboardSrc).toContain('msg?.data?.type === "profile-changed"');
    expect(dashboardSrc).toContain("} else if (!authOutcome && !authOutcomeHandledRef.current)");
    expect(dashboardSrc).toMatch(/completeGoogleAuth\(\);[\s\S]{0,120}syncEpochRef\.current \+= 1/);
    expect(dashboardSrc).toMatch(/onResolved=\{\(result\) => \{[\s\S]{0,300}syncEpochRef\.current \+= 1/);

    const conflictModalSrc = fs.readFileSync(
      path.join(process.cwd(), "components/GoogleConflictModal.tsx"),
      "utf8"
    );
    expect(conflictModalSrc).toContain("clearPending === true");
    expect(conflictModalSrc).toContain("status === 500 || status === 503");
    expect(conflictModalSrc).toContain("configured subject");

    const pageSrc = fs.readFileSync(path.join(process.cwd(), "app/page.tsx"), "utf8");
    expect(pageSrc).toContain("auth=");
    expect(pageSrc).toContain("EARLY_PREFETCH_SCRIPT");

    const swSrc = fs.readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8");
    expect(swSrc).toContain('url.pathname.startsWith("/api/")');
    expect(swSrc).toContain("!url.search");
  });
});

describe("Google OAuth callback, resolve, and optimistic mark conflict integration", () => {
  let ipCounter = 1;
  const nextIp = () => `198.51.100.${(ipCounter++ % 250) + 1}`;
  const BASE_SECRET = "backup-secret-value-0123456789";

  beforeEach(() => {
    setGoogleEnv(true);
    mockGoogleOverridesRef.current.exchangeGoogleCode = async () => ({
      ok: true,
      idToken: "mock-id-token",
    });
    mockGoogleOverridesRef.current.verifyGoogleIdToken = async () => ({
      ok: true,
      claims: {
        sub: "google-sub-immutable-999",
        email: "student@example.com",
        name: "Student Name",
      },
    });
    mockDashboardLoaderRef.current = async () => ({
      ok: true,
      data: { profileId: TEST_TARGET_PROFILE_ID },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env = { ...ORIGINAL_ENV };
    mockSupabaseRef.current = null;
    mockGoogleOverridesRef.current.exchangeGoogleCode = null;
    mockGoogleOverridesRef.current.verifyGoogleIdToken = null;
    mockGoogleOverridesRef.current.verifyFirebaseGoogleIdToken = null;
    mockDashboardLoaderRef.current = null;
  });

  function buildCallbackSupabase(opts: {
    secretHash: string;
    nonceAllowed?: boolean;
    existingBySub?: string | null;
    existingByProfile?: string | null;
    linkResult?: { linked: boolean; reason: string };
    sourceHasData?: boolean;
    targetHasData?: boolean;
    relinkResult?: { relinked: boolean; reason: string };
  }) {
    const rpc = vi.fn(async (name: string) => {
      if (name === "consume_rate_limit") {
        return { data: [{ allowed: true, remaining: 10, retry_after_seconds: 0 }], error: null };
      }
      if (name === "consume_oauth_nonce") {
        return { data: opts.nonceAllowed ?? true, error: null };
      }
      if (name === "link_google_identity") {
        return { data: [opts.linkResult ?? { linked: true, reason: "linked" }], error: null };
      }
      if (name === "profile_has_data") {
        return { data: Boolean(opts.sourceHasData), error: null };
      }
      if (name === "relink_empty_profile_device") {
        return { data: [opts.relinkResult ?? { relinked: true, reason: "relinked" }], error: null };
      }
      return { data: null, error: null };
    });

    const profileHasDataCalls: string[] = [];
    const from = vi.fn((table: string) => {
      if (table === "devices") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  device_id: TEST_DEVICE_ID,
                  profile_id: TEST_PROFILE_ID,
                  secret_hash: opts.secretHash,
                  revoked_at: null,
                  claimed_at: new Date().toISOString(),
                  last_seen_at: new Date().toISOString(),
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "auth_identities") {
        return {
          select: (col: string) => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  if (col === "profile_id") {
                    return {
                      data: opts.existingBySub ? { profile_id: opts.existingBySub } : null,
                      error: null,
                    };
                  }
                  return {
                    data: opts.existingByProfile ? { provider_sub: opts.existingByProfile } : null,
                    error: null,
                  };
                },
              }),
            }),
          }),
          update: () => ({
            eq: () => ({
              eq: async () => ({ error: null }),
            }),
          }),
        };
      }
      return { insert: async () => ({ error: null }) };
    });

    rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
      if (name === "consume_rate_limit") {
        return { data: [{ allowed: true, remaining: 10, retry_after_seconds: 0 }], error: null };
      }
      if (name === "consume_oauth_nonce") {
        return { data: opts.nonceAllowed ?? true, error: null };
      }
      if (name === "link_google_identity") {
        return { data: [opts.linkResult ?? { linked: true, reason: "linked" }], error: null };
      }
      if (name === "profile_has_data") {
        const pid = String(args?.p_profile_id ?? "");
        profileHasDataCalls.push(pid);
        if (pid === TEST_TARGET_PROFILE_ID) {
          return { data: Boolean(opts.targetHasData), error: null };
        }
        return { data: Boolean(opts.sourceHasData), error: null };
      }
      if (name === "relink_empty_profile_device") {
        return { data: [opts.relinkResult ?? { relinked: true, reason: "relinked" }], error: null };
      }
      return { data: null, error: null };
    });

    return { rpc, from, profileHasDataCalls };
  }

  async function makeCallbackRequest(params: {
    query?: string;
    state?: string;
    did?: string;
    pid?: string;
    secretHash: string;
    includeSession?: boolean;
  }) {
    const { signSessionToken } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");
    const { OAUTH_STATE_COOKIE_NAME, signOAuthStateToken } = await import("@/lib/server/googleAuth");

    const state = params.state ?? "state-valid-0123456789abcdef";
    const stateCookie = signOAuthStateToken(
      {
        jti: "jti-callback-0123456789abcdef",
        state,
        nonce: "nonce-callback-0123456789",
        cv: "verifier-callback-0123456789abcdef0123456789",
        did: params.did ?? TEST_DEVICE_ID,
        pid: params.pid ?? TEST_PROFILE_ID,
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      TEST_SECRET
    );
    const cookies = [`${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(stateCookie)}`];
    if (params.includeSession !== false) {
      cookies.push(
        `${SESSION_COOKIE_NAME}=${encodeURIComponent(
          signSessionToken(TEST_DEVICE_ID, TEST_SECRET, params.secretHash)
        )}`
      );
    }

    const q = params.query ?? `code=auth-code-123&state=${encodeURIComponent(state)}`;
    return new Request(`https://scoretracker-lyart.vercel.app/api/auth/google/callback?${q}`, {
      headers: {
        Cookie: cookies.join("; "),
        "x-forwarded-for": nextIp(),
      },
    });
  }

  it("handles callback access_denied, state_mismatch, device_mismatch, and state_replayed", async () => {
    const { sha256Hex } = await import("@/lib/server/crypto");
    const callbackRoute = await import("@/app/api/auth/google/callback/route");
    const secretHash = sha256Hex(BASE_SECRET);

    mockSupabaseRef.current = buildCallbackSupabase({ secretHash });

    const cancelled = await callbackRoute.GET(
      await makeCallbackRequest({ query: "error=access_denied", secretHash })
    );
    expect(cancelled.status).toBe(302);
    expect(cancelled.headers.get("location")).toContain("auth=error");
    expect(cancelled.headers.get("location")).toContain("reason=cancelled");

    const mismatch = await callbackRoute.GET(
      await makeCallbackRequest({ query: "code=auth-code-123&state=wrong-state", secretHash })
    );
    expect(mismatch.status).toBe(302);
    expect(mismatch.headers.get("location")).toContain("reason=invalid_state");

    const deviceMismatch = await callbackRoute.GET(
      await makeCallbackRequest({ did: "99999999-9999-4999-8999-999999999999", secretHash })
    );
    expect(deviceMismatch.status).toBe(302);
    expect(deviceMismatch.headers.get("location")).toContain("reason=invalid_state");

    mockSupabaseRef.current = buildCallbackSupabase({ secretHash, nonceAllowed: false });
    const replayed = await callbackRoute.GET(await makeCallbackRequest({ secretHash }));
    expect(replayed.status).toBe(302);
    expect(replayed.headers.get("location")).toContain("reason=expired");
  });

  it("handles callback Cases 1–5 (linked, signed_in, relinked_empty, conflict HttpOnly cookie, already_linked_other)", async () => {
    const { sha256Hex } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");
    const { GOOGLE_PENDING_COOKIE_NAME } = await import("@/lib/server/googleAuth");
    const callbackRoute = await import("@/app/api/auth/google/callback/route");
    const secretHash = sha256Hex(BASE_SECRET);

    // Case 1: linked
    mockSupabaseRef.current = buildCallbackSupabase({
      secretHash,
      linkResult: { linked: true, reason: "linked" },
    });
    const res1 = await callbackRoute.GET(await makeCallbackRequest({ secretHash }));
    expect(res1.status).toBe(302);
    expect(res1.headers.get("location")).toBe("https://scoretracker-lyart.vercel.app/?auth=linked");
    expect(res1.headers.get("set-cookie")).toContain(`${SESSION_COOKIE_NAME}=`);

    // Case 2: signed_in (same profile)
    mockSupabaseRef.current = buildCallbackSupabase({
      secretHash,
      existingBySub: TEST_PROFILE_ID,
      existingByProfile: "google-sub-immutable-999",
      linkResult: { linked: true, reason: "signed_in" },
    });
    const res2 = await callbackRoute.GET(await makeCallbackRequest({ secretHash }));
    expect(res2.status).toBe(302);
    expect(res2.headers.get("location")).toBe("https://scoretracker-lyart.vercel.app/?auth=signed_in");

    // Case 3: empty browser relinks silently to existing Google profile
    const sb3 = buildCallbackSupabase({
      secretHash,
      existingBySub: TEST_TARGET_PROFILE_ID,
      sourceHasData: false,
      targetHasData: true,
    });
    mockSupabaseRef.current = sb3;
    const res3 = await callbackRoute.GET(await makeCallbackRequest({ secretHash }));
    expect(res3.status).toBe(302);
    expect(res3.headers.get("location")).toBe("https://scoretracker-lyart.vercel.app/?auth=signed_in");
    expect(sb3.rpc).toHaveBeenCalledWith(
      "relink_empty_profile_device",
      expect.objectContaining({
        p_device_id: TEST_DEVICE_ID,
        p_source_id: TEST_PROFILE_ID,
        p_target_id: TEST_TARGET_PROFILE_ID,
        p_copy_meta: true,
        p_expected_google_sub: "google-sub-immutable-999",
      })
    );

    // Case 3 race: concurrent edit made source non-empty -> falls through cleanly to conflict modal
    mockSupabaseRef.current = buildCallbackSupabase({
      secretHash,
      existingBySub: TEST_TARGET_PROFILE_ID,
      sourceHasData: false,
      targetHasData: true,
      relinkResult: { relinked: false, reason: "source_has_data" },
    });
    const res3Race = await callbackRoute.GET(await makeCallbackRequest({ secretHash }));
    expect(res3Race.status).toBe(302);
    expect(res3Race.headers.get("location")).toBe("https://scoretracker-lyart.vercel.app/?auth=conflict");
    expect(res3Race.headers.get("set-cookie") ?? "").toContain(`${GOOGLE_PENDING_COOKIE_NAME}=`);

    // Case 4: conflict sets HttpOnly pending cookie and leaks NO token in redirect URL
    mockSupabaseRef.current = buildCallbackSupabase({
      secretHash,
      existingBySub: TEST_TARGET_PROFILE_ID,
      sourceHasData: true,
      targetHasData: true,
    });
    const res4 = await callbackRoute.GET(await makeCallbackRequest({ secretHash }));
    expect(res4.status).toBe(302);
    expect(res4.headers.get("location")).toBe("https://scoretracker-lyart.vercel.app/?auth=conflict");
    const setCookie4 = res4.headers.get("set-cookie") ?? "";
    expect(setCookie4).toContain(`${GOOGLE_PENDING_COOKIE_NAME}=`);
    expect(setCookie4.toLowerCase()).toContain("httponly");

    // Case 5: already linked to a different Google account
    mockSupabaseRef.current = buildCallbackSupabase({
      secretHash,
      existingByProfile: "other-google-sub-000",
    });
    const res5 = await callbackRoute.GET(await makeCallbackRequest({ secretHash }));
    expect(res5.status).toBe(302);
    expect(res5.headers.get("location")).toContain("reason=already_linked_other");
  });

  it("handles resolve merge, use_cloud, replay 409, mismatched did/sid 400, and source_missing 409", async () => {
    const { sha256Hex, signSessionToken } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");
    const { GOOGLE_PENDING_COOKIE_NAME, signPendingLinkToken } = await import("@/lib/server/googleAuth");
    const resolveRoute = await import("@/app/api/auth/google/resolve/route");
    const secretHash = sha256Hex(BASE_SECRET);

    const makeResolveReq = (choice: "merge" | "use_cloud", overrides?: { did?: string; sid?: string; jti?: string }) => {
      const pendingTok = signPendingLinkToken(
        {
          jti: overrides?.jti ?? "pjti-resolve-0123456789abcdef",
          sid: overrides?.sid ?? TEST_PROFILE_ID,
          tid: TEST_TARGET_PROFILE_ID,
          did: overrides?.did ?? TEST_DEVICE_ID,
          sub: "google-sub-immutable-999",
          email: "student@example.com",
          name: "Student Name",
          exp: Math.floor(Date.now() / 1000) + 600,
        },
        TEST_SECRET
      );
      const sessTok = signSessionToken(TEST_DEVICE_ID, TEST_SECRET, secretHash);
      return new Request("https://scoretracker-lyart.vercel.app/api/auth/google/resolve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessTok)}; ${GOOGLE_PENDING_COOKIE_NAME}=${encodeURIComponent(pendingTok)}`,
          "x-forwarded-for": nextIp(),
        },
        body: JSON.stringify({ choice }),
      });
    };

    const usedNonces = new Set<string>();
    const makeResolveSupabase = (opts?: { mergeResult?: { merged: boolean; reason: string } }) => {
      const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
        if (name === "consume_rate_limit") {
          return { data: [{ allowed: true, remaining: 10, retry_after_seconds: 0 }], error: null };
        }
        if (name === "consume_oauth_nonce") {
          const jti = String(args?.p_jti ?? "");
          if (usedNonces.has(jti)) return { data: false, error: null };
          usedNonces.add(jti);
          return { data: true, error: null };
        }
        if (name === "merge_profiles") {
          return { data: [opts?.mergeResult ?? { merged: true, reason: "merged" }], error: null };
        }
        if (name === "relink_empty_profile_device") {
          return { data: [{ relinked: true, reason: "relinked" }], error: null };
        }
        return { data: null, error: null };
      });
      const from = vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "auth_identities") {
          return { update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) };
        }
        return { insert: async () => ({ error: null }) };
      });
      return { rpc, from };
    };

    // merge happy path + double-submit replay 409
    const sbMerge = makeResolveSupabase();
    mockSupabaseRef.current = sbMerge;
    const mergeRes = await resolveRoute.POST(makeResolveReq("merge", { jti: "pjti-merge-once-0123456789" }));
    expect(mergeRes.status).toBe(200);
    const mergeJson = await mergeRes.json();
    expect(mergeJson.ok).toBe(true);
    expect(mergeJson.choice).toBe("merge");
    expect(mergeJson.profileId).toBe(TEST_TARGET_PROFILE_ID);
    expect(sbMerge.rpc).toHaveBeenCalledWith(
      "merge_profiles",
      expect.objectContaining({
        p_source_id: TEST_PROFILE_ID,
        p_target_id: TEST_TARGET_PROFILE_ID,
        p_expected_google_sub: "google-sub-immutable-999",
      })
    );

    const replayRes = await resolveRoute.POST(makeResolveReq("merge", { jti: "pjti-merge-once-0123456789" }));
    expect(replayRes.status).toBe(409);
    expect((await replayRes.json()).clearPending).toBe(true);

    // use_cloud happy path (must set p_copy_meta: false & p_expected_google_sub)
    const sbCloud = makeResolveSupabase();
    mockSupabaseRef.current = sbCloud;
    const cloudRes = await resolveRoute.POST(makeResolveReq("use_cloud", { jti: "pjti-cloud-once-0123456789" }));
    expect(cloudRes.status).toBe(200);
    expect(sbCloud.rpc).toHaveBeenCalledWith(
      "relink_empty_profile_device",
      expect.objectContaining({
        p_source_id: TEST_PROFILE_ID,
        p_target_id: TEST_TARGET_PROFILE_ID,
        p_copy_meta: false,
        p_expected_google_sub: "google-sub-immutable-999",
      })
    );

    // mismatched did / sid -> 400
    const badDid = await resolveRoute.POST(
      makeResolveReq("merge", { did: "88888888-8888-4888-8888-888888888888", jti: "pjti-baddid-0123456789ab" })
    );
    expect(badDid.status).toBe(400);
    expect((await badDid.json()).clearPending).toBe(true);

    const badSid = await resolveRoute.POST(
      makeResolveReq("merge", { sid: "77777777-7777-4777-8777-777777777777", jti: "pjti-badsid-0123456789ab" })
    );
    expect(badSid.status).toBe(400);

    // source_missing -> 409
    mockSupabaseRef.current = makeResolveSupabase({
      mergeResult: { merged: false, reason: "source_missing" },
    });
    const missingRes = await resolveRoute.POST(
      makeResolveReq("merge", { jti: "pjti-missing-0123456789ab" })
    );
    expect(missingRes.status).toBe(409);

    // google_link_changed -> 409 with clearPending: true
    mockSupabaseRef.current = makeResolveSupabase({
      mergeResult: { merged: false, reason: "google_link_changed" },
    });
    const linkChangedRes = await resolveRoute.POST(
      makeResolveReq("merge", { jti: "pjti-linkchg-0123456789ab" })
    );
    expect(linkChangedRes.status).toBe(409);
    expect((await linkChangedRes.json()).clearPending).toBe(true);
  });

  it("saveMarksPatchAtomic detects stale expectedUpdatedAt and avoids false 409 on DB clock ahead", async () => {
    const { saveMarksPatchAtomic } = await import("@/lib/server/marksHelpers");
    const t0 = "2026-12-20T01:00:00.000Z";
    const tNewer = "2026-12-20T01:00:05.000Z";
    const tAhead = "2026-12-20T01:00:30.000Z";

    // Pre-RPC stale detection
    const rpcSpy = vi.fn();
    const stalePre = await saveMarksPatchAtomic(
      { rpc: rpcSpy } as any,
      TEST_PROFILE_ID,
      "MBA131",
      [],
      { cia1: 10 },
      { cia1: 14, updated_at: tNewer },
      tNewer,
      t0
    );
    expect(stalePre.conflict).toBe(true);
    expect(rpcSpy).not.toHaveBeenCalled();

    // Post-RPC unchanged-existing detection (DB returned same updated_at as existing, newer than expected)
    const staleRpc = await saveMarksPatchAtomic(
      {
        rpc: vi.fn(async () => ({
          data: [{ subject_code: "MBA131", cia1: 14, updated_at: tNewer }],
          error: null,
        })),
      } as any,
      TEST_PROFILE_ID,
      "MBA131",
      [],
      { cia1: 10 },
      { cia1: 14, updated_at: tNewer },
      "2026-12-20T01:00:06.000Z",
      t0
    );
    expect(staleRpc.conflict).toBe(true);

    // Matching expectedUpdatedAt with DB clock ahead (saved_at > effectiveNow) must NOT false-409
    const dbAheadOk = await saveMarksPatchAtomic(
      {
        rpc: vi.fn(async () => ({
          data: [{ subject_code: "MBA131", cia1: 12, updated_at: tAhead }],
          error: null,
        })),
      } as any,
      TEST_PROFILE_ID,
      "MBA131",
      [],
      { cia1: 12 },
      { cia1: 10, updated_at: t0 },
      "2026-12-20T01:00:01.000Z",
      t0
    );
    expect(dbAheadOk.conflict).toBeUndefined();
    expect(dbAheadOk.error).toBeNull();
    expect(dbAheadOk.row?.cia1).toBe(12);

    // Null expectedUpdatedAt always writes normally
    const noGuardOk = await saveMarksPatchAtomic(
      {
        rpc: vi.fn(async () => ({
          data: [{ subject_code: "MBA131", cia1: 11, updated_at: tNewer }],
          error: null,
        })),
      } as any,
      TEST_PROFILE_ID,
      "MBA131",
      [],
      { cia1: 11 },
      { cia1: 10, updated_at: t0 },
      tNewer,
      null
    );
    expect(noGuardOk.conflict).toBeUndefined();
    expect(noGuardOk.error).toBeNull();
  });

  it("handles long Unicode pending link tokens, DB-persisted extra_marks updated_at, and 23503 retryable 503", async () => {
    const { signPendingLinkToken, verifyPendingLinkToken } = await import("@/lib/server/googleAuth");
    const { sha256Hex, signSessionToken } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");
    const extraRoute = await import("@/app/api/extra-marks/[type]/route");
    const marksRoute = await import("@/app/api/marks/[subjectCode]/route");

    const tok = signPendingLinkToken(
      {
        jti: "pjti-long-name-0123456789abcdef",
        sid: TEST_PROFILE_ID,
        tid: TEST_TARGET_PROFILE_ID,
        did: TEST_DEVICE_ID,
        sub: "s".repeat(250),
        email: `${"a".repeat(60)}@${"b".repeat(60)}.example.com`,
        name: "🚀".repeat(60),
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      TEST_SECRET
    );
    const verified = verifyPendingLinkToken(tok, [TEST_SECRET]);
    expect(verified).not.toBeNull();
    expect(verified?.name?.length).toBeLessThanOrEqual(80);

    const secretHash = sha256Hex(BASE_SECRET);
    const sessCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      signSessionToken(TEST_DEVICE_ID, TEST_SECRET, secretHash)
    )}`;
    const dbPersistedAt = "2026-12-20T05:12:34.567Z";

    // extra_marks returns DB-persisted updated_at
    mockSupabaseRef.current = {
      rpc: vi.fn(),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          upsert: () => ({
            select: () => ({
              single: async () => ({ data: { marks: 10, updated_at: dbPersistedAt }, error: null }),
            }),
          }),
        };
      }),
    };
    const extraOk = await extraRoute.PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/extra-marks/mentoring", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
        },
        body: JSON.stringify({ marks: 10 }),
      }),
      { params: Promise.resolve({ type: "mentoring" }) }
    );
    expect(extraOk.status).toBe(200);
    expect((await extraOk.json()).updatedAt).toBe(dbPersistedAt);

    // extra_marks maps FK 23503 (concurrent profile delete during merge) -> 503
    mockSupabaseRef.current = {
      rpc: vi.fn(),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          upsert: () => ({
            select: () => ({
              single: async () => ({ data: null, error: { code: "23503", message: "fk violation" } }),
            }),
          }),
        };
      }),
    };
    const extraFk = await extraRoute.PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/extra-marks/mentoring", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
        },
        body: JSON.stringify({ marks: 10 }),
      }),
      { params: Promise.resolve({ type: "mentoring" }) }
    );
    expect(extraFk.status).toBe(503);

    // marks maps FK 23503 -> 503
    mockSupabaseRef.current = {
      rpc: vi.fn(async (name: string) => {
        if (name === "save_device_mark") {
          return { data: null, error: { code: "23503", message: "fk violation" } };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "profile_subjects") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
                limit: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { has_custom_subjects: false }, error: null }),
              }),
            }),
          };
        }
        if (table === "subjects") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { code: "MBA131" },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        };
      }),
    };
    const marksFk = await marksRoute.PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/marks/MBA131", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
        },
        body: JSON.stringify({ cia1: 12 }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );
    expect(marksFk.status).toBe(503);
  });
});

describe("Firebase Auth env, JWKS verification, route parity, and config invariants", () => {
  let ipCounter = 1;
  const nextIp = () => `203.0.113.${(ipCounter++ % 250) + 1}`;
  const BASE_SECRET = "backup-secret-value-0123456789";

  beforeEach(() => {
    setFirebaseEnv(true);
    mockDashboardLoaderRef.current = async (_sb: unknown, auth: { profileId: string }) => ({
      ok: true,
      data: {
        deviceId: TEST_DEVICE_ID,
        profileId: auth.profileId,
        googleAuthEnabled: true,
        googleAuthProvider: "firebase",
        subjects: [],
        marks: [],
        extraMarks: [],
        profile: {
          name: "Student",
          reg_no: null,
          hasRecoveryPin: false,
          hasRecoveryKey: false,
          googleLinked: true,
          googleEmail: "student@example.com",
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env = { ...ORIGINAL_ENV };
    mockSupabaseRef.current = null;
    mockGoogleOverridesRef.current.verifyFirebaseGoogleIdToken = null;
    mockDashboardLoaderRef.current = null;
  });

  it("enforces fail-closed Firebase env checks and strict mode isolation", async () => {
    const {
      getFirebaseAuthEnv,
      getGoogleAuthEnv,
      getGoogleAuthMode,
      isGoogleAuthEnabled,
    } = await import("@/lib/server/env");

    expect(getGoogleAuthMode()).toBe("firebase");
    expect(isGoogleAuthEnabled()).toBe(true);
    expect(getFirebaseAuthEnv()?.projectId).toBe(TEST_FIREBASE_PROJECT_ID);
    // Legacy direct OAuth must fail closed when Firebase mode is active
    expect(getGoogleAuthEnv()).toBeNull();

    // Disabled
    process.env.GOOGLE_AUTH_ENABLED = "0";
    expect(getFirebaseAuthEnv()).toBeNull();
    expect(getGoogleAuthMode()).toBe("disabled");
    expect(isGoogleAuthEnabled()).toBe(false);

    // Invalid project ID
    process.env.GOOGLE_AUTH_ENABLED = "1";
    process.env.FIREBASE_PROJECT_ID = "INVALID_PROJECT!";
    expect(getFirebaseAuthEnv()).toBeNull();

    // Production origin pinning rejects untrusted NEXT_PUBLIC_SITE_URL
    process.env.FIREBASE_PROJECT_ID = TEST_FIREBASE_PROJECT_ID;
    vi.stubEnv("NODE_ENV", "production");
    process.env.NEXT_PUBLIC_SITE_URL = "https://evil.example.com";
    expect(getFirebaseAuthEnv()).toBeNull();

    process.env.NEXT_PUBLIC_SITE_URL = "https://scoretracker-lyart.vercel.app";
    expect(getFirebaseAuthEnv()?.redirectOrigin).toBe("https://scoretracker-lyart.vercel.app");

    // Switching to legacy oauth mode disables Firebase env cleanly
    setGoogleEnv(true);
    expect(getGoogleAuthMode()).toBe("oauth");
    expect(getFirebaseAuthEnv()).toBeNull();
    expect(getGoogleAuthEnv()).not.toBeNull();
  });

  it("verifies Firebase RS256 ID tokens, extracts google.com sub, and rejects spoofed/stale claims", async () => {
    const { verifyFirebaseGoogleIdToken } = await import("@/lib/server/googleAuth");
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pubJwk = await exportJWK(publicKey);
    pubJwk.kid = "fb-kid-1";
    pubJwk.alg = "RS256";
    pubJwk.use = "sig";
    const localJwks = createLocalJWKSet({ keys: [pubJwk] });

    const nowSec = Math.floor(Date.now() / 1000);
    const signFb = async (claims: Record<string, unknown>, expSec = nowSec + 3600) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "fb-kid-1" })
        .setExpirationTime(expSec)
        .sign(privateKey);

    const baseClaims = {
      iss: `https://securetoken.google.com/${TEST_FIREBASE_PROJECT_ID}`,
      aud: TEST_FIREBASE_PROJECT_ID,
      sub: "firebase-uid-xyz",
      iat: nowSec - 10,
      auth_time: nowSec - 20,
      email: "  Student@Example.EDU ",
      email_verified: true,
      name: "  Alice\u202E  ",
      firebase: {
        sign_in_provider: "google.com",
        identities: { "google.com": ["109876543210987654321"] },
      },
    };

    const valid = await verifyFirebaseGoogleIdToken(
      await signFb(baseClaims),
      TEST_FIREBASE_PROJECT_ID,
      localJwks as any,
      { nowSec }
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      // Must extract immutable Google sub — NEVER Firebase uid
      expect(valid.claims.sub).toBe("109876543210987654321");
      expect(valid.claims.firebaseUid).toBe("firebase-uid-xyz");
      expect(valid.claims.email).toBe("student@example.edu");
      expect(valid.claims.name).toBe("Alice");
    }

    const rejectCases: Record<string, Record<string, unknown>> = {
      wrongAud: { ...baseClaims, aud: "other-project" },
      wrongIss: { ...baseClaims, iss: "https://securetoken.google.com/other-project" },
      futureIat: { ...baseClaims, iat: nowSec + 120 },
      staleAuthTime: { ...baseClaims, auth_time: nowSec - 900 },
      unverifiedEmail: { ...baseClaims, email_verified: false },
      stringEmailVerified: { ...baseClaims, email_verified: "true" },
      passwordProvider: {
        ...baseClaims,
        firebase: { sign_in_provider: "password", identities: { email: ["a@b.com"] } },
      },
      missingGoogleIdentity: {
        ...baseClaims,
        firebase: { sign_in_provider: "google.com", identities: {} },
      },
    };

    for (const [label, claims] of Object.entries(rejectCases)) {
      const res = await verifyFirebaseGoogleIdToken(
        await signFb(claims),
        TEST_FIREBASE_PROJECT_ID,
        localJwks as any,
        { nowSec }
      );
      expect(res.ok, `expected ${label} to be rejected`).toBe(false);
    }

    const expired = await signFb(baseClaims, nowSec - 120);
    expect(
      (
        await verifyFirebaseGoogleIdToken(expired, TEST_FIREBASE_PROJECT_ID, localJwks as any, {
          nowSec,
        })
      ).ok
    ).toBe(false);
  });

  it("handles POST /api/auth/google/firebase guards, replay 409, Cases 1-5 parity, and preview/resolve/unlink without legacy keys", async () => {
    const { sha256Hex, signSessionToken } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");
    const { GOOGLE_PENDING_COOKIE_NAME } = await import("@/lib/server/googleAuth");
    const fbRoute = await import("@/app/api/auth/google/firebase/route");
    const startRoute = await import("@/app/api/auth/google/start/route");
    const previewRoute = await import("@/app/api/auth/google/preview/route");
    const unlinkRoute = await import("@/app/api/auth/google/unlink/route");

    const secretHash = sha256Hex(BASE_SECRET);
    const sessCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      signSessionToken(TEST_DEVICE_ID, TEST_SECRET, secretHash)
    )}`;
    const makeFbReq = (
      idToken = "mock-valid-firebase-id-token-".padEnd(96, "x"),
      headers: Record<string, string> = {}
    ) =>
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/firebase", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
          "x-forwarded-for": nextIp(),
          ...headers,
        },
        body: JSON.stringify({ idToken }),
      });

    mockGoogleOverridesRef.current.verifyFirebaseGoogleIdToken = async () => ({
      ok: true,
      claims: {
        sub: "google-sub-fb-999",
        firebaseUid: "fb-uid-999",
        email: "student@example.com",
        name: "Student Name",
        authTime: Math.floor(Date.now() / 1000) - 5,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    });

    const usedNonces = new Set<string>();
    const makeSupabase = (opts: {
      existingBySub?: string | null;
      existingByProfile?: string | null;
      linkResult?: { linked: boolean; reason: string };
      sourceHasData?: boolean;
      targetHasData?: boolean;
      relinkResult?: { relinked: boolean; reason: string };
    }) => {
      let deviceUpdates = 0;
      const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
        if (name === "consume_rate_limit") {
          return { data: [{ allowed: true, remaining: 10, retry_after_seconds: 0 }], error: null };
        }
        if (name === "consume_oauth_nonce") {
          const jti = String(args?.p_jti ?? "");
          if (usedNonces.has(jti)) return { data: false, error: null };
          usedNonces.add(jti);
          return { data: true, error: null };
        }
        if (name === "link_google_identity") {
          return { data: [opts.linkResult ?? { linked: true, reason: "linked" }], error: null };
        }
        if (name === "profile_has_data") {
          return {
            data:
              String(args?.p_profile_id ?? "") === TEST_TARGET_PROFILE_ID
                ? Boolean(opts.targetHasData)
                : Boolean(opts.sourceHasData),
            error: null,
          };
        }
        if (name === "relink_empty_profile_device") {
          return { data: [opts.relinkResult ?? { relinked: true, reason: "relinked" }], error: null };
        }
        if (name === "preview_profile_merge") {
          return {
            data: {
              source: { name: "Local", regNo: null, subjectMarksCount: 1, extraMarksCount: 0, customSubjectsCount: 0, hasCustomSubjects: false },
              target: { name: "Cloud", regNo: null, subjectMarksCount: 2, extraMarksCount: 1, customSubjectsCount: 0, hasCustomSubjects: false },
              collisions: 1,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      });
      const from = vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
            update: () => {
              deviceUpdates += 1;
              return {
                eq: () => ({
                  is: () => ({
                    select: () => ({
                      maybeSingle: async () => ({
                        data: { device_id: TEST_DEVICE_ID, profile_id: TEST_PROFILE_ID },
                        error: null,
                      }),
                    }),
                  }),
                }),
              };
            },
          };
        }
        if (table === "auth_identities") {
          return {
            select: (col: string) => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () =>
                    col === "profile_id"
                      ? { data: opts.existingBySub ? { profile_id: opts.existingBySub } : null, error: null }
                      : { data: opts.existingByProfile ? { provider_sub: opts.existingByProfile } : null, error: null },
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
            delete: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        return { insert: async () => ({ error: null }) };
      });
      return { rpc, from, getDeviceUpdates: () => deviceUpdates };
    };

    // Legacy /start returns 503 when Firebase mode is active
    const legacyStart = await startRoute.GET(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/start")
    );
    expect(legacyStart.status).toBe(503);

    // Bad origin -> 403
    mockSupabaseRef.current = makeSupabase({});
    expect((await fbRoute.POST(makeFbReq(undefined, { Origin: "https://evil.example.com" }))).status).toBe(403);

    // Header-only auth rejected (401 cookie-only)
    const headerOnly = await fbRoute.POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/firebase", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          "x-device-id": TEST_DEVICE_ID,
          "x-device-secret": BASE_SECRET,
          "x-forwarded-for": nextIp(),
        },
        body: JSON.stringify({ idToken: "header-only-token-".padEnd(96, "y") }),
      })
    );
    expect(headerOnly.status).toBe(401);

    // Case 1: linked (rotates device secret once) + replay 409
    const sb1 = makeSupabase({ linkResult: { linked: true, reason: "linked" } });
    mockSupabaseRef.current = sb1;
    const tok1 = "case1-token-".padEnd(96, "1");
    const res1 = await fbRoute.POST(makeFbReq(tok1));
    expect(res1.status).toBe(200);
    const json1 = await res1.json();
    expect(json1.outcome).toBe("linked");
    expect(json1.deviceSecret).toBeTruthy();
    expect(sb1.getDeviceUpdates()).toBe(1);
    expect(res1.headers.get("set-cookie") ?? "").toContain(`${SESSION_COOKIE_NAME}=`);

    const replay = await fbRoute.POST(makeFbReq(tok1));
    expect(replay.status).toBe(409);

    // Case 3: empty-browser relink rotates inside SQL ONLY (no duplicate device update)
    const sb3 = makeSupabase({
      existingBySub: TEST_TARGET_PROFILE_ID,
      sourceHasData: false,
      targetHasData: true,
    });
    mockSupabaseRef.current = sb3;
    const res3 = await fbRoute.POST(makeFbReq("case3-token-".padEnd(96, "3")));
    expect(res3.status).toBe(200);
    const json3 = await res3.json();
    expect(json3.outcome).toBe("signed_in");
    expect(json3.profileId).toBe(TEST_TARGET_PROFILE_ID);
    expect(json3.deviceSecret).toBeTruthy();
    expect(sb3.getDeviceUpdates()).toBe(0);

    // Case 3 race -> conflict with HttpOnly pending cookie
    mockSupabaseRef.current = makeSupabase({
      existingBySub: TEST_TARGET_PROFILE_ID,
      sourceHasData: false,
      targetHasData: true,
      relinkResult: { relinked: false, reason: "source_has_data" },
    });
    const res3Race = await fbRoute.POST(makeFbReq("case3-race-token-".padEnd(96, "r")));
    expect(res3Race.status).toBe(200);
    expect((await res3Race.json()).outcome).toBe("conflict");
    const pendingCookie = res3Race.headers.get("set-cookie") ?? "";
    expect(pendingCookie).toContain(`${GOOGLE_PENDING_COOKIE_NAME}=`);
    expect(pendingCookie.toLowerCase()).toContain("httponly");

    // Case 5: already linked to different Google account -> 409
    mockSupabaseRef.current = makeSupabase({ existingByProfile: "other-google-sub-000" });
    const res5 = await fbRoute.POST(makeFbReq("case5-token-".padEnd(96, "5")));
    expect(res5.status).toBe(409);
    expect((await res5.json()).reason).toBe("already_linked_other");

    // Preview + unlink work cleanly in Firebase mode without legacy GOOGLE_CLIENT_* keys
    const pendingPair = pendingCookie.split(";")[0]!;
    const prevRes = await previewRoute.POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: `${sessCookie}; ${pendingPair}`,
          "x-forwarded-for": nextIp(),
        },
        body: "{}",
      })
    );
    expect(prevRes.status).toBe(200);
    expect((await prevRes.json()).preview.collisions).toBe(1);

    const unlinkRes = await unlinkRoute.POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/unlink", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
          "x-forwarded-for": nextIp(),
        },
        body: "{}",
      })
    );
    expect(unlinkRes.status).toBe(200);
  });

  it("enforces Firebase client, SW, proxy rewrite, and X-Frame-Options carve-out invariants", async () => {
    const pageSrc = fs.readFileSync(path.join(process.cwd(), "app/page.tsx"), "utf8");
    expect(pageSrc).toContain("mba-tracker:fb-redirect-pending");

    const fbClientSrc = fs.readFileSync(path.join(process.cwd(), "lib/firebaseClient.ts"), "utf8");
    expect(fbClientSrc).toContain('import("firebase/app")');
    expect(fbClientSrc).toContain('import("firebase/auth")');
    expect(fbClientSrc).toContain("signOut(auth)");
    expect(fbClientSrc).toContain("inMemoryPersistence");
    expect(fbClientSrc).toContain("browserSessionPersistence");

    const conflictSrc = fs.readFileSync(
      path.join(process.cwd(), "components/GoogleConflictModal.tsx"),
      "utf8"
    );
    expect(conflictSrc).toContain("onRetrySignIn");

    const swSrc = fs.readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8");
    expect(swSrc).toContain('url.pathname.startsWith("/__/auth/")');

    const nextConfigModule = require(path.join(process.cwd(), "next.config.js"));
    const headers = await nextConfigModule.headers();
    const authIframeRule = headers.find((r: { source: string }) => r.source === "/__/auth/:path*");
    expect(authIframeRule?.headers).toEqual([{ key: "X-Frame-Options", value: "SAMEORIGIN" }]);
    const denyRule = headers.find((r: { source: string }) => r.source === "/((?!__/auth/).*)");
    expect(denyRule?.headers).toEqual([{ key: "X-Frame-Options", value: "DENY" }]);

    process.env.FIREBASE_PROJECT_ID = TEST_FIREBASE_PROJECT_ID;
    const rewrites = await nextConfigModule.rewrites();
    expect(rewrites).toEqual([
      {
        source: "/__/auth/:path*",
        destination: `https://${TEST_FIREBASE_PROJECT_ID}.firebaseapp.com/__/auth/:path*`,
      },
    ]);
  });

  it("covers audit fixes: link race retry, resolve 409 mapping, x-expected-profile-id guard, atomic extra marks RPC, and secret write order", async () => {
    const { sha256Hex, signSessionToken } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");
    const {
      GOOGLE_PENDING_COOKIE_NAME,
      reconcileGoogleIdentityForDevice,
      signPendingLinkToken,
    } = await import("@/lib/server/googleAuth");
    const resolveRoute = await import("@/app/api/auth/google/resolve/route");
    const marksRoute = await import("@/app/api/marks/[subjectCode]/route");
    const extraRoute = await import("@/app/api/extra-marks/[type]/route");

    // 1. reconcileGoogleIdentityForDevice retries once on sub_taken and falls through to Case 3 cleanly
    let lookupCalls = 0;
    let linkCalls = 0;
    const raceSb = {
      rpc: vi.fn(async (name: string) => {
        if (name === "link_google_identity") {
          linkCalls += 1;
          return { data: [{ linked: false, reason: "sub_taken" }], error: null };
        }
        if (name === "profile_has_data") return { data: false, error: null };
        if (name === "relink_empty_profile_device") {
          return { data: [{ relinked: true, reason: "relinked" }], error: null };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "auth_identities") {
          return {
            select: (col: string) => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => {
                    if (col === "profile_id") {
                      lookupCalls += 1;
                      return lookupCalls >= 2
                        ? { data: { profile_id: TEST_TARGET_PROFILE_ID }, error: null }
                        : { data: null, error: null };
                    }
                    return { data: null, error: null };
                  },
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        return { insert: async () => ({ error: null }) };
      }),
    };
    const raceOut = await reconcileGoogleIdentityForDevice({
      supabase: raceSb as any,
      auth: { deviceId: TEST_DEVICE_ID, profileId: TEST_PROFILE_ID, via: "cookie" },
      claims: {
        sub: "google-sub-race-1",
        email: "race@example.com",
        name: "Race",
        authTime: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      ipHash: "iphash",
      requestId: "req-race",
      route: "/api/auth/google/firebase",
    });
    expect(linkCalls).toBe(1);
    expect(raceOut.kind).toBe("signed_in");
    if (raceOut.kind === "signed_in") {
      expect(raceOut.profileId).toBe(TEST_TARGET_PROFILE_ID);
      expect(raceOut.rotatedInDb).toBe(true);
    }

    // 2. resolve maps device_mismatch -> 409 (not 500)
    const secretHash = sha256Hex(BASE_SECRET);
    const sessCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      signSessionToken(TEST_DEVICE_ID, TEST_SECRET, secretHash)
    )}`;
    const pendingTok = signPendingLinkToken({
      jti: "jti-audit-resolve-409",
      sid: TEST_PROFILE_ID,
      tid: TEST_TARGET_PROFILE_ID,
      did: TEST_DEVICE_ID,
      sub: "google-sub-audit",
      email: "a@example.com",
      name: "A",
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    mockSupabaseRef.current = {
      rpc: vi.fn(async (name: string) => {
        if (name === "consume_rate_limit") {
          return { data: [{ allowed: true, remaining: 10, retry_after_seconds: 0 }], error: null };
        }
        if (name === "consume_oauth_nonce") return { data: true, error: null };
        if (name === "merge_profiles") {
          return { data: [{ merged: false, reason: "device_mismatch" }], error: null };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return { insert: async () => ({ error: null }) };
      }),
    };
    const resolveRes = await resolveRoute.POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/resolve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: `${sessCookie}; ${GOOGLE_PENDING_COOKIE_NAME}=${encodeURIComponent(pendingTok)}`,
          "x-forwarded-for": nextIp(),
        },
        body: JSON.stringify({ choice: "merge" }),
      })
    );
    expect(resolveRes.status).toBe(409);
    expect((await resolveRes.json()).clearPending).toBe(true);

    // 3. x-expected-profile-id mismatch -> 409 { conflict: true, profileChanged: true } on marks & extra-marks
    const marksMismatchRes = await marksRoute.PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/marks/MBA131", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
          "x-expected-profile-id": TEST_TARGET_PROFILE_ID,
        },
        body: JSON.stringify({ cia1: 12 }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );
    expect(marksMismatchRes.status).toBe(409);
    expect(await marksMismatchRes.json()).toMatchObject({ conflict: true, profileChanged: true });

    const extraMismatchRes = await extraRoute.PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/extra-marks/mentoring", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
          "x-expected-profile-id": TEST_TARGET_PROFILE_ID,
        },
        body: JSON.stringify({ marks: 40 }),
      }),
      { params: Promise.resolve({ type: "mentoring" }) }
    );
    expect(extraMismatchRes.status).toBe(409);
    expect(await extraMismatchRes.json()).toMatchObject({ conflict: true, profileChanged: true });

    // 4. extra-marks PUT uses atomic save_device_extra_mark RPC and returns 409 on conflict
    const conflictTs = "2026-12-22T08:00:00.000Z";
    mockSupabaseRef.current = {
      rpc: vi.fn(async (name: string) => {
        if (name === "save_device_extra_mark") {
          return {
            data: [{ conflict: true, marks: 75, updated_at: conflictTs }],
            error: null,
          };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`unexpected direct table access: ${table}`);
      }),
    };
    const extraConflictRes = await extraRoute.PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/extra-marks/mentoring", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessCookie,
          "x-expected-profile-id": TEST_PROFILE_ID,
        },
        body: JSON.stringify({ marks: 10, baseUpdatedAt: "2026-12-22T07:00:00.000Z" }),
      }),
      { params: Promise.resolve({ type: "mentoring" }) }
    );
    expect(extraConflictRes.status).toBe(409);
    expect(await extraConflictRes.json()).toMatchObject({
      conflict: true,
      marks: 75,
      updatedAt: conflictTs,
    });

    // 5. Client ordering & broadcast invariants
    const deviceSrc = fs.readFileSync(path.join(process.cwd(), "lib/device.ts"), "utf8");
    const secretIdx = deviceSrc.indexOf("localStorage.setItem(DEVICE_SECRET_KEY");
    const idIdx = deviceSrc.indexOf("localStorage.setItem(DEVICE_ID_KEY");
    expect(secretIdx).toBeGreaterThan(0);
    expect(secretIdx).toBeLessThan(idIdx);
    expect(deviceSrc).toContain("alwaysBroadcast: true");
    expect(deviceSrc).toContain("x-expected-profile-id");
    expect(deviceSrc).toContain('case "unauthorized_domain"');

    const fbClientSrc = fs.readFileSync(path.join(process.cwd(), "lib/firebaseClient.ts"), "utf8");
    expect(fbClientSrc).toContain('return "unauthorized_domain"');
  });

  it("enforces returning-user & cross-device sign-in UX invariants (no false onboarding, /recover Google entry, TTL prefetch, regNo conflict, sign-out banner)", () => {
    const dashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "components/DashboardClient.tsx"),
      "utf8"
    );
    expect(dashboardSrc).toContain("Boolean(dashboard.profile.googleLinked)");
    expect(dashboardSrc).toContain("Boolean(dashboard.profile.hasRecoveryPin)");
    expect(dashboardSrc).toContain("Boolean(dashboard.profile.hasRecoveryKey)");
    expect(dashboardSrc).toContain("const hasAnyExtra = Object.values(extraMap).some");
    expect(dashboardSrc).toContain("Welcome back — signed in as");
    expect(dashboardSrc).toContain("mba-tracker:just-signed-out");
    expect(dashboardSrc).toContain("googleEmail.split(\"@\")[0]");
    expect(dashboardSrc).toContain("await syncFromServer();");
    expect(dashboardSrc).toContain("pendingStartGoogleRef");
    expect(dashboardSrc).toContain("Reset &amp; Sign in with Google");

    const profileSrc = fs.readFileSync(
      path.join(process.cwd(), "components/ProfileModal.tsx"),
      "utf8"
    );
    const alreadyIdx = profileSrc.indexOf("Already have an account?");
    const stepperIdx = profileSrc.indexOf("<Stepper");
    expect(alreadyIdx).toBeGreaterThan(0);
    expect(alreadyIdx).toBeLessThan(stepperIdx);
    expect(profileSrc).toContain("(!isOnboarding || googleLinked)");
    expect(profileSrc).toContain("mba-tracker:just-signed-out");
    expect(profileSrc).not.toContain('googleAuthProvider === "firebase"');

    const conflictSrc = fs.readFileSync(
      path.join(process.cwd(), "components/GoogleConflictModal.tsx"),
      "utf8"
    );
    expect(conflictSrc).toContain("{src.regNo}");
    expect(conflictSrc).toContain("{tgt.regNo}");

    const pageSrc = fs.readFileSync(path.join(process.cwd(), "app/page.tsx"), "utf8");
    expect(pageSrc).toContain("Date.now() - fbPending <= 600000");
    expect(pageSrc).toContain("initialGoogleAuthEnabled={isGoogleAuthEnabled()}");

    const recoverPageSrc = fs.readFileSync(
      path.join(process.cwd(), "app/recover/page.tsx"),
      "utf8"
    );
    expect(recoverPageSrc).toContain("isGoogleAuthEnabled()");
    const recoverClientSrc = fs.readFileSync(
      path.join(process.cwd(), "app/recover/RecoverClient.tsx"),
      "utf8"
    );
    expect(recoverClientSrc).toContain('window.location.assign("/?startGoogle=1")');

    const fbClientSrc = fs.readFileSync(path.join(process.cwd(), "lib/firebaseClient.ts"), "utf8");
    expect(fbClientSrc).toContain('authDomain !== host');
  });

  it("enforces final E2E polish fixes: x-expected-profile-id on profile/subjects, startGoogle state fix, popup-safe prompt, stale secret cleanup, SubjectEditorClient BroadcastChannel, and throttled tab-focus pull", async () => {
    const { sha256Hex, signSessionToken } = await import("@/lib/server/crypto");
    const { SESSION_COOKIE_NAME } = await import("@/lib/server/auth");
    const profileRoute = await import("@/app/api/profile/route");
    const subjectsRoute = await import("@/app/api/subjects/route");
    const subjectItemRoute = await import("@/app/api/subjects/[subjectCode]/route");

    const secretHash = sha256Hex(BASE_SECRET);
    const sessCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      signSessionToken(TEST_DEVICE_ID, TEST_SECRET, secretHash)
    )}`;
    mockSupabaseRef.current = {
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: TEST_DEVICE_ID,
                    profile_id: TEST_PROFILE_ID,
                    secret_hash: secretHash,
                    revoked_at: null,
                    claimed_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`unexpected db access on profile mismatch: ${table}`);
      }),
    };

    const mismatchHeaders = {
      "Content-Type": "application/json",
      Origin: "https://scoretracker-lyart.vercel.app",
      Cookie: sessCookie,
      "x-expected-profile-id": TEST_TARGET_PROFILE_ID,
    };

    const profRes = await profileRoute.PATCH(
      new Request("https://scoretracker-lyart.vercel.app/api/profile", {
        method: "PATCH",
        headers: mismatchHeaders,
        body: JSON.stringify({ name: "Test" }),
      })
    );
    expect(profRes.status).toBe(409);
    expect(await profRes.json()).toMatchObject({ conflict: true, profileChanged: true });

    const subjPostRes = await subjectsRoute.POST(
      new Request("https://scoretracker-lyart.vercel.app/api/subjects", {
        method: "POST",
        headers: mismatchHeaders,
        body: JSON.stringify({}),
      })
    );
    expect(subjPostRes.status).toBe(409);
    expect(await subjPostRes.json()).toMatchObject({ conflict: true, profileChanged: true });

    const subjPutRes = await subjectsRoute.PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/subjects", {
        method: "PUT",
        headers: mismatchHeaders,
        body: JSON.stringify({ action: "reset" }),
      })
    );
    expect(subjPutRes.status).toBe(409);
    expect(await subjPutRes.json()).toMatchObject({ conflict: true, profileChanged: true });

    const subjPatchRes = await subjectItemRoute.PATCH(
      new Request("https://scoretracker-lyart.vercel.app/api/subjects/MBA131", {
        method: "PATCH",
        headers: mismatchHeaders,
        body: JSON.stringify({ short_name: "AC" }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );
    expect(subjPatchRes.status).toBe(409);
    expect(await subjPatchRes.json()).toMatchObject({ conflict: true, profileChanged: true });

    const subjDelRes = await subjectItemRoute.DELETE(
      new Request("https://scoretracker-lyart.vercel.app/api/subjects/MBA131", {
        method: "DELETE",
        headers: mismatchHeaders,
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );
    expect(subjDelRes.status).toBe(409);
    expect(await subjDelRes.json()).toMatchObject({ conflict: true, profileChanged: true });

    const deviceSrc = fs.readFileSync(path.join(process.cwd(), "lib/device.ts"), "utf8");
    expect(deviceSrc).toContain("data.deviceId !== legacyDeviceId && !data.deviceSecret");
    expect(deviceSrc).toContain("getExpectedProfileHeaders()");
    expect(deviceSrc).toContain('bc.postMessage({ type: "drafts-updated" })');

    const dashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "components/DashboardClient.tsx"),
      "utf8"
    );
    expect(dashboardSrc).toContain("const [serverSyncedOnce, setServerSyncedOnce] = useState(false);");
    expect(dashboardSrc).toContain('searchParams.get("startGoogle") === "1"');
    expect(dashboardSrc).toContain('action: "google_signin"');
    expect(dashboardSrc).toContain("authErrorResetConfirm");
    expect(dashboardSrc).toContain("lastServerSyncAtRef.current >= 30_000");

    const editorSrc = fs.readFileSync(
      path.join(process.cwd(), "components/SubjectEditorClient.tsx"),
      "utf8"
    );
    expect(editorSrc).toContain('new BroadcastChannel("mba-tracker-sync")');
    expect(editorSrc).toContain("profileChanged");
    expect(editorSrc).not.toContain("setSubjects(latest.data.subjects)");
  });
});
