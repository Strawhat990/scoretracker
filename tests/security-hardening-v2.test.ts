import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeCsvCell } from "@/lib/csv";
import {
  OAUTH_DONE_COOKIE_NAME,
  OAUTH_DONE_TTL_SECONDS,
  OAUTH_STATE_COOKIE_NAME,
  GOOGLE_PENDING_COOKIE_NAME,
  signOAuthDoneToken,
  verifyOAuthDoneToken,
} from "@/lib/server/googleAuth";
import { sanitizeLogContext } from "@/lib/server/logger";
import { sha256Hex, signSessionToken } from "@/lib/server/crypto";
import { clearMemoryRateLimits } from "@/lib/server/rateLimit";

const ORIGINAL_ENV = { ...process.env };
const TEST_SECRET = "test-session-secret-0123456789abcdef0123456789abcdef";
const DEVICE_A = "11111111-1111-4111-8111-111111111111";
const DEVICE_B = "22222222-2222-4222-8222-222222222222";
const PROFILE_A = "33333333-3333-4333-8333-333333333333";
const SECRET_A = "device-secret-alpha-0123456789abcdef";
const SECRET_A_HASH = sha256Hex(SECRET_A);

const { mockSupabaseRef } = vi.hoisted(() => ({
  mockSupabaseRef: { current: null as any },
}));

vi.mock("@/lib/server/supabaseAdmin", () => ({
  getSupabaseAdmin: () => mockSupabaseRef.current,
}));

function setBaseEnv(extra: Record<string, string | undefined> = {}) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
  process.env.GOOGLE_AUTH_ENABLED = "1";
  process.env.GOOGLE_AUTH_PROVIDER = "oauth";
  process.env.GOOGLE_CLIENT_ID = "12345-test.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "GOCSPX-test-secret";
  process.env.GOOGLE_REDIRECT_URI = "https://scoretracker-lyart.vercel.app/api/auth/google/callback";
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

describe("Security Hardening v2 — Defensive Attack-Simulation Suite", () => {
  beforeEach(() => {
    vi.resetModules();
    clearMemoryRateLimits();
    setBaseEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env = { ...ORIGINAL_ENV };
    mockSupabaseRef.current = null;
  });

  it("V-01: blocks spoofed /api/auth/google/complete calls without single-use mba_oauth_done cookie and rejects replay", async () => {
    const usedNonces = new Set<string>();
    const updateSpy = vi.fn();
    mockSupabaseRef.current = {
      from: (table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: DEVICE_A,
                    profile_id: PROFILE_A,
                    secret_hash: SECRET_A_HASH,
                    revoked_at: null,
                    claimed_at: null,
                    last_seen_at: new Date().toISOString(),
                  },
                }),
              }),
            }),
            update: (patch: unknown) => {
              updateSpy(patch);
              return {
                eq: () => ({
                  is: () => ({
                    select: () => ({
                      maybeSingle: async () => ({
                        data: { device_id: DEVICE_A, profile_id: PROFILE_A },
                        error: null,
                      }),
                    }),
                  }),
                }),
              };
            },
          };
        }
        return {};
      },
      rpc: async (name: string, args: Record<string, any>) => {
        if (name === "consume_rate_limit") {
          return { data: [{ allowed: true, remaining: 19, retry_after_seconds: 0 }], error: null };
        }
        if (name === "consume_oauth_nonce") {
          if (usedNonces.has(args.p_jti)) return { data: false, error: null };
          usedNonces.add(args.p_jti);
          return { data: true, error: null };
        }
        if (name === "get_dashboard_payload") {
          return {
            data: {
              profile: { name: "Test", reg_no: null, hasRecoveryPin: false, hasRecoveryKey: false, googleLinked: true, googleEmail: "a@example.com" },
              customized: false,
              profileSubjects: [],
              defaultSubjects: [],
              marks: [],
              extraMarks: [],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };

    const { POST } = await import("@/app/api/auth/google/complete/route");
    const sessionCookie = `mba_device_session=${signSessionToken(DEVICE_A, TEST_SECRET, SECRET_A_HASH)}`;

    // 1. Missing mba_oauth_done cookie -> 400, secret NOT rotated
    const spoofedRes = await POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessionCookie,
        },
        body: "{}",
      })
    );
    expect(spoofedRes.status).toBe(400);
    expect(updateSpy).not.toHaveBeenCalled();

    // 2. Valid mba_oauth_done cookie succeeds once, replay fails 409
    const doneToken = signOAuthDoneToken(
      {
        jti: "nonce-oauth-done-0123456789abcdef",
        did: DEVICE_A,
        pid: PROFILE_A,
        outcome: "linked",
        exp: Math.floor(Date.now() / 1000) + OAUTH_DONE_TTL_SECONDS,
      },
      TEST_SECRET
    );
    expect(verifyOAuthDoneToken(doneToken, [TEST_SECRET])?.outcome).toBe("linked");

    const okRes = await POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: `${sessionCookie}; ${OAUTH_DONE_COOKIE_NAME}=${doneToken}`,
        },
        body: "{}",
      })
    );
    expect(okRes.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledTimes(1);

    const replayRes = await POST(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: `${sessionCookie}; ${OAUTH_DONE_COOKIE_NAME}=${doneToken}`,
        },
        body: "{}",
      })
    );
    expect(replayRes.status).toBe(409);
  });

  it("V-04: blocks Login CSRF on GET /api/auth/google/start via same-site and foreign Referer", async () => {
    const { GET } = await import("@/app/api/auth/google/start/route");

    const sameSiteRes = await GET(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/start", {
        headers: { "Sec-Fetch-Site": "same-site" },
      })
    );
    expect(sameSiteRes.status).toBe(302);
    expect(sameSiteRes.headers.get("location")).toContain("reason=invalid_state");

    const foreignRefRes = await GET(
      new Request("https://scoretracker-lyart.vercel.app/api/auth/google/start", {
        headers: { Referer: "https://phishing.example.com/bait" },
      })
    );
    expect(foreignRefRes.status).toBe(302);
    expect(foreignRefRes.headers.get("location")).toContain("reason=invalid_state");
  });

  it("V-05: session reset clears OAuth cookies and revoke-others requires cookie-only auth & scopes strictly to profile", async () => {
    mockSupabaseRef.current = {
      from: (table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: DEVICE_A,
                    profile_id: PROFILE_A,
                    secret_hash: SECRET_A_HASH,
                    revoked_at: null,
                    claimed_at: null,
                    last_seen_at: new Date().toISOString(),
                  },
                }),
              }),
            }),
            update: () => ({
              eq: (_c1: string, _v1: string) => ({
                neq: (c2: string, v2: string) => {
                  expect(c2).toBe("device_id");
                  expect(v2).toBe(DEVICE_A);
                  return {
                    is: () => ({
                      select: async () => ({ data: [{ device_id: DEVICE_B }], error: null }),
                    }),
                  };
                },
              }),
            }),
          };
        }
        return { insert: async () => ({ error: null }) };
      },
      rpc: async () => ({ data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null }),
    };

    const { POST: resetPost } = await import("@/app/api/session/reset/route");
    const resetRes = await resetPost(
      new Request("https://scoretracker-lyart.vercel.app/api/session/reset", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: `${OAUTH_STATE_COOKIE_NAME}=abc; ${GOOGLE_PENDING_COOKIE_NAME}=def; ${OAUTH_DONE_COOKIE_NAME}=ghi`,
        },
        body: "{}",
      })
    );
    expect(resetRes.status).toBe(200);
    const setCookies = resetRes.headers.getSetCookie().join("; ");
    expect(setCookies).toContain("mba_device_session=");
    expect(setCookies).toContain(`${OAUTH_STATE_COOKIE_NAME}=`);
    expect(setCookies).toContain(`${GOOGLE_PENDING_COOKIE_NAME}=`);
    expect(setCookies).toContain(`${OAUTH_DONE_COOKIE_NAME}=`);

    const { POST: revokeOthersPost } = await import("@/app/api/devices/revoke-others/route");
    // Backup header alone must be rejected (cookie-only!)
    const headerOnlyRes = await revokeOthersPost(
      new Request("https://scoretracker-lyart.vercel.app/api/devices/revoke-others", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          "x-device-id": DEVICE_A,
          "x-device-secret": SECRET_A,
        },
        body: "{}",
      })
    );
    expect(headerOnlyRes.status).toBe(401);

    // Cookie-authenticated call revokes only other devices on PROFILE_A
    const sessionCookie = `mba_device_session=${signSessionToken(DEVICE_A, TEST_SECRET, SECRET_A_HASH)}`;
    const cookieRes = await revokeOthersPost(
      new Request("https://scoretracker-lyart.vercel.app/api/devices/revoke-others", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          Cookie: sessionCookie,
        },
        body: "{}",
      })
    );
    expect(cookieRes.status).toBe(200);
    expect(await cookieRes.json()).toEqual({ ok: true, revokedCount: 1 });
  });

  it("V-02: global admin login failure budget does not block valid admin login on clean IP", async () => {
    const crypto = await import("crypto");
    const salt = "0123456789abcdef0123456789abcdef";
    const derived = crypto.scryptSync("CorrectHorseBatteryStaple!", salt, 32, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 }).toString("hex");
    setBaseEnv({
      VERCEL: "1",
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD_HASH: `scrypt:16384$8$1:${salt}:${derived}`,
    });

    const counters = new Map<string, number>();
    mockSupabaseRef.current = {
      from: (table: string) => {
        if (table === "rate_limits") {
          return {
            select: () => ({
              eq: (_col: string, key: string) => ({
                maybeSingle: async () => {
                  const count = counters.get(key) ?? 0;
                  return count > 0
                    ? { data: { count, window_start: new Date().toISOString() }, error: null }
                    : { data: null, error: null };
                },
              }),
            }),
          };
        }
        return { insert: async () => ({ error: null }) };
      },
      rpc: async (name: string, args: { p_key: string; p_max: number }) => {
        if (name !== "consume_rate_limit") return { data: null, error: null };
        const next = (counters.get(args.p_key) ?? 0) + 1;
        counters.set(args.p_key, next);
        return {
          data: [{ allowed: next <= args.p_max, remaining: Math.max(0, args.p_max - next), retry_after_seconds: next > args.p_max ? 900 : 0 }],
          error: null,
        };
      },
    };

    const { POST } = await import("@/app/api/admin/login/route");

    // 30 failed attempts spread across attacker IPs (previously exceeded old 25 global cap!)
    for (let i = 0; i < 30; i++) {
      const res = await POST(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://scoretracker-lyart.vercel.app",
            "x-vercel-forwarded-for": `198.51.100.${i + 1}`,
          },
          body: JSON.stringify({ username: "admin", password: "wrong-password" }),
        })
      );
      expect(res.status).toBe(401);
    }

    // Legitimate admin from clean IP still logs in cleanly (200)
    const legitRes = await POST(
      new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          "x-vercel-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ username: "admin", password: "CorrectHorseBatteryStaple!" }),
      })
    );
    expect(legitRes.status).toBe(200);
    // Successful login did NOT consume admin_login_fail_global
    expect(counters.get("admin_login_fail_global")).toBe(30);
  });

  it("V-06/V-09/V-10/V-12: prefetch strips secret header, HTTPS origin enforced in prod, camelCase secrets redacted, pipe CSV escaped", async () => {
    // V-06: app/page.tsx prefetch must never send x-device-secret
    const pageSrc = fs.readFileSync(path.join(process.cwd(), "app/page.tsx"), "utf8");
    expect(pageSrc).not.toContain("x-device-secret");

    // V-09: ALLOWED_ORIGINS ignores non-HTTPS origins in production
    vi.stubEnv("NODE_ENV", "production");
    process.env.ALLOWED_ORIGINS = "http://insecure.example.com";
    const { verifySameOrigin } = await import("@/lib/server/origin");
    expect(
      verifySameOrigin(
        new Request("https://scoretracker-lyart.vercel.app/api/profile", {
          method: "PATCH",
          headers: { Origin: "http://insecure.example.com" },
        })
      )
    ).toBe(false);

    // V-10: logger redacts camelCase auth/PII keys while keeping benign status flags
    const sanitized = sanitizeLogContext({
      googleEmail: "student@example.com",
      idToken: "eyJfake.token.sig",
      accessToken: "ya29.fake",
      deviceSecret: "secret-val",
      recoveryKey: "MBA-AAAA-BBBB-CCCC-DDDD",
      providerSub: "1234567890",
      codeVerifier: "pkce-verifier",
      hasRecoveryPin: true,
      emailSent: false,
      note: "ok\nInjected",
    });
    expect(sanitized.googleEmail).toBe("[REDACTED]");
    expect(sanitized.idToken).toBe("[REDACTED]");
    expect(sanitized.accessToken).toBe("[REDACTED]");
    expect(sanitized.deviceSecret).toBe("[REDACTED]");
    expect(sanitized.recoveryKey).toBe("[REDACTED]");
    expect(sanitized.providerSub).toBe("[REDACTED]");
    expect(sanitized.codeVerifier).toBe("[REDACTED]");
    expect(sanitized.hasRecoveryPin).toBe(true);
    expect(sanitized.emailSent).toBe(false);
    expect(sanitized.note).toBe("ok Injected");

    // V-12: CSV DDE pipe and formula prefixes escaped
    expect(sanitizeCsvCell("|calc")).toBe('"\'|calc"');
    expect(sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe('"\'=CMD|\' /C calc\'!A0"');
    expect(sanitizeCsvCell("\t+SUM(A1)")).toBe('"\'\t+SUM(A1)"');
  });
});
