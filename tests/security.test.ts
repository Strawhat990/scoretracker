import crypto from "crypto";
import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateRecoveryKey,
  hashSecretScrypt,
  hmacHex,
  normalizeRecoveryKey,
  parseCookieHeader,
  sha256Hex,
  signSessionToken,
  verifySecretScrypt,
  verifySessionToken,
} from "@/lib/server/crypto";
import {
  extraMarkPatchSchema,
  marksPatchSchema,
  profileUpdateSchema,
  recoverSchema,
  syncRedeemSchema,
} from "@/lib/server/validation";

const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";

describe("cryptographic primitives", () => {
  it("signs and verifies session tokens and rejects tampering", () => {
    const deviceId = "550e8400-e29b-41d4-a716-446655440000";
    const token = signSessionToken(deviceId, TEST_SECRET);
    const verified = verifySessionToken(token, TEST_SECRET);

    expect(verified?.deviceId).toBe(deviceId);

    const [payload, sig] = token.split(".");
    const tampered = `${payload}.${sig.slice(0, -1)}${sig.endsWith("a") ? "b" : "a"}`;
    expect(verifySessionToken(tampered, TEST_SECRET)).toBeNull();
    expect(verifySessionToken(token, "wrong-secret-0000000000000000000000000000")).toBeNull();
  });

  it("hashes and verifies recovery PINs with low-memory scrypt and supports legacy hashes", () => {
    const hash = hashSecretScrypt("4829");
    expect(hash.startsWith("scrypt:2048$8$1:")).toBe(true);
    expect(verifySecretScrypt("4829", hash)).toBe(true);
    expect(verifySecretScrypt("4828", hash)).toBe(false);

    // Legacy 3-part default scrypt (N=16384, r=8, p=1) remains valid
    const legacySalt = "0123456789abcdef0123456789abcdef";
    const legacyDerived = crypto.scryptSync("4829", legacySalt, 32).toString("hex");
    const legacyHash = `scrypt:${legacySalt}:${legacyDerived}`;
    expect(verifySecretScrypt("4829", legacyHash)).toBe(true);
    expect(verifySecretScrypt("0000", legacyHash)).toBe(false);

    // Rejects oversized or malformed scrypt parameters without OOM
    expect(verifySecretScrypt("4829", `scrypt:1048576$8$1:${legacySalt}:${legacyDerived}`)).toBe(false);
    expect(verifySecretScrypt("4829", `scrypt:1234$8$1:${legacySalt}:${legacyDerived}`)).toBe(false);
  });

  it("parses cookie headers accurately without array split", () => {
    const header = "foo=bar; mba_device_session=abc%3D123%3D; theme=dark";
    expect(parseCookieHeader(header, "mba_device_session")).toBe("abc=123=");
    expect(parseCookieHeader(header, "foo")).toBe("bar");
    expect(parseCookieHeader(header, "theme")).toBe("dark");
    expect(parseCookieHeader(header, "missing")).toBeUndefined();
    expect(parseCookieHeader(null, "foo")).toBeUndefined();
  });

  it("generates and normalizes valid recovery keys", () => {
    const key = generateRecoveryKey();
    expect(key).toMatch(/^MBA-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(normalizeRecoveryKey(`  ${key.toLowerCase()}  `)).toBe(key);
  });
});

describe("zod input validation", () => {
  it("accepts valid partial marks patches and rejects out-of-range or unknown keys", () => {
    expect(marksPatchSchema.safeParse({ cia1: 14.5, cia2: null }).success).toBe(true);
    expect(marksPatchSchema.safeParse({ cia1: 15.1 }).success).toBe(false);
    expect(marksPatchSchema.safeParse({ end_sem: -1 }).success).toBe(false);
    expect(marksPatchSchema.safeParse({ end_sem: 31 }).success).toBe(false);
    // Strict mode blocks forged profile_id injection
    expect(
      marksPatchSchema.safeParse({
        cia1: 10,
        profile_id: "550e8400-e29b-41d4-a716-446655440000",
      }).success
    ).toBe(false);
  });

  it("validates extra marks, profile PINs, sync codes, and recovery payloads", () => {
    expect(extraMarkPatchSchema.safeParse({ marks: 45 }).success).toBe(true);
    expect(extraMarkPatchSchema.safeParse({ marks: 101 }).success).toBe(false);

    expect(profileUpdateSchema.safeParse({ name: "Philip", recoveryPin: "1234" }).success).toBe(true);
    expect(profileUpdateSchema.safeParse({ recoveryPin: "12" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ recoveryPin: "abcd" }).success).toBe(false);

    expect(syncRedeemSchema.safeParse({ code: "042198" }).success).toBe(true);
    expect(syncRedeemSchema.safeParse({ code: "12345" }).success).toBe(false);

    expect(recoverSchema.safeParse({ mode: "key", recoveryKey: "MBA-AAAA-BBBB-CCCC-DDDD" }).success).toBe(true);
    expect(recoverSchema.safeParse({ mode: "pin", regNo: "2410506", pin: "9988" }).success).toBe(true);
  });
});

describe("route handler security invariants", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
  });

  it("upgrades an unclaimed legacy device once and blocks replay claim attempts", async () => {
    const legacyDeviceId = "11111111-1111-4111-8111-111111111111";
    const legacyProfileId = "22222222-2222-4222-8222-222222222222";
    const dbRow: {
      device_id: string;
      profile_id: string;
      secret_hash: string | null;
      revoked_at: string | null;
    } = {
      device_id: legacyDeviceId,
      profile_id: legacyProfileId,
      secret_hash: null,
      revoked_at: null,
    };

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 24, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: (_col: string, val: string) => ({
                maybeSingle: async () => ({
                  data: val === dbRow.device_id ? { ...dbRow } : null,
                  error: null,
                }),
              }),
            }),
            update: (patch: Record<string, any>) => ({
              eq: () => ({
                is: (_col: string, _nullVal: null) => ({
                  select: () => ({
                    maybeSingle: async () => {
                      if (dbRow.secret_hash !== null) {
                        return { data: null, error: null };
                      }
                      dbRow.secret_hash = patch.secret_hash;
                      return {
                        data: { device_id: dbRow.device_id, profile_id: dbRow.profile_id },
                        error: null,
                      };
                    },
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "security_events") {
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { POST } = await import("@/app/api/session/init/route");

    // 1. Legitimate legacy phone silently claims its own device
    const firstReq = new Request("http://localhost/api/session/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ legacyDeviceId }),
    });
    const firstRes = await POST(firstReq);
    const firstBody = await firstRes.json();

    expect(firstRes.status).toBe(200);
    expect(firstBody.status).toBe("upgraded");
    expect(firstBody.profileId).toBe(legacyProfileId);
    expect(typeof firstBody.deviceSecret).toBe("string");
    expect(dbRow.secret_hash).toBe(sha256Hex(firstBody.deviceSecret));
    expect(firstRes.headers.get("set-cookie")).toContain("mba_device_session=");

    // 2. Outsider replaying the same legacyDeviceId without secret must be rejected
    const replayReq = new Request("http://localhost/api/session/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ legacyDeviceId }),
    });
    const replayRes = await POST(replayReq);
    expect(replayRes.status).toBe(401);
  });

  it("enforces server-resolved profile ownership on marks upsert (prevents IDOR)", async () => {
    const deviceA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const profileA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const upsertedRows: any[] = [];

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 119, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceA, profile_id: profileA, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "subjects") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { code: "MBA231" }, error: null }),
              }),
            }),
          };
        }
        if (table === "marks") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
            upsert: async (row: any) => {
              upsertedRows.push(row);
              return { error: null };
            },
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { PUT } = await import("@/app/api/marks/[subjectCode]/route");
    const token = signSessionToken(deviceA, TEST_SECRET);

    // Valid write uses server-derived profileA
    const okReq = new Request("http://localhost/api/marks/MBA231", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        cookie: `mba_device_session=${encodeURIComponent(token)}`,
      },
      body: JSON.stringify({ cia1: 13 }),
    });
    const okRes = await PUT(okReq, { params: Promise.resolve({ subjectCode: "MBA231" }) });
    expect(okRes.status).toBe(200);
    expect(upsertedRows).toHaveLength(1);
    expect(upsertedRows[0].profile_id).toBe(profileA);

    // Unauthenticated write is rejected
    const unauthReq = new Request("http://localhost/api/marks/MBA231", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cia1: 13 }),
    });
    const unauthRes = await PUT(unauthReq, { params: Promise.resolve({ subjectCode: "MBA231" }) });
    expect(unauthRes.status).toBe(401);
  });

  it("rate-limits brute-force attempts on sync code redemption", async () => {
    const deviceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const profileId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: false, remaining: 0, retry_after_seconds: 840 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { POST } = await import("@/app/api/sync/redeem/route");
    const token = signSessionToken(deviceId, TEST_SECRET);

    const req = new Request("http://localhost/api/sync/redeem", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: `mba_device_session=${encodeURIComponent(token)}`,
      },
      body: JSON.stringify({ code: "123456" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("840");
  });

  it("rejects wildcard registration numbers on PIN recovery", async () => {
    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "profiles") {
          return {
            select: () => ({
              not: () => ({
                ilike: (_col: string, escaped: string) => ({
                  limit: async () => {
                    // Verify % is escaped and never matched raw
                    expect(escaped).toBe("\\%\\%");
                    return { data: [], error: null };
                  },
                }),
              }),
            }),
          };
        }
        if (table === "security_events") {
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { POST } = await import("@/app/api/recover/route");
    const req = new Request("http://localhost/api/recover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "pin", regNo: "% ", pin: "1234" }),
    });
    // regNo trims to "%" which fails min(2) validation (400) or exact match
    const res = await POST(req);
    expect(res.status).toBe(400);

    const reqWildcard = new Request("http://localhost/api/recover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "pin", regNo: "%%", pin: "1234" }),
    });
    const resWildcard = await POST(reqWildcard);
    expect(resWildcard.status).toBe(401);
  });

  it("fails closed on marks read error instead of overwriting existing columns with null", async () => {
    const deviceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const profileId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const upsertSpy = vi.fn();

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 119, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "subjects") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { code: "MBA231" }, error: null }),
              }),
            }),
          };
        }
        if (table === "marks") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: null,
                    error: { message: "transient db timeout" },
                  }),
                }),
              }),
            }),
            upsert: upsertSpy,
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { PUT } = await import("@/app/api/marks/[subjectCode]/route");
    const token = signSessionToken(deviceId, TEST_SECRET);
    const req = new Request("http://localhost/api/marks/MBA231", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        cookie: `mba_device_session=${encodeURIComponent(token)}`,
      },
      body: JSON.stringify({ cia1: 14 }),
    });

    const res = await PUT(req, { params: Promise.resolve({ subjectCode: "MBA231" }) });
    expect(res.status).toBe(500);
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it("sets Cache-Control no-store on GET /api/dashboard and passes cache: no-store to Supabase fetch", async () => {
    const deviceId = "12121212-1212-4121-8121-121212121212";
    const profileId = "34343434-3434-4343-8343-343434343434";

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        }
        if (table === "subjects") {
          return {
            select: () => ({
              order: async () => ({ data: [], error: null }),
            }),
          };
        }
        if (table === "marks" || table === "extra_marks") {
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { name: null, reg_no: null, recovery_pin_hash: null, recovery_key_hash: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { GET, fetchCache, revalidate } = await import("@/app/api/dashboard/route");
    expect(fetchCache).toBe("force-no-store");
    expect(revalidate).toBe(0);

    const token = signSessionToken(deviceId, TEST_SECRET);
    const req = new Request("http://localhost/api/dashboard", {
      method: "GET",
      headers: { cookie: `mba_device_session=${encodeURIComponent(token)}` },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");

    // Verify unmocked supabaseAdmin passes cache: "no-store"
    vi.doUnmock("@/lib/server/supabaseAdmin");
    vi.resetModules();
    const capturedInits: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: any, init?: RequestInit) => {
        if (init) capturedInits.push(init);
        return new Response("[]", { status: 200 });
      })
    );
    try {
      const { getSupabaseAdmin } = await import("@/lib/server/supabaseAdmin");
      const admin = getSupabaseAdmin();
      await admin.from("subjects").select("code");
      expect(capturedInits.some((i) => i.cache === "no-store")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("client session and draft hygiene", () => {
  function createMockStorage(initial: Record<string, string> = {}) {
    const store = new Map<string, string>(Object.entries(initial));
    return {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };
  }

  it("clears pending mark drafts when redeeming a sync code or recovering an account", async () => {
    const storage = createMockStorage({
      "mba-tracker:device-id": "11111111-1111-4111-8111-111111111111",
      "mba-tracker:device-secret": "secret-token-value-123456",
      "mba-tracker:pending-marks": '{"MBA131":{"cia1":10}}',
      "mba-tracker:pending-extra": '{"mentoring":40}',
    });

    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/sync/redeem") {
          return new Response(
            JSON.stringify({ ok: true, profileId: "33333333-3333-4333-8333-333333333333" }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            deviceId: "44444444-4444-4444-8444-444444444444",
            profileId: "55555555-5555-4555-8555-555555555555",
            deviceSecret: "new-secret-value-123456",
            profileName: "Alex",
          }),
          { status: 200 }
        );
      })
    );

    try {
      const { redeemSyncCode, recoverAccount, PENDING_MARKS_KEY, PENDING_EXTRA_KEY } =
        await import("@/lib/device");

      await redeemSyncCode("123456");
      expect(storage.getItem(PENDING_MARKS_KEY)).toBeNull();
      expect(storage.getItem(PENDING_EXTRA_KEY)).toBeNull();

      storage.setItem(PENDING_MARKS_KEY, '{"MBA231":{"cia2":20}}');
      storage.setItem(PENDING_EXTRA_KEY, '{"aim":80}');

      await recoverAccount({ mode: "key", recoveryKey: "MBA-AAAA-BBBB-CCCC-DDDD" });
      expect(storage.getItem(PENDING_MARKS_KEY)).toBeNull();
      expect(storage.getItem(PENDING_EXTRA_KEY)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("retries 409 concurrent legacy upgrade race using updated deviceSecret", async () => {
    const storage = createMockStorage({
      "mba-tracker:device-id": "11111111-1111-4111-8111-111111111111",
    });
    let callCount = 0;

    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        callCount++;
        if (callCount === 1) {
          // Simulate another tab finishing the upgrade while this request was in flight
          storage.setItem("mba-tracker:device-secret", "tab1-secret-value-123456");
          return new Response(JSON.stringify({ error: "Concurrent upgrade conflict" }), {
            status: 409,
          });
        }
        const body = JSON.parse(String(init?.body ?? "{}"));
        expect(body.deviceSecret).toBe("tab1-secret-value-123456");
        return new Response(
          JSON.stringify({
            deviceId: "11111111-1111-4111-8111-111111111111",
            profileId: "22222222-2222-4222-8222-222222222222",
            status: "restored",
          }),
          { status: 200 }
        );
      })
    );

    try {
      const { ensureSession } = await import("@/lib/device");
      const session = await ensureSession();
      expect(session.deviceId).toBe("11111111-1111-4111-8111-111111111111");
      expect(session.profileId).toBe("22222222-2222-4222-8222-222222222222");
      expect(callCount).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("hardening and admin security invariants", () => {
  const ADMIN_PASS = "CorrectHorseBatteryStaple99!";
  let adminEnv: {
    adminUsername: string;
    adminPasswordHash: string;
    sessionSecret: string;
  };

  beforeEach(() => {
    vi.resetModules();
    adminEnv = {
      adminUsername: "philip_admin",
      adminPasswordHash: hashSecretScrypt(ADMIN_PASS),
      sessionSecret: TEST_SECRET,
    };
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
    process.env.ADMIN_USERNAME = adminEnv.adminUsername;
    process.env.ADMIN_PASSWORD_HASH = adminEnv.adminPasswordHash;
  });

  it("prefers trusted x-vercel-forwarded-for over spoofable x-forwarded-for when VERCEL is set", async () => {
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = "1";
    try {
      const { getClientIpHash } = await import("@/lib/server/crypto");
      const reqA = new Request("https://scoretracker-lyart.vercel.app/api/recover", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.10",
          "x-forwarded-for": "198.51.100.1",
        },
      });
      const reqB = new Request("https://scoretracker-lyart.vercel.app/api/recover", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.10",
          "x-forwarded-for": "198.51.100.250",
        },
      });
      expect(getClientIpHash(reqA, TEST_SECRET)).toBe(getClientIpHash(reqB, TEST_SECRET));

      delete process.env.VERCEL;
      const reqSpoofA = new Request("https://example.com/api/recover", {
        headers: { "x-vercel-forwarded-for": "203.0.113.10" },
      });
      const reqSpoofB = new Request("https://example.com/api/recover", {
        headers: { "x-vercel-forwarded-for": "203.0.113.99" },
      });
      expect(getClientIpHash(reqSpoofA, TEST_SECRET)).toBe(getClientIpHash(reqSpoofB, TEST_SECRET));
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });

  it("blocks cross-site Origin and Sec-Fetch-Site headers via verifySameOrigin", async () => {
    const { verifySameOrigin } = await import("@/lib/server/origin");
    expect(
      verifySameOrigin(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: { origin: "https://evil.example.com" },
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: { "sec-fetch-site": "cross-site" },
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: {
            origin: "https://scoretracker-lyart.vercel.app",
            "sec-fetch-site": "same-origin",
          },
        })
      )
    ).toBe(true);
  });

  it("ignores unknown client legacyDeviceId and generates a fresh server UUID", async () => {
    const clientChosenId = "99999999-9999-4999-8999-999999999999";
    const createdProfileId = "77777777-7777-4777-8777-777777777777";
    const insertedDevices: any[] = [];

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 24, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
            insert: async (row: any) => {
              insertedDevices.push(row);
              return { error: null };
            },
          };
        }
        if (table === "profiles") {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({ data: { id: createdProfileId }, error: null }),
              }),
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { POST } = await import("@/app/api/session/init/route");
    const res = await POST(
      new Request("https://scoretracker-lyart.vercel.app/api/session/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
        },
        body: JSON.stringify({ legacyDeviceId: clientChosenId }),
      })
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.deviceId).not.toBe(clientChosenId);
    expect(insertedDevices[0].device_id).toBe(body.deviceId);
  });

  it("verifies admin credentials, isolates admin tokens from device tokens, and invalidates on hash rotation", async () => {
    const {
      verifyAdminCredentials,
      signAdminSessionToken,
      verifyAdminSessionToken,
    } = await import("@/lib/server/adminAuth");

    expect(verifyAdminCredentials("philip_admin", ADMIN_PASS, adminEnv)).toBe(true);
    expect(verifyAdminCredentials("philip_admin", "wrong-password", adminEnv)).toBe(false);
    expect(verifyAdminCredentials("other_admin", ADMIN_PASS, adminEnv)).toBe(false);

    const adminToken = signAdminSessionToken("philip_admin", adminEnv);
    expect(verifyAdminSessionToken(adminToken, adminEnv)?.u).toBe("philip_admin");

    // Device token must never validate as admin token
    const deviceToken = signSessionToken("11111111-1111-4111-8111-111111111111", TEST_SECRET);
    expect(verifyAdminSessionToken(deviceToken, adminEnv)).toBeNull();

    // Rotating admin password invalidates prior admin tokens
    const rotatedEnv = {
      ...adminEnv,
      adminPasswordHash: hashSecretScrypt("BrandNewPassword99!"),
    };
    expect(verifyAdminSessionToken(adminToken, rotatedEnv)).toBeNull();
  });

  it("enforces login rate-limit, rejects student cookies on /api/admin/overview, and strips secret hashes", async () => {
    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "subjects") {
          return {
            select: () => ({
              order: async () => ({ data: [{ code: "MBA131", short_name: "A/C", full_name: "Accounting", sort_order: 1, trimester: 1 }], error: null }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            select: () => ({
              order: () => ({
                range: async () => ({
                  data: [
                    {
                      id: "22222222-2222-4222-8222-222222222222",
                      created_date: "2026-11-01",
                      created_time: "10:00",
                      name: "Alice",
                      reg_no: "2410001",
                      recovery_pin_hash: "scrypt:secret:hash",
                      recovery_key_hash: "hmac-secret-hash",
                      updated_at: "2026-12-01T00:00:00Z",
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "marks" || table === "extra_marks") {
          return {
            select: () => ({
              order: () => ({
                order: () => ({
                  range: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "devices") {
          return {
            select: () => ({
              order: () => ({
                range: async () => ({
                  data: [
                    {
                      device_id: "11111111-1111-4111-8111-111111111111",
                      profile_id: "22222222-2222-4222-8222-222222222222",
                      first_seen_at: "2026-11-01T00:00:00Z",
                      last_seen_at: "2026-12-01T00:00:00Z",
                      claimed_at: "2026-12-01T00:00:00Z",
                      revoked_at: null,
                      secret_hash: "sha256-secret-digest",
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "security_events") {
          return {
            select: () => ({
              order: () => ({
                limit: async () => ({ data: [], error: null }),
              }),
            }),
            insert: vi.fn().mockResolvedValue({ error: null }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { POST: loginPost } = await import("@/app/api/admin/login/route");
    const { GET: overviewGet } = await import("@/app/api/admin/overview/route");
    const { PUT: adminMarksPut } = await import(
      "@/app/api/admin/profiles/[profileId]/marks/[subjectCode]/route"
    );

    // 1. Unauthenticated or regular student device cookie -> 401
    const studentToken = signSessionToken("11111111-1111-4111-8111-111111111111", TEST_SECRET);
    const unauthOverview = await overviewGet(
      new Request("https://scoretracker-lyart.vercel.app/api/admin/overview", {
        headers: { cookie: `mba_device_session=${encodeURIComponent(studentToken)}` },
      })
    );
    expect(unauthOverview.status).toBe(401);

    // 2. Valid admin login sets Lax HttpOnly cookie (mutations remain CSRF-protected via verifySameOriginStrict)
    const loginRes = await loginPost(
      new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
        },
        body: JSON.stringify({ username: "philip_admin", password: ADMIN_PASS }),
      })
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("mba_admin_session=");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    const adminCookie = setCookie.split(";")[0];

    // 3. Authenticated overview strips all sensitive hashes
    const okOverview = await overviewGet(
      new Request("https://scoretracker-lyart.vercel.app/api/admin/overview", {
        headers: { cookie: adminCookie },
      })
    );
    expect(okOverview.status).toBe(200);
    const overviewJson = await okOverview.json();
    expect(overviewJson.profiles[0].hasRecoveryPin).toBe(true);
    expect(overviewJson.profiles[0].recovery_pin_hash).toBeUndefined();
    expect(overviewJson.profiles[0].recovery_key_hash).toBeUndefined();
    expect(overviewJson.devices[0].isClaimed).toBe(true);
    expect(overviewJson.devices[0].secret_hash).toBeUndefined();

    // 4. Cross-site mutation blocked (403) even with valid admin cookie
    const csrfRes = await adminMarksPut(
      new Request(
        "https://scoretracker-lyart.vercel.app/api/admin/profiles/22222222-2222-4222-8222-222222222222/marks/MBA131",
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            cookie: adminCookie,
            origin: "https://attacker.example",
          },
          body: JSON.stringify({ cia1: 15 }),
        }
      ),
      {
        params: Promise.resolve({
          profileId: "22222222-2222-4222-8222-222222222222",
          subjectCode: "MBA131",
        }),
      }
    );
    expect(csrfRes.status).toBe(403);
  });

  it("caches valid subject codes in memory to avoid repeated DB lookups", async () => {
    const selectSpy = vi.fn(async () => ({
      data: [{ code: "MBA131" }, { code: "MBA236" }],
      error: null,
    }));

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: (table: string) => {
          if (table === "subjects") {
            return { select: selectSpy };
          }
          return {};
        },
      }),
    }));

    const { isValidSubjectCode, clearSubjectsCache } = await import("@/lib/server/subjectsCache");
    clearSubjectsCache();

    expect(await isValidSubjectCode("MBA131")).toBe(true);
    expect(await isValidSubjectCode("MBA236")).toBe(true);
    expect(selectSpy).toHaveBeenCalledTimes(1);

    // Unknown code triggers refresh once, then uses fresh negative cache
    expect(await isValidSubjectCode("NOPE999")).toBe(false);
    expect(selectSpy).toHaveBeenCalledTimes(2);
    expect(await isValidSubjectCode("NOPE888")).toBe(false);
    expect(selectSpy).toHaveBeenCalledTimes(2);
  });

  it("skips redundant devices.last_seen_at updates when recently seen (<5m)", async () => {
    const deviceId = "55555555-5555-4555-8555-555555555555";
    const profileId = "66666666-6666-4666-8666-666666666666";
    const updateSpy = vi.fn(() => ({ eq: async () => ({ error: null }) }));

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    device_id: deviceId,
                    profile_id: profileId,
                    revoked_at: null,
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
            update: updateSpy,
          };
        }
        if (table === "subjects") {
          return { select: () => ({ order: async () => ({ data: [], error: null }) }) };
        }
        if (table === "marks" || table === "extra_marks") {
          return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
        }
        if (table === "profiles") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { name: null, reg_no: null, recovery_pin_hash: null, recovery_key_hash: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { GET } = await import("@/app/api/dashboard/route");
    const token = signSessionToken(deviceId, TEST_SECRET);
    const res = await GET(
      new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
        headers: { cookie: `mba_device_session=${encodeURIComponent(token)}` },
      })
    );
    expect(res.status).toBe(200);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("rate-limits recoveryPin updates on PATCH /api/profile and throws ApiError on 4xx saves", async () => {
    const deviceId = "77777777-7777-4777-8777-777777777777";
    const profileId = "88888888-8888-4888-8888-888888888888";

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: false, remaining: 0, retry_after_seconds: 600 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { PATCH } = await import("@/app/api/profile/route");
    const token = signSessionToken(deviceId, TEST_SECRET);
    const res = await PATCH(
      new Request("https://scoretracker-lyart.vercel.app/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ recoveryPin: "4829" }),
      })
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("600");

    // Verify client ApiError preserves HTTP status for non-retryable 4xx
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }))
    );
    try {
      const { saveSubjectMarks, ApiError } = await import("@/lib/device");
      await expect(saveSubjectMarks("MBA131", { cia1: 12 })).rejects.toMatchObject({
        name: "ApiError",
        status: 401,
      });
      expect(new ApiError(403, "Forbidden").status).toBe(403);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("updates only patched columns on existing marks rows without clobbering untouched fields", async () => {
    const deviceId = "11111111-1111-4111-8111-111111111112";
    const profileId = "22222222-2222-4222-8222-222222222223";
    const updatePayloads: any[] = [];
    const upsertSpy = vi.fn();

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 119, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "subjects") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { code: "MBA131" }, error: null }),
              }),
            }),
          };
        }
        if (table === "marks") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      cia1: 10,
                      cia2: 20,
                      class_participation: 14,
                      mcq1: null,
                      mcq2: null,
                      mcq3: null,
                      mcq4: null,
                      mcq5: null,
                      cia3: null,
                      end_sem: 26,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
            update: (payload: any) => {
              updatePayloads.push(payload);
              return {
                eq: () => ({
                  eq: async () => ({ error: null }),
                }),
              };
            },
            upsert: upsertSpy,
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { PUT } = await import("@/app/api/marks/[subjectCode]/route");
    const token = signSessionToken(deviceId, TEST_SECRET);
    const res = await PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/marks/MBA131", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ cia1: 14 }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );

    expect(res.status).toBe(200);
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0].cia1).toBe(14);
    expect(updatePayloads[0].cia2).toBeUndefined();
    expect(updatePayloads[0].end_sem).toBeUndefined();
    expect(typeof updatePayloads[0].updated_at).toBe("string");
  });

  it("caches full subject rows in getCachedSubjects and supports find_recovery_pin_candidates RPC", async () => {
    const orderSpy = vi.fn(async () => ({
      data: [
        { code: "MBA131", short_name: "A/C", full_name: "Accounting", sort_order: 1, trimester: 1 },
      ],
      error: null,
    }));

    const pinHash = hashSecretScrypt("5678");
    const mockSupabase = {
      rpc: vi.fn(async (fnName: string, args: any) => {
        if (fnName === "consume_rate_limit") {
          return { data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null };
        }
        if (fnName === "find_recovery_pin_candidates") {
          expect(args.p_reg_no).toBe("2410506");
          return {
            data: [
              {
                id: "99999999-9999-4999-8999-999999999991",
                name: "Test Student",
                reg_no: " 2410506 ",
                recovery_pin_hash: pinHash,
              },
            ],
            error: null,
          };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "subjects") {
          return { select: () => ({ order: orderSpy }) };
        }
        if (table === "devices") {
          return { insert: async () => ({ error: null }) };
        }
        if (table === "security_events") {
          return { insert: async () => ({ error: null }) };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { getCachedSubjects, clearSubjectsCache } = await import("@/lib/server/subjectsCache");
    clearSubjectsCache();

    const first = await getCachedSubjects();
    const second = await getCachedSubjects();
    expect(first.data).toHaveLength(1);
    expect(second.data).toHaveLength(1);
    expect(orderSpy).toHaveBeenCalledTimes(1);

    const { POST: recoverPost } = await import("@/app/api/recover/route");
    const recRes = await recoverPost(
      new Request("https://scoretracker-lyart.vercel.app/api/recover", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
        },
        body: JSON.stringify({ mode: "pin", regNo: "2410506", pin: "5678" }),
      })
    );
    expect(recRes.status).toBe(200);
    const recJson = await recRes.json();
    expect(recJson.profileId).toBe("99999999-9999-4999-8999-999999999991");
  });

  it("blocks sec-fetch-site same-site, throttles invalid header probes, and generates valid robots/sitemap", async () => {
    const { verifySameOrigin } = await import("@/lib/server/origin");
    expect(
      verifySameOrigin(
        new Request("https://scoretracker-lyart.vercel.app/api/sync/create", {
          method: "POST",
          headers: { "sec-fetch-site": "same-site" },
        })
      )
    ).toBe(false);
    expect(
      verifySameOrigin(
        new Request("https://custom.example.com/api/sync/create", {
          method: "POST",
          headers: {
            origin: "https://custom.example.com",
            "x-forwarded-host": "custom.example.com, proxy.internal",
          },
        })
      )
    ).toBe(true);

    const deviceId = "33333333-3333-4333-8333-333333333331";
    const validSecret = "valid-header-secret-token-123456";
    const secretHash = sha256Hex(validSecret);
    let deviceSelectCount = 0;

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: (table: string) => {
          if (table === "devices") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => {
                    deviceSelectCount++;
                    return {
                      data: {
                        device_id: deviceId,
                        profile_id: "44444444-4444-4444-8444-444444444441",
                        secret_hash: secretHash,
                        revoked_at: null,
                        last_seen_at: new Date().toISOString(),
                      },
                      error: null,
                    };
                  },
                }),
              }),
            };
          }
          return {};
        },
      }),
    }));

    const { authenticateDevice } = await import("@/lib/server/auth");
    const { clearMemoryRateLimits } = await import("@/lib/server/rateLimit");
    clearMemoryRateLimits();
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = "1";

    try {
      // Valid header auth must never be blocked across >30 calls
      for (let i = 0; i < 35; i++) {
        const ok = await authenticateDevice(
          new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
            headers: {
              "x-vercel-forwarded-for": "198.51.100.10",
              "x-device-id": deviceId,
              "x-device-secret": validSecret,
            },
          })
        );
        expect(ok?.via).toBe("header");
      }
      expect(deviceSelectCount).toBe(35);

      // Invalid header probes stop hitting DB after 30 failed attempts from same IP
      deviceSelectCount = 0;
      for (let i = 0; i < 35; i++) {
        const bad = await authenticateDevice(
          new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
            headers: {
              "x-vercel-forwarded-for": "198.51.100.99",
              "x-device-id": deviceId,
              "x-device-secret": "wrong-secret-token-value-123456",
            },
          })
        );
        expect(bad).toBeNull();
      }
      expect(deviceSelectCount).toBe(30);
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }

    const robotsMod = await import("@/app/robots");
    const sitemapMod = await import("@/app/sitemap");
    const robotsConfig = robotsMod.default();
    const sitemapEntries = sitemapMod.default();
    expect(JSON.stringify(robotsConfig)).toContain("/admin");
    expect(JSON.stringify(robotsConfig)).toContain("/recover");
    expect(sitemapEntries[0].url).toMatch(/\/$/);
  });

  it("validates Trimester 1 & Trimester 2 extra marks across student and admin PUT routes", async () => {
    const deviceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const profileId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
    const upserts: any[] = [];

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ allowed: true, remaining: 59, retry_after_seconds: 0 }],
        error: null,
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: profileId }, error: null }),
              }),
            }),
          };
        }
        if (table === "extra_marks") {
          return {
            upsert: async (row: any) => {
              upserts.push(row);
              return { error: null };
            },
          };
        }
        if (table === "security_events") {
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { PUT: studentExtraPut } = await import("@/app/api/extra-marks/[type]/route");
    const { PUT: adminExtraPut } = await import(
      "@/app/api/admin/profiles/[profileId]/extra-marks/[type]/route"
    );
    const { signAdminSessionToken } = await import("@/lib/server/adminAuth");

    const studentCookie = `mba_device_session=${encodeURIComponent(
      signSessionToken(deviceId, TEST_SECRET)
    )}`;
    const adminCookie = `mba_admin_session=${encodeURIComponent(
      signAdminSessionToken("philip_admin", adminEnv)
    )}`;

    const putStudent = (type: string, marks: number | null) =>
      studentExtraPut(
        new Request(`https://scoretracker-lyart.vercel.app/api/extra-marks/${type}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
            cookie: studentCookie,
          },
          body: JSON.stringify({ marks }),
        }),
        { params: Promise.resolve({ type }) }
      );

    const putAdmin = (type: string, marks: number | null) =>
      adminExtraPut(
        new Request(
          `https://scoretracker-lyart.vercel.app/api/admin/profiles/${profileId}/extra-marks/${type}`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              origin: "https://scoretracker-lyart.vercel.app",
              cookie: adminCookie,
            },
            body: JSON.stringify({ marks }),
          }
        ),
        { params: Promise.resolve({ profileId, type }) }
      );

    expect((await putStudent("mentoring_t2", 42)).status).toBe(200);
    expect((await putStudent("scp", 88)).status).toBe(200);
    expect((await putStudent("mentoring_t2", 51)).status).toBe(400);
    expect((await putStudent("scp", 101)).status).toBe(400);
    expect((await putStudent("unknown", 10)).status).toBe(400);

    expect((await putAdmin("mentoring_t2", 39)).status).toBe(200);
    expect((await putAdmin("scp", 76)).status).toBe(200);
    expect((await putAdmin("mentoring_t2", 55)).status).toBe(400);
    expect((await putAdmin("unknown", 10)).status).toBe(400);

    expect(upserts.map((r) => [r.type, r.marks])).toEqual([
      ["mentoring_t2", 42],
      ["scp", 88],
      ["mentoring_t2", 39],
      ["scp", 76],
    ]);
  });

  it("binds session cookies to secret_hash rotation while preserving legacy cookies", async () => {
    const deviceId = "12121212-3434-4565-8787-121212121212";
    const profileId = "98989898-7676-4545-8321-989898989898";
    const secretHashA = sha256Hex("secret-a-token-value-123456");
    const secretHashB = sha256Hex("secret-b-token-value-123456");
    let currentHash = secretHashA;

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: (table: string) => {
          if (table === "devices") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      device_id: deviceId,
                      profile_id: profileId,
                      secret_hash: currentHash,
                      revoked_at: null,
                      last_seen_at: new Date().toISOString(),
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {};
        },
      }),
    }));

    const { authenticateDevice } = await import("@/lib/server/auth");

    const boundToken = signSessionToken(deviceId, TEST_SECRET, secretHashA);
    const validRes = await authenticateDevice(
      new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
        headers: { cookie: `mba_device_session=${encodeURIComponent(boundToken)}` },
      })
    );
    expect(validRes?.via).toBe("cookie");
    expect(validRes?.needsCookieRefresh).toBe(false);

    // Rotate secret_hash -> prior sv-bound cookie must be rejected
    currentHash = secretHashB;
    const rotatedRes = await authenticateDevice(
      new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
        headers: { cookie: `mba_device_session=${encodeURIComponent(boundToken)}` },
      })
    );
    expect(rotatedRes).toBeNull();

    // Legacy cookie without sv still works and requests silent upgrade
    const legacyToken = signSessionToken(deviceId, TEST_SECRET);
    const legacyRes = await authenticateDevice(
      new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
        headers: { cookie: `mba_device_session=${encodeURIComponent(legacyToken)}` },
      })
    );
    expect(legacyRes?.via).toBe("cookie");
    expect(legacyRes?.needsCookieRefresh).toBe(true);
  });

  it("avoids active 6-digit sync code collisions in allocateSyncCode", async () => {
    let checkAttempt = 0;
    const inserted: any[] = [];

    const mockSupabase = {
      from: (table: string) => {
        if (table === "sync_codes") {
          return {
            delete: () => ({
              lt: async () => ({ error: null }),
            }),
            select: () => ({
              eq: () => ({
                is: () => ({
                  gt: () => ({
                    limit: () => ({
                      maybeSingle: async () => {
                        checkAttempt++;
                        return checkAttempt === 1
                          ? { data: { code: "deadbe" }, error: null }
                          : { data: null, error: null };
                      },
                    }),
                  }),
                }),
              }),
            }),
            insert: async (row: any) => {
              inserted.push(row);
              return { error: null };
            },
          };
        }
        return {};
      },
    } as any;

    const { allocateSyncCode } = await import("@/lib/server/marksHelpers");
    const result = await allocateSyncCode(mockSupabase, "22222222-2222-4222-8222-222222222222");
    expect(result.ok).toBe(true);
    expect(checkAttempt).toBe(2);
    expect(inserted).toHaveLength(1);
    if (result.ok) {
      expect(inserted[0].code_hash).toBe(hmacHex(result.code, "sync_code", TEST_SECRET));
    }
  });
});

describe("20-point security hardening invariants", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
  });

  it("canonicalizes Unicode identifiers and strips zero-width/bidi spoofing (#20)", async () => {
    const {
      canonicalFoldLower,
      canonicalizeIdentifier,
      normalizeDisplayText,
    } = await import("@/lib/server/normalize");

    // Turkish dotted İ / dotless ı + fullwidth + zero-width + Trojan Source bidi override
    expect(canonicalizeIdentifier("\u200BＭＢＡ\u202E123\uFEFF")).toBe("MBA123");
    expect(canonicalFoldLower("İ\u0131\u212A")).toBe("iik");
    expect(normalizeDisplayText("  Alex\u200B   Sam\u202E  ")).toBe("Alex Sam");

    const { normalizeRecoveryKey } = await import("@/lib/server/crypto");
    expect(normalizeRecoveryKey("ｍｂａ-ａａａａ-ｂｂｂｂ-ｃｃｃｃ-ｄｄｄｄ")).toBe(
      "MBA-AAAA-BBBB-CCCC-DDDD"
    );
  });

  it("rejects oversized bodies (#2) and prototype-pollution JSON keys (#16)", async () => {
    const { readJsonBody, recoverSchema } = await import("@/lib/server/validation");

    const hugeReq = new Request("http://localhost/api/profile", {
      method: "PATCH",
      body: JSON.stringify({ name: "a".repeat(20_000) }),
    });
    const hugeRes = await readJsonBody(hugeReq, { maxBytes: 16_384 });
    expect(hugeRes.ok).toBe(false);
    if (!hugeRes.ok) expect(hugeRes.status).toBe(413);

    const protoReq = new Request("http://localhost/api/marks/MBA231", {
      method: "PUT",
      body: '{"cia1": 10, "__proto__": {"polluted": true}}',
    });
    const protoRes = await readJsonBody(protoReq);
    expect(protoRes.ok).toBe(false);
    if (!protoRes.ok) expect(protoRes.status).toBe(400);

    // Pre-transform max bounds block huge strings before regex stripping (#2, #7)
    expect(
      recoverSchema.safeParse({ mode: "key", recoveryKey: "A".repeat(500) }).success
    ).toBe(false);
  });

  it("ignores __proto__/constructor/prototype keys in client storage reconciliation (#16)", async () => {
    const { reconcileDashboardData, safeJsonParse } = await import("@/lib/device");
    const parsed = safeJsonParse<Record<string, unknown>>(
      '{"MBA131":{"cia1":12},"__proto__":{"cia1":15},"constructor":{"cia1":15}}'
    );
    expect(parsed).not.toBeNull();
    expect(Object.prototype.hasOwnProperty.call(parsed, "__proto__")).toBe(false);

    const reconciled = reconcileDashboardData(
      { subjects: [], marks: [], extraMarks: [] },
      { __proto__: { cia1: 15 } as any, MBA131: { cia1: 12 } },
      { __proto__: 99 as any, mentoring: 40 }
    );
    expect(({} as any).cia1).toBeUndefined();
    expect(reconciled.marksMap.MBA131?.cia1).toBe(12);
    expect(reconciled.extraMap.mentoring).toBe(40);
  });

  it("validates IP headers, ignores untrusted x-forwarded-for/User-Agent rotation, and enforces strict token format (#8, #10, #11)", async () => {
    const { getClientIpHash, signSessionToken, verifySessionToken } = await import(
      "@/lib/server/crypto"
    );

    // Non-IP spoofed header is ignored and User-Agent rotation cannot split fallback bucket
    const spoofed = new Request("https://scoretracker-lyart.vercel.app/api/recover", {
      headers: {
        "x-forwarded-for": "not-an-ip-random-bypass",
        "user-agent": "AgentA",
      },
    });
    const spoofedOtherUa = new Request("https://scoretracker-lyart.vercel.app/api/recover", {
      headers: {
        "x-forwarded-for": "not-an-ip-other",
        "user-agent": "AgentB",
      },
    });
    expect(getClientIpHash(spoofed, TEST_SECRET)).toBe(
      getClientIpHash(spoofedOtherUa, TEST_SECRET)
    );

    // Extra dots or oversized tokens are rejected
    const valid = signSessionToken("550e8400-e29b-41d4-a716-446655440000", TEST_SECRET);
    expect(verifySessionToken(`${valid}.extra`, TEST_SECRET)).toBeNull();
    expect(verifySessionToken("a".repeat(600), TEST_SECRET)).toBeNull();
  });

  it("revokes logged-out admin session tokens server-side (#6)", async () => {
    const adminEnv = {
      adminUsername: "philip_admin",
      adminPasswordHash:
        "scrypt:2048$8$1:00000000000000000000000000000000:0000000000000000000000000000000000000000000000000000000000000000",
      sessionSecret: TEST_SECRET,
    };

    const {
      signAdminSessionToken,
      verifyAdminSessionToken,
      requireAdminAsync,
      revokeAdminToken,
    } = await import("@/lib/server/adminAuth");

    const token = signAdminSessionToken("philip_admin", adminEnv);
    const payload = verifyAdminSessionToken(token, adminEnv);
    expect(payload?.jti).toBeTruthy();

    const req = new Request("https://scoretracker-lyart.vercel.app/api/admin/overview", {
      headers: { cookie: `mba_admin_session=${encodeURIComponent(token)}` },
    });
    expect((await requireAdminAsync(req, adminEnv))?.username).toBe("philip_admin");

    await revokeAdminToken(payload!.jti, payload!.exp);
    expect(await requireAdminAsync(req, adminEnv)).toBeNull();
  });

  it("maintains static architectural guardrails against N/A attack classes (#3-#5, #12, #15, #17-#19)", async () => {
    const fs = await import("fs");
    const path = await import("path");
    const root = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });

    // Note: `jose` is intentionally allowed solely for RS256 JWKS verification of Google OAuth ID tokens.
    for (const forbidden of [
      "jsonwebtoken",
      "graphql",
      "xml2js",
      "fast-xml-parser",
      "passport-saml",
      "samlify",
      "ws",
      "socket.io",
    ]) {
      expect(deps).not.toContain(forbidden);
    }

    const migrationFiles = fs
      .readdirSync(path.join(root, "supabase", "migrations"))
      .filter((f) => f.endsWith(".sql"));
    for (const file of migrationFiles) {
      const sql = fs.readFileSync(path.join(root, "supabase", "migrations", file), "utf8");
      expect(sql).not.toMatch(/create\s+(or\s+replace\s+)?view\s+/i);
    }

    const baseSchema = fs.readFileSync(path.join(root, "supabase", "schema.sql"), "utf8");
    expect(baseSchema).not.toMatch(/using\s*\(\s*true\s*\)/i);
    expect(baseSchema).not.toMatch(/with\s+check\s*\(\s*true\s*\)/i);
  });

  it("enforces global sync/recovery lockouts, fail-closed admin revocation, legacy claim toggle, sv toggle, and reg_no collision guard", async () => {
    const deviceId = "11111111-1111-4111-8111-111111111119";
    const profileId = "22222222-2222-4222-8222-222222222229";
    const otherProfileId = "33333333-3333-4333-8333-333333333339";
    const secretHash = sha256Hex("device-secret-token-value-123456");

    // 1. sync/redeem global limit blocks even when IP & device limits allow
    const rpcSyncSpy = vi.fn(async (_fn: string, args: { p_key: string }) => {
      if (args.p_key === "sync_redeem_global") {
        return { data: [{ allowed: false, remaining: 0, retry_after_seconds: 600 }], error: null };
      }
      return { data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null };
    });
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        rpc: rpcSyncSpy,
        from: (table: string) => {
          if (table === "devices") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { device_id: deviceId, profile_id: profileId, secret_hash: secretHash, revoked_at: null },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {};
        },
      }),
    }));
    const { POST: syncRedeemPost } = await import("@/app/api/sync/redeem/route");
    const syncRes = await syncRedeemPost(
      new Request("https://scoretracker-lyart.vercel.app/api/sync/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(signSessionToken(deviceId, TEST_SECRET, secretHash))}`,
        },
        body: JSON.stringify({ code: "123456" }),
      })
    );
    expect(syncRes.status).toBe(429);

    // 2. recover daily reg_no lockout triggers 429 even when 30m bucket allows
    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        rpc: vi.fn(async (_fn: string, args: { p_key: string }) => {
          if (args.p_key.startsWith("recover_reg_daily:")) {
            return { data: [{ allowed: false, remaining: 0, retry_after_seconds: 43200 }], error: null };
          }
          return { data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null };
        }),
      }),
    }));
    const { POST: recoverPost } = await import("@/app/api/recover/route");
    const recLockRes = await recoverPost(
      new Request("https://scoretracker-lyart.vercel.app/api/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "pin", regNo: "2410506", pin: "4829" }),
      })
    );
    expect(recLockRes.status).toBe(429);
    expect(recLockRes.headers.get("Retry-After")).toBe("43200");

    // 3. admin revocation fails closed on unexpected DB query errors, falls back only when table missing
    vi.resetModules();
    let revErr: { message: string; code?: string } | null = { message: "db down", code: "57P01" };
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              gt: () => ({
                maybeSingle: async () => ({ data: null, error: revErr }),
              }),
            }),
          }),
        }),
      }),
    }));
    const { isAdminTokenRevoked } = await import("@/lib/server/adminAuth");
    expect(await isAdminTokenRevoked("jti-db-err")).toBe(true);
    revErr = { message: "relation does not exist", code: "42P01" };
    expect(await isAdminTokenRevoked("jti-missing-table")).toBe(false);

    // 4. ALLOW_LEGACY_CLAIM=false blocks unclaimed legacy device takeover
    vi.resetModules();
    process.env.ALLOW_LEGACY_CLAIM = "false";
    try {
      vi.doMock("@/lib/server/supabaseAdmin", () => ({
        getSupabaseAdmin: () => ({
          rpc: vi.fn().mockResolvedValue({
            data: [{ allowed: true, remaining: 24, retry_after_seconds: 0 }],
            error: null,
          }),
          from: (table: string) => {
            if (table === "devices") {
              return {
                select: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: { device_id: deviceId, profile_id: profileId, secret_hash: null, revoked_at: null },
                      error: null,
                    }),
                  }),
                }),
              };
            }
            if (table === "security_events") {
              return { insert: vi.fn().mockResolvedValue({ error: null }) };
            }
            return {};
          },
        }),
      }));
      const { POST: initPost } = await import("@/app/api/session/init/route");
      const initRes = await initPost(
        new Request("https://scoretracker-lyart.vercel.app/api/session/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ legacyDeviceId: deviceId }),
        })
      );
      expect(initRes.status).toBe(401);
    } finally {
      delete process.env.ALLOW_LEGACY_CLAIM;
    }

    // 5. REQUIRE_COOKIE_SV=1 rejects legacy cookies without sv prefix
    vi.resetModules();
    process.env.REQUIRE_COOKIE_SV = "1";
    try {
      vi.doMock("@/lib/server/supabaseAdmin", () => ({
        getSupabaseAdmin: () => ({
          from: () => ({
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, secret_hash: secretHash, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }));
      const { authenticateDevice } = await import("@/lib/server/auth");
      const legacyToken = signSessionToken(deviceId, TEST_SECRET);
      const authRes = await authenticateDevice(
        new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
          headers: { cookie: `mba_device_session=${encodeURIComponent(legacyToken)}` },
        })
      );
      expect(authRes).toBeNull();
    } finally {
      delete process.env.REQUIRE_COOKIE_SV;
    }

    // 6. PATCH /api/profile blocks claiming another profile's reg_no (409)
    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: (table: string) => {
          if (table === "devices") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { device_id: deviceId, profile_id: profileId, secret_hash: secretHash, revoked_at: null },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "profiles") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { reg_no: null }, error: null }),
                }),
                neq: () => ({
                  ilike: () => ({
                    limit: async () => ({
                      data: [{ id: otherProfileId, reg_no: "2410506" }],
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return {};
        },
      }),
    }));
    const { PATCH: profilePatch } = await import("@/app/api/profile/route");
    const dupRes = await profilePatch(
      new Request("https://scoretracker-lyart.vercel.app/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(signSessionToken(deviceId, TEST_SECRET, secretHash))}`,
        },
        body: JSON.stringify({ reg_no: "2410506" }),
      })
    );
    expect(dupRes.status).toBe(409);
  });
});

describe("observability, TOTP 2FA, and strict CSRF hardening", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("generates and verifies RFC 6238 TOTP codes with replay protection", async () => {
    const {
      clearTotpReplayCache,
      encodeBase32,
      generateTotpCode,
      verifyTotpCode,
    } = await import("@/lib/server/totp");

    clearTotpReplayCache();
    const secret = encodeBase32(Buffer.from("12345678901234567890", "utf8"));
    const now = 1_700_000_000_000;
    const code = generateTotpCode(secret, now);
    expect(code).toMatch(/^\d{6}$/);

    // Valid on current step
    expect(verifyTotpCode(secret, code!, { nowMs: now })).toBe(true);
    // Replay in same 30s window is blocked
    expect(verifyTotpCode(secret, code!, { nowMs: now })).toBe(false);
    // Next 30s window succeeds
    const nextCode = generateTotpCode(secret, now + 30_000);
    expect(verifyTotpCode(secret, nextCode!, { nowMs: now + 30_000 })).toBe(true);
    // Wrong code and short secrets fail
    expect(verifyTotpCode(secret, "000000", { nowMs: now + 60_000 })).toBe(false);
    expect(verifyTotpCode("SHORT", "123456")).toBe(false);
  });

  it("enforces optional/strict ADMIN_TOTP_SECRET on /api/admin/login without breaking legacy admin login", async () => {
    const { hashSecretScrypt } = await import("@/lib/server/crypto");
    const { clearTotpReplayCache, encodeBase32, generateTotpCode } = await import(
      "@/lib/server/totp"
    );

    const prevUser = process.env.ADMIN_USERNAME;
    const prevHash = process.env.ADMIN_PASSWORD_HASH;
    const prevSecret = process.env.SESSION_SIGNING_SECRET;
    const prevTotp = process.env.ADMIN_TOTP_SECRET;
    const prevReqTotp = process.env.REQUIRE_ADMIN_TOTP;

    try {
      clearTotpReplayCache();
      const totpSecret = encodeBase32(Buffer.from("abcdefghijklmnopqrst", "utf8"));
      process.env.ADMIN_USERNAME = "philip_admin";
      process.env.ADMIN_PASSWORD_HASH = hashSecretScrypt("StrongAdminPass!23");
      process.env.SESSION_SIGNING_SECRET = TEST_SECRET;

      vi.doMock("@/lib/server/supabaseAdmin", () => ({
        getSupabaseAdmin: () => ({
          rpc: vi.fn().mockResolvedValue({
            data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }],
            error: null,
          }),
          from: () => ({
            insert: vi.fn().mockResolvedValue({ error: null }),
          }),
        }),
      }));

      const { POST: loginPost } = await import("@/app/api/admin/login/route");

      // 1. REQUIRE_ADMIN_TOTP=1 without ADMIN_TOTP_SECRET fails closed (503)
      process.env.REQUIRE_ADMIN_TOTP = "1";
      delete process.env.ADMIN_TOTP_SECRET;
      const missingTotpEnvRes = await loginPost(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
          },
          body: JSON.stringify({ username: "philip_admin", password: "StrongAdminPass!23" }),
        })
      );
      expect(missingTotpEnvRes.status).toBe(503);

      // 2. When ADMIN_TOTP_SECRET is configured, missing or wrong TOTP returns generic 401
      process.env.ADMIN_TOTP_SECRET = totpSecret;
      const noCodeRes = await loginPost(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
          },
          body: JSON.stringify({ username: "philip_admin", password: "StrongAdminPass!23" }),
        })
      );
      expect(noCodeRes.status).toBe(401);

      // 3. Valid TOTP succeeds (200)
      const validTotp = generateTotpCode(totpSecret)!;
      const okRes = await loginPost(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
          },
          body: JSON.stringify({
            username: "philip_admin",
            password: "StrongAdminPass!23",
            totp: validTotp,
          }),
        })
      );
      expect(okRes.status).toBe(200);
    } finally {
      process.env.ADMIN_USERNAME = prevUser;
      process.env.ADMIN_PASSWORD_HASH = prevHash;
      process.env.SESSION_SIGNING_SECRET = prevSecret;
      if (prevTotp === undefined) delete process.env.ADMIN_TOTP_SECRET;
      else process.env.ADMIN_TOTP_SECRET = prevTotp;
      if (prevReqTotp === undefined) delete process.env.REQUIRE_ADMIN_TOTP;
      else process.env.REQUIRE_ADMIN_TOTP = prevReqTotp;
    }
  });

  it("blocks form-encoded CSRF content types and validates strict admin origins", async () => {
    const { verifyJsonContentType, verifySameOriginStrict } = await import(
      "@/lib/server/origin"
    );

    expect(
      verifyJsonContentType(
        new Request("https://scoretracker-lyart.vercel.app/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
        })
      )
    ).toBe(true);
    expect(
      verifyJsonContentType(
        new Request("https://scoretracker-lyart.vercel.app/api/sync/create", {
          method: "POST",
        })
      )
    ).toBe(true);
    expect(
      verifyJsonContentType(
        new Request("https://scoretracker-lyart.vercel.app/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
        })
      )
    ).toBe(false);
    expect(
      verifyJsonContentType(
        new Request("https://scoretracker-lyart.vercel.app/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
        })
      )
    ).toBe(false);

    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(
        verifySameOriginStrict(
          new Request("https://scoretracker-lyart.vercel.app/api/admin/logout", {
            method: "POST",
          })
        )
      ).toBe(false);
      expect(
        verifySameOriginStrict(
          new Request("https://scoretracker-lyart.vercel.app/api/admin/logout", {
            method: "POST",
            headers: { "sec-fetch-site": "same-origin" },
          })
        )
      ).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("serves /api/health, /api/vitals, /api/csp-report and redacts secrets in structured logs", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevSecret = process.env.SESSION_SIGNING_SECRET;

    try {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key-placeholder";
      process.env.SESSION_SIGNING_SECRET = TEST_SECRET;

      let dbHealthy = true;
      vi.doMock("@/lib/server/supabaseAdmin", () => ({
        getSupabaseAdmin: () => ({
          from: () => ({
            select: () => ({
              limit: async () =>
                dbHealthy ? { error: null } : { error: { message: "db connection refused" } },
            }),
          }),
        }),
      }));

      const { clearMemoryRateLimits } = await import("@/lib/server/rateLimit");
      clearMemoryRateLimits();

      const { GET: healthGet } = await import("@/app/api/health/route");
      const okHealth = await healthGet(new Request("https://scoretracker-lyart.vercel.app/api/health"));
      expect(okHealth.status).toBe(200);
      expect(okHealth.headers.get("cache-control")).toContain("no-store");
      expect((await okHealth.json()).ok).toBe(true);

      dbHealthy = false;
      const badHealth = await healthGet(new Request("https://scoretracker-lyart.vercel.app/api/health"));
      expect(badHealth.status).toBe(503);
      const badBody = await badHealth.json();
      expect(badBody.ok).toBe(false);
      expect(JSON.stringify(badBody)).not.toContain("connection refused");

      const { POST: vitalsPost } = await import("@/app/api/vitals/route");
      const goodVital = await vitalsPost(
        new Request("https://scoretracker-lyart.vercel.app/api/vitals", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
          },
          body: JSON.stringify({ name: "LCP", value: 842.5, rating: "good", path: "/" }),
        })
      );
      expect(goodVital.status).toBe(204);

      const badVital = await vitalsPost(
        new Request("https://scoretracker-lyart.vercel.app/api/vitals", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
          },
          body: JSON.stringify({ name: "UNKNOWN", value: -1 }),
        })
      );
      expect(badVital.status).toBe(400);

      const { POST: cspPost } = await import("@/app/api/csp-report/route");
      const cspRes = await cspPost(
        new Request("https://scoretracker-lyart.vercel.app/api/csp-report", {
          method: "POST",
          headers: { "Content-Type": "application/csp-report" },
          body: JSON.stringify({
            "csp-report": {
              "blocked-uri": "https://evil.example/script.js?token=secret",
              "violated-directive": "script-src",
            },
          }),
        })
      );
      expect(cspRes.status).toBe(204);

      const { logEvent } = await import("@/lib/server/logger");
      const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      logEvent("info", "test_redaction", {
        password: "secret-password",
        recoveryKey: "MBA-AAAA-BBBB-CCCC-DDDD",
        route: "/api/test",
      });
      const logged = infoSpy.mock.calls[0]?.[0] as string;
      expect(logged).toContain("[REDACTED]");
      expect(logged).not.toContain("secret-password");
      expect(logged).not.toContain("MBA-AAAA-BBBB-CCCC-DDDD");
      infoSpy.mockRestore();
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      process.env.SESSION_SIGNING_SECRET = prevSecret;
    }
  });
});

describe("flow and logic regression invariants", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
  });

  it("does not burn TOTP replay cache when password verification fails", async () => {
    const { clearTotpReplayCache, encodeBase32, generateTotpCode } = await import(
      "@/lib/server/totp"
    );
    const prevUser = process.env.ADMIN_USERNAME;
    const prevHash = process.env.ADMIN_PASSWORD_HASH;
    const prevTotp = process.env.ADMIN_TOTP_SECRET;

    try {
      clearTotpReplayCache();
      const totpSecret = encodeBase32(Buffer.from("abcdefghijklmnopqrst", "utf8"));
      process.env.ADMIN_USERNAME = "philip_admin";
      process.env.ADMIN_PASSWORD_HASH = hashSecretScrypt("CorrectPass!99");
      process.env.ADMIN_TOTP_SECRET = totpSecret;

      vi.doMock("@/lib/server/supabaseAdmin", () => ({
        getSupabaseAdmin: () => ({
          rpc: vi.fn().mockResolvedValue({
            data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }],
            error: null,
          }),
          from: () => ({
            insert: vi.fn().mockResolvedValue({ error: null }),
          }),
        }),
      }));

      const { POST: loginPost } = await import("@/app/api/admin/login/route");
      const validTotp = generateTotpCode(totpSecret)!;

      const badPassRes = await loginPost(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
          },
          body: JSON.stringify({
            username: "philip_admin",
            password: "WrongPassword!",
            totp: validTotp,
          }),
        })
      );
      expect(badPassRes.status).toBe(401);

      const goodRetryRes = await loginPost(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
          },
          body: JSON.stringify({
            username: "philip_admin",
            password: "CorrectPass!99",
            totp: validTotp,
          }),
        })
      );
      expect(goodRetryRes.status).toBe(200);
    } finally {
      process.env.ADMIN_USERNAME = prevUser;
      process.env.ADMIN_PASSWORD_HASH = prevHash;
      if (prevTotp === undefined) delete process.env.ADMIN_TOTP_SECRET;
      else process.env.ADMIN_TOTP_SECRET = prevTotp;
    }
  });

  it("blocks duplicate reg_no assignment in PATCH /api/admin/profiles/[profileId]", async () => {
    const { signAdminSessionToken } = await import("@/lib/server/adminAuth");
    const prevUser = process.env.ADMIN_USERNAME;
    const prevHash = process.env.ADMIN_PASSWORD_HASH;

    try {
      process.env.ADMIN_USERNAME = "philip_admin";
      process.env.ADMIN_PASSWORD_HASH = hashSecretScrypt("CorrectPass!99");

      const targetProfileId = "22222222-2222-4222-8222-222222222221";
      const otherProfileId = "33333333-3333-4333-8333-333333333332";

      vi.doMock("@/lib/server/supabaseAdmin", () => ({
        getSupabaseAdmin: () => ({
          from: (table: string) => {
            if (table === "admin_revoked_tokens") {
              return {
                select: () => ({
                  eq: () => ({
                    gt: () => ({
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
                    maybeSingle: async () => ({
                      data: { id: targetProfileId, reg_no: null },
                      error: null,
                    }),
                  }),
                  neq: () => ({
                    ilike: () => ({
                      limit: async () => ({
                        data: [{ id: otherProfileId, reg_no: "2410506" }],
                        error: null,
                      }),
                    }),
                  }),
                }),
              };
            }
            return {};
          },
        }),
      }));

      const { PATCH: adminProfilePatch } = await import(
        "@/app/api/admin/profiles/[profileId]/route"
      );
      const adminCookie = signAdminSessionToken("philip_admin");
      const res = await adminProfilePatch(
        new Request(
          `https://scoretracker-lyart.vercel.app/api/admin/profiles/${targetProfileId}`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              origin: "https://scoretracker-lyart.vercel.app",
              cookie: `mba_admin_session=${encodeURIComponent(adminCookie)}`,
            },
            body: JSON.stringify({ reg_no: "2410506" }),
          }
        ),
        { params: Promise.resolve({ profileId: targetProfileId }) }
      );
      expect(res.status).toBe(409);
    } finally {
      process.env.ADMIN_USERNAME = prevUser;
      process.env.ADMIN_PASSWORD_HASH = prevHash;
    }
  });

  it("reconciles server-side 5-MCQ class_participation on MBA134 and rejects MCQ values on MBA131", async () => {
    const deviceId = "11111111-1111-4111-8111-111111111115";
    const profileId = "22222222-2222-4222-8222-222222222225";
    const updatePayloads: any[] = [];

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: (table: string) => {
          if (table === "devices") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "subjects") {
            return {
              select: async () => ({
                data: [{ code: "MBA131" }, { code: "MBA134" }],
                error: null,
              }),
            };
          }
          if (table === "marks") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: {
                        cia1: 12,
                        cia2: null,
                        class_participation: 3,
                        mcq1: 15,
                        mcq2: null,
                        mcq3: null,
                        mcq4: null,
                        mcq5: null,
                        cia3: null,
                        end_sem: null,
                      },
                      error: null,
                    }),
                  }),
                }),
              }),
              update: (payload: any) => {
                updatePayloads.push(payload);
                return {
                  eq: () => ({
                    eq: async () => ({ error: null }),
                  }),
                };
              },
            };
          }
          return {};
        },
      }),
    }));

    const { PUT } = await import("@/app/api/marks/[subjectCode]/route");
    const token = signSessionToken(deviceId, TEST_SECRET);

    const okMcqRes = await PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/marks/MBA134", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ mcq2: 10 }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA134" }) }
    );
    expect(okMcqRes.status).toBe(200);
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0].mcq2).toBe(10);
    expect(updatePayloads[0].class_participation).toBe(5);

    const badNonMcqRes = await PUT(
      new Request("https://scoretracker-lyart.vercel.app/api/marks/MBA131", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ mcq1: 10 }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );
    expect(badNonMcqRes.status).toBe(400);
  });
});

describe("wave 3 custom subjects, dynamic marks, and support security invariants", () => {
  const ADMIN_PASS = "CorrectHorseBatteryStaple99!";

  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
    process.env.ADMIN_USERNAME = "philip_admin";
    process.env.ADMIN_PASSWORD_HASH = hashSecretScrypt(ADMIN_PASS);
  });

  it("validates and reconciles dynamic marks patches (bounds, unknown/prototype keys, sub-items)", async () => {
    const { validateDynamicMarksPatch } = await import("@/lib/server/validation");
    const { reconcileDynamicMarksPatch } = await import("@/lib/server/marksHelpers");

    const customSplit = [
      {
        key: "cia1",
        label: "CIA 1",
        shortLabel: "CIA1",
        group: "internal" as const,
        maxRaw: 20,
        weight: 20,
      },
      {
        key: "lab_work",
        label: "Lab Work",
        shortLabel: "LAB",
        group: "internal" as const,
        maxRaw: 30,
        weight: 30,
        subItems: { count: 3, maxEach: 10, mode: "sum" as const, keyPrefix: "lab" },
      },
      {
        key: "end_sem",
        label: "End Sem",
        shortLabel: "END",
        group: "end" as const,
        maxRaw: 50,
        weight: 50,
      },
    ];

    // Valid top-level + nested custom_marks + null clear
    const valid = validateDynamicMarksPatch(
      { cia1: 18, custom_marks: { lab1: 8, lab2: 9, lab3: null } },
      customSplit
    );
    expect(valid).toEqual({
      ok: true,
      patch: { cia1: 18, lab1: 8, lab2: 9, lab3: null },
    });

    // Rejects out-of-range, unknown keys, legacy key nested inside custom_marks, duplicate keys
    expect(validateDynamicMarksPatch({ cia1: 21 }, customSplit).ok).toBe(false);
    expect(validateDynamicMarksPatch({ custom_marks: { lab1: 11 } }, customSplit).ok).toBe(false);
    expect(validateDynamicMarksPatch({ custom_marks: { lab1: -1 } }, customSplit).ok).toBe(false);
    expect(validateDynamicMarksPatch({ forged_field: 10 }, customSplit).ok).toBe(false);
    expect(validateDynamicMarksPatch({ custom_marks: { unknown_sub: 5 } }, customSplit).ok).toBe(false);
    expect(validateDynamicMarksPatch({ custom_marks: { cia1: 10 } }, customSplit).ok).toBe(false);
    expect(validateDynamicMarksPatch({ lab1: 5, custom_marks: { lab1: 6 } }, customSplit).ok).toBe(false);

    // Rejects prototype pollution keys (parsed via JSON.parse so __proto__ is own property)
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"cia1":10}');
    expect(validateDynamicMarksPatch(protoPayload, customSplit)).toEqual({
      ok: false,
      error: "Invalid JSON keys",
    });
    const ctorPayload = JSON.parse('{"custom_marks":{"constructor":5}}');
    expect(validateDynamicMarksPatch(ctorPayload, customSplit)).toEqual({
      ok: false,
      error: "Invalid JSON keys",
    });

    // Reconciles sub-item rollup against existing custom_marks
    const reconciled = reconcileDynamicMarksPatch(
      customSplit,
      { lab2: 9 },
      { custom_marks: { lab1: 8, lab3: 7 } }
    );
    expect(reconciled).toEqual({
      ok: true,
      patch: { lab2: 9, lab_work: 24 },
    });

    // Clearing last sub-item sets rollup to null
    const cleared = reconcileDynamicMarksPatch(
      customSplit,
      { lab1: null },
      { custom_marks: { lab1: 8 } }
    );
    expect(cleared).toEqual({
      ok: true,
      patch: { lab1: null, lab_work: null },
    });

    // Rejects prototype / unknown keys in reconcileDynamicMarksPatch
    expect(reconcileDynamicMarksPatch(customSplit, JSON.parse('{"prototype":1}'), null).ok).toBe(
      false
    );
    expect(reconcileDynamicMarksPatch(customSplit, { rogue: 1 }, null).ok).toBe(false);
  });

  it("enforces session IDOR isolation, validation, and 42P01 503 handling on /api/subjects CRUD", async () => {
    const deviceA = "11111111-1111-4111-8111-111111111121";
    const profileA = "22222222-2222-4222-8222-222222222221";
    const deviceB = "33333333-3333-4333-8333-333333333322";
    const profileB = "44444444-4444-4444-8444-444444444422";

    let migrationMissing = false;
    const rowsByProfile = new Map<string, any[]>([
      [
        profileA,
        [
          {
            profile_id: profileA,
            code: "MBA131",
            short_name: "A/C",
            full_name: "Financial Accounting",
            trimester: 1,
            sort_order: 1,
            color_hex: "#60A5FA",
            split_up: null,
            is_archived: false,
          },
        ],
      ],
      [
        profileB,
        [
          {
            profile_id: profileB,
            code: "MBAB99",
            short_name: "ONLYB",
            full_name: "Profile B Only",
            trimester: 1,
            sort_order: 1,
            color_hex: "#60A5FA",
            split_up: null,
            is_archived: false,
          },
        ],
      ],
    ]);
    const deletedMarksFilter: any[] = [];
    const renameCalls: any[] = [];

    const mockSupabase = {
      rpc: vi.fn(async (fn: string, params: Record<string, any>) => {
        if (migrationMissing) {
          return { data: null, error: { code: "42P01", message: 'relation "profile_subjects" does not exist' } };
        }
        if (fn === "ensure_profile_subjects") {
          return { data: rowsByProfile.get(params.p_profile_id) ?? [], error: null };
        }
        if (fn === "rename_profile_subject") {
          renameCalls.push(params);
          const list = rowsByProfile.get(params.p_profile_id) ?? [];
          const target = list.find((r) => r.code === params.p_old_code);
          if (target) {
            target.code = params.p_new_code;
            target.short_name = params.p_short_name;
            target.full_name = params.p_full_name;
            target.trimester = params.p_trimester;
            target.color_hex = params.p_color_hex;
            target.split_up = params.p_split_up;
          }
          return { data: null, error: null };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: (_col: string, val: string) => ({
                maybeSingle: async () => {
                  if (val === deviceA) {
                    return { data: { device_id: deviceA, profile_id: profileA, revoked_at: null }, error: null };
                  }
                  if (val === deviceB) {
                    return { data: { device_id: deviceB, profile_id: profileB, revoked_at: null }, error: null };
                  }
                  return { data: null, error: null };
                },
              }),
            }),
          };
        }
        if (table === "profile_subjects") {
          return {
            select: () => ({
              eq: (_col: string, pid: string) => ({
                order: () => ({
                  order: async () => ({ data: rowsByProfile.get(pid) ?? [], error: null }),
                }),
              }),
            }),
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const list = rowsByProfile.get(row.profile_id) ?? [];
                  list.push(row);
                  rowsByProfile.set(row.profile_id, list);
                  return { data: row, error: null };
                },
              }),
            }),
            update: (patch: Record<string, any>) => ({
              eq: (_c1: string, pid: string) => ({
                eq: async (_c2: string, code: string) => {
                  const list = rowsByProfile.get(pid) ?? [];
                  const target = list.find((r) => r.code === code);
                  if (target) Object.assign(target, patch);
                  return { error: null };
                },
              }),
            }),
            delete: () => ({
              eq: (_c1: string, pid: string) => ({
                eq: async (_c2: string, code: string) => {
                  const list = rowsByProfile.get(pid) ?? [];
                  rowsByProfile.set(
                    pid,
                    list.filter((r) => r.code !== code)
                  );
                  return { error: null };
                },
              }),
            }),
          };
        }
        if (table === "marks") {
          return {
            delete: () => ({
              eq: (_c1: string, pid: string) => ({
                eq: async (_c2: string, code: string) => {
                  deletedMarksFilter.push({ pid, code });
                  return { error: null };
                },
              }),
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { clearMemoryRateLimits } = await import("@/lib/server/rateLimit");
    clearMemoryRateLimits();

    const { POST } = await import("@/app/api/subjects/route");
    const { PATCH, DELETE } = await import("@/app/api/subjects/[subjectCode]/route");

    const tokenA = signSessionToken(deviceA, TEST_SECRET);
    const validSplit = [
      { key: "cia1", label: "CIA 1", shortLabel: "CIA1", group: "internal", maxRaw: 40, weight: 40 },
      { key: "end_sem", label: "End Sem", shortLabel: "END", group: "end", maxRaw: 60, weight: 60 },
    ];

    // 1. Unauthenticated POST/PATCH/DELETE rejected (401)
    expect(
      (
        await POST(
          new Request("http://localhost/api/subjects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              code: "MBA901",
              short_name: "NEW",
              full_name: "New Subject",
              trimester: 1,
              split_up: validSplit,
            }),
          })
        )
      ).status
    ).toBe(401);

    // 2. Validation rejects malformed payload and strict-mode rejects injected profile_id
    const badCreate = await POST(
      new Request("http://localhost/api/subjects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(tokenA)}`,
        },
        body: JSON.stringify({
          code: "MBA901",
          short_name: "NEW",
          full_name: "New Subject",
          trimester: 1,
          split_up: validSplit,
          profile_id: profileB,
        }),
      })
    );
    expect(badCreate.status).toBe(400);

    // 3. Valid POST creates subject strictly on server-derived profileA
    const createRes = await POST(
      new Request("http://localhost/api/subjects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(tokenA)}`,
        },
        body: JSON.stringify({
          code: "MBA901",
          short_name: "NEW",
          full_name: "New Subject",
          trimester: 2,
          color_hex: "#2dd4bf",
          split_up: validSplit,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createJson = await createRes.json();
    expect(createJson.subject.code).toBe("MBA901");
    expect(createJson.subject.color_hex).toBe("#2DD4BF");
    expect(rowsByProfile.get(profileA)!.some((r) => r.code === "MBA901")).toBe(true);
    expect(rowsByProfile.get(profileB)!.some((r) => r.code === "MBA901")).toBe(false);

    // 4. IDOR check: profileA cannot PATCH or DELETE profileB's subject MBAB99 (404)
    const idorPatch = await PATCH(
      new Request("http://localhost/api/subjects/MBAB99", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(tokenA)}`,
        },
        body: JSON.stringify({ short_name: "HACK" }),
      }),
      { params: Promise.resolve({ subjectCode: "MBAB99" }) }
    );
    expect(idorPatch.status).toBe(404);

    const idorDelete = await DELETE(
      new Request("http://localhost/api/subjects/MBAB99", {
        method: "DELETE",
        headers: { cookie: `mba_device_session=${encodeURIComponent(tokenA)}` },
      }),
      { params: Promise.resolve({ subjectCode: "MBAB99" }) }
    );
    expect(idorDelete.status).toBe(404);
    expect(rowsByProfile.get(profileB)).toHaveLength(1);

    // 5. PATCH validation rejects empty payload (400), rename uses RPC scoped to profileA
    const emptyPatch = await PATCH(
      new Request("http://localhost/api/subjects/MBA901", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(tokenA)}`,
        },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ subjectCode: "MBA901" }) }
    );
    expect(emptyPatch.status).toBe(400);

    const renameRes = await PATCH(
      new Request("http://localhost/api/subjects/MBA901", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(tokenA)}`,
        },
        body: JSON.stringify({ code: "MBA902", short_name: "REN" }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA901" }) }
    );
    expect(renameRes.status).toBe(200);
    const renameJson = await renameRes.json();
    expect(renameJson.renamedFrom).toBe("MBA901");
    expect(renameJson.renamedTo).toBe("MBA902");
    expect(renameCalls[0].p_profile_id).toBe(profileA);

    // 6. DELETE archives by default and purges marks when purgeMarks=1
    const archiveRes = await DELETE(
      new Request("http://localhost/api/subjects/MBA902", {
        method: "DELETE",
        headers: { cookie: `mba_device_session=${encodeURIComponent(tokenA)}` },
      }),
      { params: Promise.resolve({ subjectCode: "MBA902" }) }
    );
    expect(archiveRes.status).toBe(200);
    expect((await archiveRes.json()).archived).toBe(true);

    const purgeRes = await DELETE(
      new Request("http://localhost/api/subjects/MBA902?purgeMarks=1", {
        method: "DELETE",
        headers: { cookie: `mba_device_session=${encodeURIComponent(tokenA)}` },
      }),
      { params: Promise.resolve({ subjectCode: "MBA902" }) }
    );
    expect(purgeRes.status).toBe(200);
    expect((await purgeRes.json()).deleted).toBe(true);
    expect(deletedMarksFilter).toEqual([{ pid: profileA, code: "MBA902" }]);

    // 7. Missing migration 42P01 returns 503 cleanly on POST, PATCH, and DELETE
    migrationMissing = true;
    const post503 = await POST(
      new Request("http://localhost/api/subjects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(tokenA)}`,
        },
        body: JSON.stringify({
          code: "MBA903",
          short_name: "M503",
          full_name: "Migration Check",
          trimester: 1,
          split_up: validSplit,
        }),
      })
    );
    expect(post503.status).toBe(503);

    const patch503 = await PATCH(
      new Request("http://localhost/api/subjects/MBA131", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(tokenA)}`,
        },
        body: JSON.stringify({ short_name: "X" }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );
    expect(patch503.status).toBe(503);

    const delete503 = await DELETE(
      new Request("http://localhost/api/subjects/MBA131", {
        method: "DELETE",
        headers: { cookie: `mba_device_session=${encodeURIComponent(tokenA)}` },
      }),
      { params: Promise.resolve({ subjectCode: "MBA131" }) }
    );
    expect(delete503.status).toBe(503);
  });

  it("falls back gracefully in resolveProfileSubject on 42P01/PGRST205 and saves custom_marks via PUT /api/marks/[subjectCode]", async () => {
    const deviceId = "55555555-5555-4555-8555-555555555523";
    const profileId = "66666666-6666-4666-8666-666666666623";

    // Part A: resolveProfileSubject zero-downtime fallback on 42P01 and PGRST205
    let psErrorCode: "42P01" | "PGRST205" = "42P01";
    const fallbackSupabase = {
      from: (table: string) => {
        if (table === "profile_subjects") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: null,
                    error: {
                      code: psErrorCode,
                      message: 'relation "public.profile_subjects" does not exist',
                    },
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "subjects") {
          return {
            select: async () => ({ data: [{ code: "MBA131" }], error: null }),
          };
        }
        return {};
      },
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => fallbackSupabase,
    }));

    const { clearSubjectsCache } = await import("@/lib/server/subjectsCache");
    const { resolveProfileSubject } = await import("@/lib/server/marksHelpers");
    clearSubjectsCache();

    const resolved42P01 = await resolveProfileSubject(fallbackSupabase as any, profileId, "MBA131");
    expect(resolved42P01).not.toBeNull();
    expect(resolved42P01!.isCustomized).toBe(false);
    expect(resolved42P01!.splitUp).toHaveLength(5);

    psErrorCode = "PGRST205";
    clearSubjectsCache();
    const resolvedPgrst = await resolveProfileSubject(fallbackSupabase as any, profileId, "MBA131");
    expect(resolvedPgrst).not.toBeNull();
    expect(resolvedPgrst!.isCustomized).toBe(false);

    // Part B: PUT /api/marks/[subjectCode] with custom split-up & custom_marks
    vi.resetModules();
    const customSplit = [
      { key: "cia1", label: "CIA 1", shortLabel: "CIA1", group: "internal", maxRaw: 20, weight: 20 },
      {
        key: "lab_work",
        label: "Lab Work",
        shortLabel: "LAB",
        group: "internal",
        maxRaw: 30,
        weight: 30,
        subItems: { count: 2, maxEach: 15, mode: "sum", keyPrefix: "lab" },
      },
      { key: "end_sem", label: "End Sem", shortLabel: "END", group: "end", maxRaw: 50, weight: 50 },
    ];
    const updatePayloads: any[] = [];

    const customMarksSupabase = {
      from: (table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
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
                  maybeSingle: async () => ({
                    data: {
                      code: "CUST101",
                      short_name: "CUST",
                      full_name: "Custom Course",
                      trimester: 3,
                      sort_order: 1,
                      color_hex: "#38BDF8",
                      split_up: customSplit,
                      is_archived: false,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "marks") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      cia1: 15,
                      cia2: null,
                      class_participation: null,
                      mcq1: null,
                      mcq2: null,
                      mcq3: null,
                      mcq4: null,
                      mcq5: null,
                      cia3: null,
                      end_sem: null,
                      custom_marks: { lab1: 12 },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
            update: (payload: any) => {
              updatePayloads.push(payload);
              return {
                eq: () => ({
                  eq: async () => ({ error: null }),
                }),
              };
            },
          };
        }
        return {};
      },
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => customMarksSupabase,
    }));

    const { clearMemoryRateLimits } = await import("@/lib/server/rateLimit");
    clearMemoryRateLimits();
    const { PUT } = await import("@/app/api/marks/[subjectCode]/route");
    const token = signSessionToken(deviceId, TEST_SECRET);

    // Accepts custom maxRaw (45 <= 50) & custom_marks sub-item rollup (lab1=12 + lab2=14 => lab_work=26)
    const okRes = await PUT(
      new Request("http://localhost/api/marks/CUST101", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ end_sem: 45, custom_marks: { lab2: 14 } }),
      }),
      { params: Promise.resolve({ subjectCode: "CUST101" }) }
    );
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0].end_sem).toBe(45);
    expect(updatePayloads[0].custom_marks).toEqual({
      lab1: 12,
      lab2: 14,
      lab_work: 26,
    });
    expect(okJson.marks.custom_marks).toEqual({
      lab1: 12,
      lab2: 14,
      lab_work: 26,
    });

    // Rejects out-of-bounds sub-item (> maxEach 15)
    const badRes = await PUT(
      new Request("http://localhost/api/marks/CUST101", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ custom_marks: { lab2: 16 } }),
      }),
      { params: Promise.resolve({ subjectCode: "CUST101" }) }
    );
    expect(badRes.status).toBe(400);
  });

  it("enforces validation, rate limit, unauthenticated access, and optional profile_id on POST /api/support", async () => {
    const deviceId = "77777777-7777-4777-8777-777777777724";
    const profileId = "88888888-8888-4888-8888-888888888824";
    const insertedTickets: any[] = [];
    let dbRlAllowed = true;
    let dbRlRetryAfter = 0;

    const mockSupabase = {
      rpc: vi.fn(async () => ({
        data: [{ allowed: dbRlAllowed, remaining: dbRlAllowed ? 10 : 0, retry_after_seconds: dbRlRetryAfter }],
        error: null,
      })),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "support_queries") {
          return {
            insert: (row: any) => {
              insertedTickets.push(row);
              return {
                select: () => ({
                  single: async () => ({
                    data: {
                      id: `99999999-9999-4999-8999-99999999990${insertedTickets.length}`,
                      created_at: "2026-12-14T12:00:00Z",
                    },
                    error: null,
                  }),
                }),
              };
            },
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { clearMemoryRateLimits } = await import("@/lib/server/rateLimit");
    clearMemoryRateLimits();
    const { POST } = await import("@/app/api/support/route");

    // 1. Validation rejects invalid email and unknown keys
    const badEmailRes = await POST(
      new Request("http://localhost/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender_email: "not-an-email",
          category: "bug",
          subject: "Help",
          message: "Details here",
        }),
      })
    );
    expect(badEmailRes.status).toBe(400);

    // 2. Unauthenticated request is allowed and stores null profile_id/device_id
    const unauthRes = await POST(
      new Request("http://localhost/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender_name: "Guest User",
          sender_email: "Guest@Example.COM",
          category: "sync_recovery",
          subject: "Lost recovery key",
          message: "Need help recovering my profile.",
        }),
      })
    );
    expect(unauthRes.status).toBe(201);
    expect(insertedTickets[0]).toMatchObject({
      profile_id: null,
      device_id: null,
      sender_email: "guest@example.com",
      category: "sync_recovery",
      status: "open",
    });

    // 3. Authenticated request attaches server-resolved profile_id and device_id
    const token = signSessionToken(deviceId, TEST_SECRET);
    const authRes = await POST(
      new Request("http://localhost/api/support", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({
          sender_email: "student@example.com",
          reg_no: "2410506",
          category: "grading",
          subject: "Custom split-up question",
          message: "Weights look slightly off.",
        }),
      })
    );
    expect(authRes.status).toBe(201);
    expect(insertedTickets[1]).toMatchObject({
      profile_id: profileId,
      device_id: deviceId,
      reg_no: "2410506",
      category: "grading",
    });

    // 4. Rate limit returns 429 with Retry-After
    dbRlAllowed = false;
    dbRlRetryAfter = 300;
    const rlRes = await POST(
      new Request("http://localhost/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender_email: "student@example.com",
          category: "other",
          subject: "Rate limit test",
          message: "Testing 429.",
        }),
      })
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get("Retry-After")).toBe("300");
  });

  it("enforces admin auth, strict origin, and Zod validation on PATCH & DELETE /api/admin/support/[id]", async () => {
    const ticketId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const auditLogs: any[] = [];
    let currentTicket: Record<string, any> | null = {
      id: ticketId,
      profile_id: "22222222-2222-4222-8222-222222222221",
      device_id: null,
      sender_name: "Alice",
      sender_email: "alice@example.com",
      reg_no: "2410001",
      category: "bug",
      subject: "Crash on load",
      message: "Blank screen",
      status: "open",
      admin_notes: null,
      resolved_at: null,
      created_at: "2026-12-14T10:00:00Z",
      updated_at: "2026-12-14T10:00:00Z",
    };

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "admin_revoked_tokens") {
          return {
            select: () => ({
              eq: () => ({
                gt: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "support_queries") {
          return {
            update: (patch: Record<string, any>) => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  maybeSingle: async () => {
                    if (!currentTicket || currentTicket.id !== id) {
                      return { data: null, error: null };
                    }
                    currentTicket = { ...currentTicket, ...patch };
                    return { data: currentTicket, error: null };
                  },
                }),
              }),
            }),
            delete: () => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  maybeSingle: async () => {
                    if (!currentTicket || currentTicket.id !== id) {
                      return { data: null, error: null };
                    }
                    const deleted = {
                      id: currentTicket.id,
                      profile_id: currentTicket.profile_id,
                      category: currentTicket.category,
                    };
                    currentTicket = null;
                    return { data: deleted, error: null };
                  },
                }),
              }),
            }),
          };
        }
        if (table === "security_events") {
          return {
            insert: vi.fn(async (evt: any) => {
              auditLogs.push(evt);
              return { error: null };
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { signAdminSessionToken } = await import("@/lib/server/adminAuth");
    const adminToken = signAdminSessionToken("philip_admin");
    const studentToken = signSessionToken("11111111-1111-4111-8111-111111111111", TEST_SECRET);

    const { PATCH, DELETE } = await import("@/app/api/admin/support/[id]/route");

    // 1. Rejects unauthenticated and student device cookies (401)
    const unauthPatch = await PATCH(
      new Request(`https://scoretracker-lyart.vercel.app/api/admin/support/${ticketId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
          cookie: `mba_device_session=${encodeURIComponent(studentToken)}`,
        },
        body: JSON.stringify({ status: "resolved" }),
      }),
      { params: Promise.resolve({ id: ticketId }) }
    );
    expect(unauthPatch.status).toBe(401);

    const unauthDelete = await DELETE(
      new Request(`https://scoretracker-lyart.vercel.app/api/admin/support/${ticketId}`, {
        method: "DELETE",
        headers: { origin: "https://scoretracker-lyart.vercel.app" },
      }),
      { params: Promise.resolve({ id: ticketId }) }
    );
    expect(unauthDelete.status).toBe(401);

    // 2. Strict origin blocks missing Origin/Referer and cross-site Origin in production
    const prevNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      const strippedOriginPatch = await PATCH(
        new Request(`https://scoretracker-lyart.vercel.app/api/admin/support/${ticketId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `mba_admin_session=${encodeURIComponent(adminToken)}`,
          },
          body: JSON.stringify({ status: "in_progress" }),
        }),
        { params: Promise.resolve({ id: ticketId }) }
      );
      expect(strippedOriginPatch.status).toBe(403);

      const crossOriginDelete = await DELETE(
        new Request(`https://scoretracker-lyart.vercel.app/api/admin/support/${ticketId}`, {
          method: "DELETE",
          headers: {
            origin: "https://evil.example.com",
            cookie: `mba_admin_session=${encodeURIComponent(adminToken)}`,
          },
        }),
        { params: Promise.resolve({ id: ticketId }) }
      );
      expect(crossOriginDelete.status).toBe(403);

      // 3. Zod validation rejects invalid UUID and invalid/empty PATCH body (400)
      const badUuidRes = await PATCH(
        new Request("https://scoretracker-lyart.vercel.app/api/admin/support/not-a-uuid", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
            cookie: `mba_admin_session=${encodeURIComponent(adminToken)}`,
          },
          body: JSON.stringify({ status: "resolved" }),
        }),
        { params: Promise.resolve({ id: "not-a-uuid" }) }
      );
      expect(badUuidRes.status).toBe(400);

      const emptyPatchRes = await PATCH(
        new Request(`https://scoretracker-lyart.vercel.app/api/admin/support/${ticketId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
            cookie: `mba_admin_session=${encodeURIComponent(adminToken)}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: ticketId }) }
      );
      expect(emptyPatchRes.status).toBe(400);

      // 4. Valid same-origin PATCH & DELETE succeed and log audit events
      const okPatch = await PATCH(
        new Request(`https://scoretracker-lyart.vercel.app/api/admin/support/${ticketId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            origin: "https://scoretracker-lyart.vercel.app",
            cookie: `mba_admin_session=${encodeURIComponent(adminToken)}`,
          },
          body: JSON.stringify({ status: "resolved", admin_notes: "Fixed in v2" }),
        }),
        { params: Promise.resolve({ id: ticketId }) }
      );
      expect(okPatch.status).toBe(200);
      const patchJson = await okPatch.json();
      expect(patchJson.query.status).toBe("resolved");
      expect(patchJson.query.admin_notes).toBe("Fixed in v2");
      expect(typeof patchJson.query.resolved_at).toBe("string");

      const okDelete = await DELETE(
        new Request(`https://scoretracker-lyart.vercel.app/api/admin/support/${ticketId}`, {
          method: "DELETE",
          headers: {
            origin: "https://scoretracker-lyart.vercel.app",
            cookie: `mba_admin_session=${encodeURIComponent(adminToken)}`,
          },
        }),
        { params: Promise.resolve({ id: ticketId }) }
      );
      expect(okDelete.status).toBe(200);
      expect(await okDelete.json()).toEqual({ ok: true, id: ticketId });
      expect(auditLogs.map((e) => e.event_type)).toEqual([
        "admin_support_updated",
        "admin_support_deleted",
      ]);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  });
});

describe("wave 4 flow, connection, and security hardening invariants", () => {
  const ADMIN_PASS = "CorrectHorseBatteryStaple99!";

  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
    process.env.ADMIN_USERNAME = "philip_admin";
    process.env.ADMIN_PASSWORD_HASH = hashSecretScrypt(ADMIN_PASS);
  });

  it("fails gracefully 503 when unconfigured and fails closed on support DB/global rate limits", async () => {
    const { clearMemoryRateLimits } = await import("@/lib/server/rateLimit");
    clearMemoryRateLimits();

    // 1. Missing SESSION_SIGNING_SECRET returns 503 gracefully before touching DB
    const prevSecret = process.env.SESSION_SIGNING_SECRET;
    delete process.env.SESSION_SIGNING_SECRET;
    try {
      const { POST: unconfiguredPost } = await import("@/app/api/support/route");
      const unconfRes = await unconfiguredPost(
        new Request("http://localhost/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sender_email: "student@example.com",
            category: "bug",
            subject: "Env check",
            message: "Testing unconfigured env handling.",
          }),
        })
      );
      expect(unconfRes.status).toBe(503);
    } finally {
      process.env.SESSION_SIGNING_SECRET = prevSecret;
    }

    // 2. DB RPC failure fails closed (429) on support_submit
    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "rpc timeout" } }),
      }),
    }));
    const { clearMemoryRateLimits: clearRl2 } = await import("@/lib/server/rateLimit");
    clearRl2();
    const { POST: dbFailPost } = await import("@/app/api/support/route");
    const dbFailRes = await dbFailPost(
      new Request("http://localhost/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender_email: "student@example.com",
          category: "bug",
          subject: "DB failure test",
          message: "Should fail closed when rate_limits RPC fails.",
        }),
      })
    );
    expect(dbFailRes.status).toBe(429);

    // 3. Global support cap (support_global) blocks even when per-IP support_submit allows
    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        rpc: vi.fn(async (_fn: string, args: { p_key: string }) => {
          if (args.p_key === "support_global") {
            return {
              data: [{ allowed: false, remaining: 0, retry_after_seconds: 1200 }],
              error: null,
            };
          }
          return {
            data: [{ allowed: true, remaining: 14, retry_after_seconds: 0 }],
            error: null,
          };
        }),
      }),
    }));
    const { clearMemoryRateLimits: clearRl3 } = await import("@/lib/server/rateLimit");
    clearRl3();
    const { POST: globalCapPost } = await import("@/app/api/support/route");
    const globalCapRes = await globalCapPost(
      new Request("http://localhost/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender_email: "student@example.com",
          category: "other",
          subject: "Global cap test",
          message: "Should enforce support_global limit.",
        }),
      })
    );
    expect(globalCapRes.status).toBe(429);
    expect(globalCapRes.headers.get("Retry-After")).toBe("1200");
  });

  it("respects profiles.has_custom_subjects empty-after-purge, reset cleanup, and reload-error omission", async () => {
    const deviceId = "11111111-1111-4111-8111-111111111141";
    const profileId = "22222222-2222-4222-8222-222222222241";
    let hasCustomSubjects = true;
    let profileSubjectsRows: any[] = [];
    let profileFlagMissing = false;
    let subjectsQueryError: { message: string } | null = null;
    let profileSubjectsReloadErr: { message: string } | null = null;
    const deletedCustomMarksCodes: string[] = [];
    const renameRpcCalls: any[] = [];

    const mockSupabase = {
      rpc: vi.fn(async (fn: string, params: Record<string, any>) => {
        if (fn === "ensure_profile_subjects") {
          hasCustomSubjects = true;
          return { data: profileSubjectsRows, error: null };
        }
        if (fn === "rename_profile_subject") {
          renameRpcCalls.push(params);
          const target = profileSubjectsRows.find((r) => r.code === params.p_old_code);
          if (target) {
            target.code = params.p_new_code;
            target.sort_order = params.p_sort_order ?? target.sort_order;
            target.is_archived = params.p_is_archived ?? target.is_archived;
          }
          return { data: null, error: null };
        }
        return { data: null, error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "devices") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { device_id: deviceId, profile_id: profileId, revoked_at: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () =>
                  profileFlagMissing
                    ? { data: null, error: { code: "42703", message: "column has_custom_subjects does not exist" } }
                    : { data: { has_custom_subjects: hasCustomSubjects }, error: null },
              }),
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: async () => {
                if (typeof patch.has_custom_subjects === "boolean") {
                  hasCustomSubjects = patch.has_custom_subjects;
                }
                return { error: null };
              },
            }),
          };
        }
        if (table === "subjects") {
          return {
            select: () => ({
              order: async () =>
                subjectsQueryError
                  ? { data: null, error: subjectsQueryError }
                  : {
                      data: [
                        {
                          code: "MBA131",
                          short_name: "A/C",
                          full_name: "Accounting",
                          sort_order: 1,
                          trimester: 1,
                        },
                      ],
                      error: null,
                    },
            }),
          };
        }
        if (table === "profile_subjects") {
          return {
            select: () => ({
              eq: () => ({
                eq: (_c2: string, code: string) => ({
                  maybeSingle: async () => ({
                    data: profileSubjectsRows.find((r) => r.code === code) ?? null,
                    error: null,
                  }),
                }),
                limit: () => ({
                  maybeSingle: async () => ({
                    data: profileSubjectsRows[0] ?? null,
                    error: null,
                  }),
                }),
                order: () => ({
                  order: async () =>
                    profileSubjectsReloadErr
                      ? { data: null, error: profileSubjectsReloadErr }
                      : { data: profileSubjectsRows, error: null },
                }),
              }),
            }),
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  profileSubjectsRows.push(row);
                  return { data: row, error: null };
                },
              }),
            }),
            delete: () => ({
              eq: async () => {
                profileSubjectsRows = [];
                return { error: null };
              },
            }),
          };
        }
        if (table === "marks") {
          return {
            select: () => ({
              eq: async () => ({
                data: [{ subject_code: "MBA131" }, { subject_code: "CUST99" }],
                error: null,
              }),
            }),
            delete: () => ({
              eq: () => ({
                in: async (_col: string, codes: string[]) => {
                  deletedCustomMarksCodes.push(...codes);
                  return { error: null };
                },
              }),
            }),
          };
        }
        return {};
      }),
    };

    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { clearSubjectsCache } = await import("@/lib/server/subjectsCache");
    const { clearMemoryRateLimits } = await import("@/lib/server/rateLimit");
    const { loadProfileSubjectsOrDefaults, resolveProfileSubject } = await import(
      "@/lib/server/marksHelpers"
    );

    clearSubjectsCache();
    clearMemoryRateLimits();

    // 1. 0 rows with has_custom_subjects = true returns [] (never resurrects defaults)
    const emptyCustom = await loadProfileSubjectsOrDefaults(mockSupabase as any, profileId);
    expect(emptyCustom.error).toBeNull();
    expect(emptyCustom.customized).toBe(true);
    expect(emptyCustom.subjects).toEqual([]);

    const resolvedEmpty = await resolveProfileSubject(mockSupabase as any, profileId, "MBA131");
    expect(resolvedEmpty).toBeNull();

    // 2. Missing column 42703 falls back gracefully to default subjects
    profileFlagMissing = true;
    const fallbackDefaults = await loadProfileSubjectsOrDefaults(mockSupabase as any, profileId);
    expect(fallbackDefaults.customized).toBe(false);
    expect(fallbackDefaults.subjects.map((s) => s.code)).toEqual(["MBA131"]);
    profileFlagMissing = false;

    // 3. Reset aborts before deleting profile_subjects if getCachedSubjects() fails
    profileSubjectsRows = [
      {
        profile_id: profileId,
        code: "CUST99",
        short_name: "CUST",
        full_name: "Custom",
        trimester: 3,
        sort_order: 1,
        color_hex: "#60A5FA",
        split_up: null,
        is_archived: false,
      },
    ];
    clearSubjectsCache();
    subjectsQueryError = { message: "subjects lookup failed" };
    const { PUT: bulkPut, POST: createPost } = await import("@/app/api/subjects/route");
    const { PATCH: patchSubject } = await import("@/app/api/subjects/[subjectCode]/route");
    const token = signSessionToken(deviceId, TEST_SECRET);

    const abortedReset = await bulkPut(
      new Request("http://localhost/api/subjects", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ action: "reset" }),
      })
    );
    expect(abortedReset.status).toBe(500);
    expect(profileSubjectsRows).toHaveLength(1);
    expect(hasCustomSubjects).toBe(true);

    // 4. Successful reset deletes profile_subjects, sets has_custom_subjects=false, purges custom marks
    subjectsQueryError = null;
    const okReset = await bulkPut(
      new Request("http://localhost/api/subjects", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ action: "reset" }),
      })
    );
    expect(okReset.status).toBe(200);
    const resetJson = await okReset.json();
    expect(resetJson.subjects.map((s: any) => s.code)).toEqual(["MBA131"]);
    expect(hasCustomSubjects).toBe(false);
    expect(deletedCustomMarksCodes).toEqual(["CUST99"]);

    // 5. Post-write reload failure omits `subjects` instead of sending `subjects: []`
    profileSubjectsReloadErr = { message: "transient reload failure" };
    const createWithReloadErr = await createPost(
      new Request("http://localhost/api/subjects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({
          code: "MBA950",
          short_name: "M950",
          full_name: "Reload Test",
          trimester: 3,
          split_up: [
            { key: "cia1", label: "CIA 1", shortLabel: "CIA1", group: "internal", maxRaw: 40, weight: 40 },
            { key: "end_sem", label: "End", shortLabel: "END", group: "end", maxRaw: 60, weight: 60 },
          ],
        }),
      })
    );
    expect(createWithReloadErr.status).toBe(201);
    const createJson = await createWithReloadErr.json();
    expect(createJson.subject.code).toBe("MBA950");
    expect("subjects" in createJson).toBe(false);

    // 6. PATCH rename passes p_sort_order and p_is_archived atomically into rename_profile_subject
    profileSubjectsReloadErr = null;
    const renameRes = await patchSubject(
      new Request("http://localhost/api/subjects/MBA950", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `mba_device_session=${encodeURIComponent(token)}`,
        },
        body: JSON.stringify({ code: "MBA951", sort_order: 7, is_archived: true }),
      }),
      { params: Promise.resolve({ subjectCode: "MBA950" }) }
    );
    expect(renameRes.status).toBe(200);
    expect(renameRpcCalls[0]).toMatchObject({
      p_old_code: "MBA950",
      p_new_code: "MBA951",
      p_sort_order: 7,
      p_is_archived: true,
    });
  });

  it("caps streaming readJsonBody bytes before buffering full payload", async () => {
    const { readJsonBody, subjectSplitUpComponentSchema } = await import(
      "@/lib/server/validation"
    );

    let chunksPulled = 0;
    let streamCancelled = false;
    const encoder = new TextEncoder();
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled++;
        if (chunksPulled <= 10) {
          controller.enqueue(encoder.encode("x".repeat(4096)));
        } else {
          controller.close();
        }
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const streamReq = new Request("http://localhost/api/subjects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversizedStream,
      duplex: "half",
    } as RequestInit);

    const res = await readJsonBody(streamReq, { maxBytes: 10_000 });
    expect(res).toEqual({ ok: false, status: 413, error: "Payload too large" });
    expect(chunksPulled).toBeLessThan(10);
    expect(streamCancelled).toBe(true);

    // Reserves mcq1..mcq5 as parent component keys
    expect(
      subjectSplitUpComponentSchema.safeParse({
        key: "mcq1",
        label: "MCQ 1",
        shortLabel: "Q1",
        group: "internal",
        maxRaw: 15,
        weight: 15,
      }).success
    ).toBe(false);
  });

  it("hardens subItems direct-parent writes, rateLimit eviction, admin revocation in prod, TOTP persistence, and overview counts", async () => {
    // 1. Direct parent write does not override existing subItems or MCQ scores
    const { reconcileDynamicMarksPatch, reconcileMcqPatch } = await import(
      "@/lib/server/marksHelpers"
    );
    const customSplit = [
      {
        key: "lab_work",
        label: "Lab Work",
        shortLabel: "LAB",
        group: "internal" as const,
        maxRaw: 30,
        weight: 30,
        subItems: { count: 2, maxEach: 15, mode: "sum" as const, keyPrefix: "lab" },
      },
    ];
    expect(
      reconcileDynamicMarksPatch(
        customSplit,
        { lab_work: 5 },
        { custom_marks: { lab1: 10, lab2: 12, lab_work: 22 } }
      )
    ).toEqual({ ok: true, patch: { lab_work: 22 } });
    expect(
      reconcileMcqPatch("MBA134", { class_participation: 15 }, { mcq1: 10, mcq2: 5 })
    ).toEqual({ ok: true, patch: { class_participation: 3 } });

    // 2. checkMemoryRateLimit evicts oldest/expired keys without wiping all active keys
    const { checkMemoryRateLimit, clearMemoryRateLimits, isMemoryRateLimited } = await import(
      "@/lib/server/rateLimit"
    );
    clearMemoryRateLimits();
    checkMemoryRateLimit("hot-recent-key", 1, 300);
    for (let i = 0; i < 2050; i++) {
      checkMemoryRateLimit(`flood-${i}`, 5, 300);
    }
    // Re-checking hot key confirms active buckets weren't wiped with clear()
    checkMemoryRateLimit("flood-2049", 5, 300);
    expect(isMemoryRateLimited("flood-2049", 2)).toBe(true);

    // 3. isAdminTokenRevoked fails closed on 42P01/PGRST205 when NODE_ENV === "production"
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              gt: () => ({
                maybeSingle: async () => ({
                  data: null,
                  error: { code: "PGRST205", message: "schema cache miss" },
                }),
              }),
            }),
          }),
        }),
      }),
    }));
    const { isAdminTokenRevoked } = await import("@/lib/server/adminAuth");
    const prevNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      expect(await isAdminTokenRevoked("jti-prod-missing-table")).toBe(true);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }

    // 4. TOTP persists accepted step in rate_limits & verifyTotpCodeAsync blocks DB replay
    vi.resetModules();
    const rateLimitUpserts: any[] = [];
    const seenTotpKeys = new Set<string>();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: (table: string) => {
          if (table === "rate_limits") {
            return {
              upsert: async (row: any) => {
                rateLimitUpserts.push(row);
                return { error: null };
              },
            };
          }
          return {};
        },
        rpc: vi.fn(async (_fn: string, args: { p_key: string }) => {
          const alreadySeen = seenTotpKeys.has(args.p_key);
          seenTotpKeys.add(args.p_key);
          return {
            data: [{ allowed: !alreadySeen, remaining: alreadySeen ? 0 : 1, retry_after_seconds: alreadySeen ? 180 : 0 }],
            error: null,
          };
        }),
      }),
    }));
    const { clearTotpReplayCache, encodeBase32, generateTotpCode, verifyTotpCode, verifyTotpCodeAsync } =
      await import("@/lib/server/totp");
    clearTotpReplayCache();
    const secret = encodeBase32(Buffer.from("12345678901234567890", "utf8"));
    const now = 1_700_000_000_000;
    const code = generateTotpCode(secret, now)!;
    expect(verifyTotpCode(secret, code, { nowMs: now })).toBe(true);
    expect(rateLimitUpserts).toHaveLength(1);
    expect(rateLimitUpserts[0].key).toMatch(/^admin_totp_step:/);

    clearTotpReplayCache();
    const nextCode = generateTotpCode(secret, now + 30_000)!;
    expect(await verifyTotpCodeAsync(secret, nextCode, { nowMs: now + 30_000 })).toBe(true);
    // Simulate cold start clearing in-memory cache; DB rate_limits still blocks replay!
    clearTotpReplayCache();
    expect(await verifyTotpCodeAsync(secret, nextCode, { nowMs: now + 30_000 })).toBe(false);

    // 5. GET /api/admin/overview includes archived profile_subjects & exact support/security counts
    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: (table: string) => {
          if (table === "admin_revoked_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  gt: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
                }),
              }),
            };
          }
          if (table === "subjects") {
            return {
              select: () => ({
                order: async () => ({
                  data: [{ code: "MBA131", short_name: "A/C", full_name: "Accounting", sort_order: 1, trimester: 1 }],
                  error: null,
                }),
              }),
            };
          }
          if (table === "profiles" || table === "marks" || table === "extra_marks" || table === "devices") {
            return {
              select: () => ({
                order: () => ({
                  order: () => ({ range: async () => ({ data: [], error: null }) }),
                  range: async () => ({ data: [], error: null }),
                }),
              }),
            };
          }
          if (table === "profile_subjects") {
            return {
              select: () => ({
                order: () => ({
                  order: () => ({
                    order: () => ({
                      range: async () => ({
                        data: [
                          {
                            profile_id: "22222222-2222-4222-8222-222222222222",
                            code: "ARCH101",
                            short_name: "ARCH",
                            full_name: "Archived Subject",
                            trimester: 3,
                            sort_order: 1,
                            color_hex: null,
                            split_up: null,
                            is_archived: true,
                          },
                        ],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "security_events") {
            return {
              select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
                if (opts?.head) {
                  return Promise.resolve({ count: 250, error: null });
                }
                return {
                  order: () => ({
                    limit: async () => ({ data: [{ id: 1, event_type: "test", profile_id: null, device_id: null, ip_hash: null, metadata: {}, created_at: "2026-12-14T00:00:00Z" }], error: null }),
                  }),
                };
              },
            };
          }
          if (table === "support_queries") {
            return {
              select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
                if (opts?.head) {
                  const headPromise: any = Promise.resolve({ count: 240, error: null });
                  headPromise.in = async () => ({ count: 42, error: null });
                  headPromise.eq = async (_c: string, status: string) => ({
                    count: status === "open" ? 30 : status === "in_progress" ? 12 : 198,
                    error: null,
                  });
                  return headPromise;
                }
                return {
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                };
              },
            };
          }
          return {};
        },
      }),
    }));
    const { signAdminSessionToken } = await import("@/lib/server/adminAuth");
    const { clearMemoryRateLimits: clearRl4 } = await import("@/lib/server/rateLimit");
    clearRl4();
    const { GET: overviewGet } = await import("@/app/api/admin/overview/route");
    const adminToken = signAdminSessionToken("philip_admin");
    const overviewRes = await overviewGet(
      new Request("https://scoretracker-lyart.vercel.app/api/admin/overview", {
        headers: { cookie: `mba_admin_session=${encodeURIComponent(adminToken)}` },
      })
    );
    expect(overviewRes.status).toBe(200);
    const overviewJson = await overviewRes.json();
    expect(
      overviewJson.profileSubjects["22222222-2222-4222-8222-222222222222"]
    ).toHaveLength(1);
    expect(
      overviewJson.profileSubjects["22222222-2222-4222-8222-222222222222"][0].is_archived
    ).toBe(true);
    expect(overviewJson.openSupportCount).toBe(42);
    expect(overviewJson.supportStats).toEqual({
      open: 30,
      in_progress: 12,
      resolved: 198,
      total: 240,
      truncated: true,
    });
    expect(overviewJson.securityEventsTotal).toBe(250);

    // 6. getStaticSubjects does not cache empty [] on error/empty result
    vi.resetModules();
    const { getStaticSubjects, clearSubjectsCache: clearSubCache2 } = await import(
      "@/lib/server/subjectsCache"
    );
    clearSubCache2();
    let staticFetchCall = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        staticFetchCall++;
        if (staticFetchCall === 1) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify([
            { code: "MBA131", short_name: "A/C", full_name: "Accounting", sort_order: 1, trimester: 1 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );
    try {
      expect(await getStaticSubjects()).toEqual([]);
      const secondStatic = await getStaticSubjects();
      expect(secondStatic).toHaveLength(1);
      expect(secondStatic[0].code).toBe("MBA131");
      expect(staticFetchCall).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("wave 5/6 architecture, crypto & RPC regression invariants", () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock("@/lib/server/supabaseAdmin");
    process.env = {
      ...prevEnv,
      NODE_ENV: "test",
      SESSION_SIGNING_SECRET: TEST_SECRET,
      RECOVERY_KEY_PEPPER: "fedcba9876543210fedcba9876543210fedcba9876543210",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key-1234567890",
      ADMIN_USERNAME: "philip_admin",
    };
  });

  afterEach(() => {
    process.env = { ...prevEnv };
    vi.doUnmock("@/lib/server/supabaseAdmin");
    vi.unstubAllGlobals();
  });

  it("invalidates pre-rotation session cookies issued before claimed_at when sv claim is absent", async () => {
    const { verifyCookiePayloadAgainstDevice, SESSION_MAX_AGE } = await import("@/lib/server/auth");
    const claimedMs = Date.UTC(2026, 11, 15, 12, 0, 0);
    const claimedAt = new Date(claimedMs).toISOString();
    const claimedSec = Math.floor(claimedMs / 1000);

    const device = {
      device_id: "550e8400-e29b-41d4-a716-446655440000",
      profile_id: "11111111-1111-4111-8111-111111111111",
      secret_hash: "a".repeat(64),
      revoked_at: null,
      claimed_at: claimedAt,
      last_seen_at: claimedAt,
    };

    // Cookie issued 1 hour BEFORE claimed_at without `sv` -> rejected
    const preClaimRes = verifyCookiePayloadAgainstDevice(
      { deviceId: device.device_id, exp: claimedSec - 3600 + SESSION_MAX_AGE },
      device
    );
    expect(preClaimRes).toBeNull();

    // Cookie issued AFTER claimed_at with valid `sv` -> accepted cleanly
    const postClaimValid = verifyCookiePayloadAgainstDevice(
      {
        deviceId: device.device_id,
        exp: claimedSec + SESSION_MAX_AGE,
        sv: device.secret_hash.slice(0, 16),
      },
      device
    );
    expect(postClaimValid).not.toBeNull();
    expect(postClaimValid!.needsCookieRefresh).toBe(false);

    // Revoked device -> always rejected
    const revokedRes = verifyCookiePayloadAgainstDevice(
      {
        deviceId: device.device_id,
        exp: claimedSec + SESSION_MAX_AGE,
        sv: device.secret_hash.slice(0, 16),
      },
      { ...device, revoked_at: claimedAt }
    );
    expect(revokedRes).toBeNull();
  });

  it("fails closed on TOTP replay DB error in production and burns previous step", async () => {
    const base32 = "JBSWY3DPEHPK3PXP";
    const nowMs = 1_700_000_000_000;
    const step = Math.floor(nowMs / 1000 / 30);

    const rpcMock = vi.fn(async (): Promise<any> => ({ data: null, error: { message: "db unreachable" } }));
    const upsertMock = vi.fn(async () => ({ error: null }));
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      isSupabaseConfigured: () => true,
      getSupabaseAdmin: () => ({
        rpc: rpcMock,
        from: () => ({ upsert: upsertMock }),
      }),
    }));

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    const { generateTotpCode, verifyTotpCodeAsync, clearTotpReplayCache } = await import(
      "@/lib/server/totp"
    );
    clearTotpReplayCache();

    const code = generateTotpCode(base32, nowMs)!;
    const failClosedResult = await verifyTotpCodeAsync(base32, code, { nowMs });
    expect(failClosedResult).toBe(false);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(upsertMock).not.toHaveBeenCalled();

    // Succeeding RPC marks accepted AND burns step - 1
    clearTotpReplayCache();
    rpcMock.mockImplementation(async () => ({ data: [{ allowed: true }], error: null }));
    const okResult = await verifyTotpCodeAsync(base32, code, { nowMs });
    expect(okResult).toBe(true);
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(upsertMock).toHaveBeenCalledTimes(1);
    expect(String((upsertMock.mock.calls[0] as any[])[0]?.key)).toMatch(
      new RegExp(`^admin_totp_step:[0-9a-f]+:${step - 1}$`)
    );
  });

  it("rejects excessive JSON nesting depth, reserved subItems keys, and empty profile updates", async () => {
    const {
      readJsonBody,
      subjectSplitUpComponentSchema,
      profileUpdateSchema,
      adminProfilePatchSchema,
    } = await import("@/lib/server/validation");

    // 25 levels deep exceeds maxDepth=20
    let deep: Record<string, unknown> = { a: 1 };
    for (let i = 0; i < 25; i++) {
      deep = { nested: deep };
    }

    const deepReq = new Request("http://localhost/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(deep),
    });
    expect(await readJsonBody(deepReq)).toEqual({
      ok: false,
      status: 400,
      error: "Invalid JSON keys",
    });

    // subItems.keys cannot claim legacy top-level columns like "cia1" or "end_sem"
    const badComp = subjectSplitUpComponentSchema.safeParse({
      key: "project",
      label: "Project",
      shortLabel: "PRJ",
      group: "internal",
      maxRaw: 20,
      weight: 20,
      subItems: {
        count: 2,
        maxEach: 10,
        mode: "sum",
        keys: ["cia1", "proj_2"],
      },
    });
    expect(badComp.success).toBe(false);

    // Empty PATCH payloads are rejected by schema
    expect(profileUpdateSchema.safeParse({}).success).toBe(false);
    expect(adminProfilePatchSchema.safeParse({}).success).toBe(false);
  });

  it("uses save_device_mark atomic RPC cleanly and rotates device_id on redeem_sync_code RPC", async () => {
    const upsertSpy = vi.fn(async () => ({ error: null }));
    const rpcSpy = vi.fn(async (fnName: string): Promise<any> => {
      if (fnName === "save_device_mark") {
        return {
          data: [
            {
              subject_code: "MBA131",
              cia1: 12,
              cia2: 18,
              custom_marks: { quiz1: 9 },
              updated_at: "2026-12-15T00:00:00Z",
            },
          ],
          error: null,
        };
      }
      if (fnName === "redeem_sync_code") {
        return {
          data: [
            {
              redeemed: true,
              profile_id: "33333333-3333-4333-8333-333333333333",
              device_id: "44444444-4444-4444-8444-444444444444",
            },
          ],
          error: null,
        };
      }
      return { data: [{ allowed: true }], error: null };
    });

    const mockSupabase: any = {
      rpc: rpcSpy,
      from: (table: string) => {
        if (table === "marks") {
          return {
            upsert: upsertSpy,
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  device_id: "11111111-1111-4111-8111-111111111111",
                  profile_id: "22222222-2222-4222-8222-222222222222",
                  secret_hash: null,
                  revoked_at: null,
                  claimed_at: null,
                  last_seen_at: null,
                },
                error: null,
              }),
              single: async () => ({ data: null, error: null }),
            }),
          }),
          insert: async () => ({ error: null }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      },
    };

    const { saveMarksPatchAtomic } = await import("@/lib/server/marksHelpers");
    const { getDefaultSplitUp } = await import("@/lib/grading");

    const rpcResult = await saveMarksPatchAtomic(
      mockSupabase,
      "22222222-2222-4222-8222-222222222222",
      "MBA131",
      getDefaultSplitUp("MBA131"),
      { cia1: 12, custom_marks: { quiz1: 9 } },
      null,
      "2026-12-15T00:00:00Z"
    );
    expect(rpcResult.error).toBeNull();
    expect(rpcResult.row?.cia2).toBe(18);
    expect(upsertSpy).not.toHaveBeenCalled();

    // Verify fallback path triggers when both atomic RPCs report missing function (42883)
    const missingChecked = async () => ({
      data: null,
      error: { code: "42883", message: "function public.save_device_mark_checked does not exist" } as any,
    });
    const missingLegacy = async () => ({
      data: null,
      error: { code: "42883", message: "function public.save_device_mark does not exist" } as any,
    });
    rpcSpy.mockImplementationOnce(missingChecked).mockImplementationOnce(missingLegacy);
    const fallbackResult = await saveMarksPatchAtomic(
      mockSupabase,
      "22222222-2222-4222-8222-222222222222",
      "MBA131",
      getDefaultSplitUp("MBA131"),
      { cia1: 14 },
      null,
      "2026-12-15T00:01:00Z"
    );
    expect(fallbackResult.error).toBeNull();
    expect(upsertSpy).toHaveBeenCalledTimes(1);

    // Verify /api/sync/redeem returns fresh rotated deviceId & cookie bound to that deviceId
    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      isSupabaseConfigured: () => true,
      getSupabaseAdmin: () => mockSupabase,
    }));
    const { signSessionToken } = await import("@/lib/server/crypto");
    const { POST: redeemPost } = await import("@/app/api/sync/redeem/route");
    const oldCookie = signSessionToken("11111111-1111-4111-8111-111111111111", TEST_SECRET);
    const redeemRes = await redeemPost(
      new Request("https://scoretracker-lyart.vercel.app/api/sync/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://scoretracker-lyart.vercel.app",
          cookie: `mba_device_session=${encodeURIComponent(oldCookie)}`,
        },
        body: JSON.stringify({ code: "123456" }),
      })
    );
    expect(redeemRes.status).toBe(200);
    const redeemJson = await redeemRes.json();
    expect(redeemJson.deviceId).toBe("44444444-4444-4444-8444-444444444444");
    expect(redeemJson.profileId).toBe("33333333-3333-4333-8333-333333333333");
    const setCookieHeader = redeemRes.headers.get("set-cookie") ?? "";
    const parsedCookie = parseCookieHeader(setCookieHeader, "mba_device_session");
    expect(verifySessionToken(parsedCookie, TEST_SECRET)?.deviceId).toBe(
      "44444444-4444-4444-8444-444444444444"
    );
  });

  it("enforces Wave 1/6 migration and encrypted backup workflow invariants", () => {
    const mig16 = fs.readFileSync(
      path.join(process.cwd(), "supabase", "migrations", "20261216_atomic_rpcs_and_hardening.sql"),
      "utf8"
    );
    const mig17 = fs.readFileSync(
      path.join(process.cwd(), "supabase", "migrations", "20261217_indexes_concurrently.sql"),
      "utf8"
    );
    expect(mig16).not.toMatch(/\bCREATE\s+(?:OR\s+REPLACE\s+)?VIEW\b/i);
    expect(mig16).not.toMatch(/\b(?:USING|WITH\s+CHECK)\s*\(\s*true\s*\)/i);
    expect(mig17).not.toMatch(/\bBEGIN\b/i);
    expect(mig17).toMatch(/CREATE UNIQUE INDEX CONCURRENTLY/i);

    const backupYml = fs.readFileSync(
      path.join(process.cwd(), ".github", "workflows", "supabase-backup.yml"),
      "utf8"
    );
    expect(backupYml).toContain("BACKUP_PASSPHRASE");
    expect(backupYml).toContain("${{ env.ENC_FILE }}");
    expect(backupYml).toContain("${{ env.HMAC_FILE }}");
    expect(backupYml).toContain("if: github.ref == 'refs/heads/main'");
    expect(backupYml).not.toContain("workflow_dispatch");
    expect(backupYml).not.toContain("unencrypted custom dump");
    expect(backupYml).toMatch(/actions\/upload-artifact@[0-9a-f]{40}/);

    const mig18 = fs.readFileSync(
      path.join(process.cwd(), "supabase", "migrations", "20261218_security_hardening_pack.sql"),
      "utf8"
    );
    expect(mig18).toContain("recovery_pin_failed_attempts");
    expect(mig18).toContain("record_recovery_pin_failure");
    expect(mig18).toContain("FOR UPDATE");
    expect(mig18).toContain("delete_profile_subject");
    expect(mig18).toContain("update_profile_safe");
  });

  it("enforces strict per-request nonce CSP without 'unsafe-inline' in script-src", async () => {
    const { NextRequest } = await import("next/server");
    const { buildCspHeader, config: mwConfig, middleware } = await import("@/middleware");

    const prodCsp = buildCspHeader("test-nonce-123", false);
    expect(prodCsp).toContain("script-src 'self' 'nonce-test-nonce-123' 'strict-dynamic'");
    expect(prodCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(prodCsp).not.toMatch(/script-src[^;]*'unsafe-eval'/);
    expect(prodCsp).toContain("upgrade-insecure-requests");

    const devCsp = buildCspHeader("test-nonce-123", true);
    expect(devCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(devCsp).toMatch(/script-src[^;]*'unsafe-eval'/);

    const res1 = middleware(new NextRequest("https://scoretracker-lyart.vercel.app/"));
    const res2 = middleware(new NextRequest("https://scoretracker-lyart.vercel.app/subjects"));
    const csp1 = res1.headers.get("Content-Security-Policy") ?? "";
    const csp2 = res2.headers.get("Content-Security-Policy") ?? "";
    const nonce1 = csp1.match(/'nonce-([^']+)'/)?.[1];
    const nonce2 = csp2.match(/'nonce-([^']+)'/)?.[1];

    expect(nonce1).toBeTruthy();
    expect(nonce2).toBeTruthy();
    expect(nonce1).not.toBe(nonce2);
    expect(csp1).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(res1.headers.get("x-middleware-request-x-nonce")).toBe(nonce1);
    expect(res1.headers.get("x-middleware-request-content-security-policy")).toBe(csp1);
    expect(mwConfig.matcher).toHaveLength(1);

    // Ensure next.config.js does not reintroduce 'unsafe-inline' or duplicate page CSP
    const nextConfigModule = require(path.join(process.cwd(), "next.config.js"));
    const headerRules = await nextConfigModule.headers();
    const catchAllRule = headerRules.find((r: { source: string }) => r.source === "/:path*");
    expect(
      catchAllRule?.headers?.some(
        (h: { key: string }) => h.key.toLowerCase() === "content-security-policy"
      )
    ).toBe(false);

    for (const rule of headerRules) {
      for (const h of rule.headers ?? []) {
        if (h.key.toLowerCase() === "content-security-policy") {
          expect(h.value).not.toMatch(/script-src[^;]*'unsafe-inline'/);
        }
      }
    }

    const statusMarkSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "reactbits", "StatusMark.tsx"),
      "utf8"
    );
    expect(statusMarkSrc).not.toContain("<style>");

    // Firebase CSP mode keeps strict nonced script-src and only widens connect-src / frame-src
    const fbProdCsp = buildCspHeader("test-nonce-123", false, {
      enabled: true,
      projectId: "mba-grade-tracker-test",
      authDomain: "scoretracker-lyart.vercel.app",
    });
    expect(fbProdCsp).toContain("script-src 'self' 'nonce-test-nonce-123' 'strict-dynamic'");
    expect(fbProdCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(fbProdCsp).toContain("connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://apis.google.com");
    expect(fbProdCsp).toContain("frame-src 'self'");
    expect(fbProdCsp).not.toContain("firebaseapp.com");

    // Disabled Firebase keeps exact minimal surface
    const minCsp = buildCspHeader("test-nonce-123", false, null);
    expect(minCsp).toContain("connect-src 'self';");
    expect(minCsp).toContain("frame-src 'none';");

    // Middleware matcher excludes /__/auth/* Firebase proxy routes
    expect(mwConfig.matcher[0]).toContain("__/auth/");
  });

  it("enforces server-peppered PIN hashing, silent legacy rehash, and persistent PIN failure budget", async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;
    process.env.PIN_HASH_PEPPER = "pppppppppppppppppppppppppppppppppppppppp";

    try {
      const {
        hashRecoveryPinPepperedAsync,
        hashSecretScrypt,
        isPepperedPinHash,
        verifyRecoveryPinAsync,
      } = await import("@/lib/server/crypto");

      const peppered = await hashRecoveryPinPepperedAsync("4829");
      expect(isPepperedPinHash(peppered)).toBe(true);
      expect(peppered.startsWith("scryptp:16384$8$1:")).toBe(true);
      expect(await verifyRecoveryPinAsync("4829", peppered)).toBe(true);
      expect(await verifyRecoveryPinAsync("4829", peppered, "wrong-pepper-00000000000000000000000")).toBe(false);

      // Legacy unpeppered PIN hash still verifies cleanly
      const legacyPin = hashSecretScrypt("4829");
      expect(isPepperedPinHash(legacyPin)).toBe(false);
      expect(await verifyRecoveryPinAsync("4829", legacyPin)).toBe(true);

      // Simulate silent upgrade on /api/recover + failure budget enforcement
      const profileId = "99999999-9999-4999-8999-999999999921";
      let storedHash = legacyPin;
      let failedAttempts = 0;
      let lockedAt: string | null = null;
      const failureRpcCalls: unknown[] = [];

      const mockSupabase = {
        rpc: vi.fn(async (fnName: string, args: any) => {
          if (fnName === "consume_rate_limit") {
            return { data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null };
          }
          if (fnName === "find_recovery_pin_candidates") {
            return {
              data: [
                {
                  id: profileId,
                  name: "Student A",
                  reg_no: "2410599",
                  recovery_pin_hash: storedHash,
                  recovery_pin_failed_attempts: failedAttempts,
                  recovery_pin_locked_at: lockedAt,
                },
              ],
              error: null,
            };
          }
          if (fnName === "record_recovery_pin_failure") {
            failureRpcCalls.push(args);
            failedAttempts += 1;
            if (failedAttempts >= 25) lockedAt = new Date().toISOString();
            return { data: [{ profile_id: profileId, failed_attempts: failedAttempts, locked: Boolean(lockedAt) }], error: null };
          }
          if (fnName === "reset_recovery_pin_failures") {
            failedAttempts = 0;
            lockedAt = null;
            return { data: null, error: null };
          }
          return { data: null, error: null };
        }),
        from: vi.fn((table: string) => {
          if (table === "profiles") {
            return {
              update: (patch: Record<string, unknown>) => ({
                eq: async () => {
                  if (typeof patch.recovery_pin_hash === "string") {
                    storedHash = patch.recovery_pin_hash;
                  }
                  if (patch.recovery_pin_failed_attempts === 0) failedAttempts = 0;
                  if (patch.recovery_pin_locked_at === null) lockedAt = null;
                  return { error: null };
                },
              }),
            };
          }
          if (table === "devices") {
            return { insert: async () => ({ error: null }) };
          }
          if (table === "security_events") {
            return { insert: async () => ({ error: null }) };
          }
          return {};
        }),
      };

      vi.doMock("@/lib/server/supabaseAdmin", () => ({
        getSupabaseAdmin: () => mockSupabase,
      }));

      const { POST: recoverPost } = await import("@/app/api/recover/route");

      // Wrong PIN increments cumulative failure counter and returns 401
      const wrongRes = await recoverPost(
        new Request("https://scoretracker-lyart.vercel.app/api/recover", {
          method: "POST",
          headers: { "Content-Type": "application/json", origin: "https://scoretracker-lyart.vercel.app" },
          body: JSON.stringify({ mode: "pin", regNo: "2410599", pin: "0000" }),
        })
      );
      expect(wrongRes.status).toBe(401);
      expect(failureRpcCalls).toHaveLength(1);
      expect(failedAttempts).toBe(1);

      // Correct legacy PIN succeeds, resets counter, and silently upgrades hash to scryptp:
      const okRes = await recoverPost(
        new Request("https://scoretracker-lyart.vercel.app/api/recover", {
          method: "POST",
          headers: { "Content-Type": "application/json", origin: "https://scoretracker-lyart.vercel.app" },
          body: JSON.stringify({ mode: "pin", regNo: "2410599", pin: "4829" }),
        })
      );
      expect(okRes.status).toBe(200);
      expect(isPepperedPinHash(storedHash)).toBe(true);
      expect(failedAttempts).toBe(0);

      // Once failure budget is exhausted (25), even correct PIN fails closed with generic 401
      failedAttempts = 25;
      lockedAt = new Date().toISOString();
      const lockedRes = await recoverPost(
        new Request("https://scoretracker-lyart.vercel.app/api/recover", {
          method: "POST",
          headers: { "Content-Type": "application/json", origin: "https://scoretracker-lyart.vercel.app" },
          body: JSON.stringify({ mode: "pin", regNo: "2410599", pin: "4829" }),
        })
      );
      expect(lockedRes.status).toBe(401);
      expect((await lockedRes.json()).error).toBe("Invalid recovery credentials");
    } finally {
      delete process.env.PIN_HASH_PEPPER;
    }
  });

  it("enforces DoS node/key bounds, atomic revocation rollback, and strict token/CSRF checks", async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.SESSION_SIGNING_SECRET = TEST_SECRET;

    const { readJsonBody } = await import("@/lib/server/validation");
    const wideObj: Record<string, number> = {};
    for (let i = 0; i < 150; i++) wideObj[`k${i}`] = i;
    const wideRes = await readJsonBody(
      new Request("https://scoretracker-lyart.vercel.app/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(wideObj),
      })
    );
    expect(wideRes).toEqual({ ok: false, status: 400, error: "Invalid JSON keys" });

    // /api/csp-report rejects missing Content-Type (415) and oversized/deep payloads
    const { POST: cspPost } = await import("@/app/api/csp-report/route");
    const noCtCsp = await cspPost(
      new Request("https://scoretracker-lyart.vercel.app/api/csp-report", {
        method: "POST",
        body: JSON.stringify({}),
      })
    );
    expect(noCtCsp.status).toBe(415);

    let deepCsp: Record<string, unknown> = { a: 1 };
    for (let i = 0; i < 12; i++) deepCsp = { x: deepCsp };
    const deepCspRes = await cspPost(
      new Request("https://scoretracker-lyart.vercel.app/api/csp-report", {
        method: "POST",
        headers: { "Content-Type": "application/csp-report" },
        body: JSON.stringify(deepCsp),
      })
    );
    expect(deepCspRes.status).toBe(400);

    // Bodyless mutating routes reject form-encoded CSRF payloads (415)
    const { POST: resetPost } = await import("@/app/api/session/reset/route");
    const formResetRes = await resetPost(
      new Request("https://scoretracker-lyart.vercel.app/api/session/reset", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          origin: "https://scoretracker-lyart.vercel.app",
        },
        body: "x=1",
      })
    );
    expect(formResetRes.status).toBe(415);

    // Admin token without jti or with future iat is rejected
    const { hmacHex } = await import("@/lib/server/crypto");
    const { verifyAdminSessionToken } = await import("@/lib/server/adminAuth");
    const adminEnv = {
      adminUsername: "philip_admin",
      adminPasswordHash: "scrypt:2048$8$1:0000:0000",
      sessionSecret: TEST_SECRET,
    };
    const noJtiEncoded = Buffer.from(
      JSON.stringify({
        sub: "admin",
        u: "philip_admin",
        v: crypto
          .createHash("sha256")
          .update(`${adminEnv.adminUsername}\0${adminEnv.adminPasswordHash}`)
          .digest("hex")
          .slice(0, 16),
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
      "utf8"
    ).toString("base64url");
    const forgedNoJti = `${noJtiEncoded}.${hmacHex(noJtiEncoded, "admin_session", TEST_SECRET)}`;
    expect(verifyAdminSessionToken(forgedNoJti, adminEnv)).toBeNull();

    // Sync redeem fallback rolls back sync code if device was concurrently revoked
    const devId = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
    const profA = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
    const profB = "cccccccc-3333-4333-8333-cccccccccccc";
    const rolledBackCodes: string[] = [];

    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        rpc: vi.fn(async (fnName: string) => {
          if (fnName === "consume_rate_limit") {
            return { data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null };
          }
          return { data: null, error: { code: "42883", message: "function missing" } };
        }),
        from: vi.fn((table: string) => {
          if (table === "devices") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { device_id: devId, profile_id: profA, revoked_at: null },
                    error: null,
                  }),
                }),
              }),
              update: () => ({
                eq: () => ({
                  is: () => ({
                    select: () => ({
                      maybeSingle: async () => ({ data: null, error: null }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "sync_codes") {
            return {
              update: (patch: Record<string, unknown>) => {
                if (patch.used_at === null) {
                  return {
                    eq: (_col: string, val: string) => ({
                      eq: async () => {
                        rolledBackCodes.push(val);
                        return { error: null };
                      },
                    }),
                  };
                }
                return {
                  eq: () => ({
                    is: () => ({
                      gt: () => ({
                        select: () => ({
                          maybeSingle: async () => ({
                            data: { code: "123456", profile_id: profB },
                            error: null,
                          }),
                        }),
                      }),
                    }),
                  }),
                };
              },
            };
          }
          return {};
        }),
      }),
    }));

    const { signSessionToken } = await import("@/lib/server/crypto");
    const { POST: redeemPost } = await import("@/app/api/sync/redeem/route");
    const tok = signSessionToken(devId, TEST_SECRET);
    const revRedeemRes = await redeemPost(
      new Request("https://scoretracker-lyart.vercel.app/api/sync/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://scoretracker-lyart.vercel.app",
          cookie: `mba_device_session=${encodeURIComponent(tok)}`,
        },
        body: JSON.stringify({ code: "123456" }),
      })
    );
    expect(revRedeemRes.status).toBe(403);
    expect(rolledBackCodes).toHaveLength(1);
  });
});

describe("comprehensive security audit regressions", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/server/rateLimit");
    vi.doUnmock("@/lib/server/supabaseAdmin");
    vi.doUnmock("next/headers");
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("scrubs secrets, DSNs, JWTs, ANSI sequences, and prototype keys in logger & audit", async () => {
    const { sanitizeLogContext } = await import("@/lib/server/logger");
    const dirty = JSON.parse(
      '{"__proto__":{"polluted":true},"code":"23505","password":"p@ss","dsn":"postgresql://postgres:supersecret@db.host.internal:5432/postgres","auth":"Bearer tok_1234567890abcdef","jwt":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123456","msg":"\\u001b[31malert\\u001b[0m\\u202ehi\\nline2","resend":"re_1234567890secret"}'
    ) as Record<string, unknown>;

    const cleaned = sanitizeLogContext(dirty);
    expect(Object.prototype.hasOwnProperty.call(cleaned, "__proto__")).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(cleaned.code).toBe("23505");
    expect(cleaned.password).toBe("[REDACTED]");
    expect(String(cleaned.dsn)).not.toContain("supersecret");
    expect(String(cleaned.dsn)).toContain("postgres://[REDACTED]");
    expect(String(cleaned.auth)).toBe("Bearer [REDACTED]");
    expect(String(cleaned.jwt)).toBe("jwt.[REDACTED]");
    expect(String(cleaned.resend)).toBe("re_[REDACTED]");
    expect(String(cleaned.msg)).not.toContain("\u001b");
    expect(String(cleaned.msg)).not.toContain("\u202e");
    expect(String(cleaned.msg)).not.toContain("\n");

    const insertedRows: Array<Record<string, unknown>> = [];
    vi.resetModules();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: () => ({
          insert: async (row: Record<string, unknown>) => {
            insertedRows.push(row);
            return { error: null };
          },
        }),
      }),
    }));

    const { logSecurityEvent } = await import("@/lib/server/audit");
    await logSecurityEvent({
      eventType: "x".repeat(80),
      metadata: {
        token: "secret-tok",
        detail: "Bearer abcdef1234567890",
      },
    });
    const wideMetadata: Record<string, unknown> = {};
    for (let i = 0; i < 12; i += 1) {
      wideMetadata[`field_${i}`] = "a".repeat(450);
    }
    await logSecurityEvent({
      eventType: "oversized_event",
      metadata: wideMetadata,
    });

    expect(insertedRows).toHaveLength(2);
    expect(String(insertedRows[0].event_type)).toHaveLength(64);
    expect(insertedRows[0].metadata).toEqual({
      token: "[REDACTED]",
      detail: "Bearer [REDACTED]",
    });
    expect((insertedRows[1].metadata as Record<string, unknown>).truncated).toBe(true);
  });

  it("supports zero-downtime SESSION_SIGNING_SECRET_PREVIOUS rotation and high-cost dummy PIN timing", async () => {
    const oldSecret = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const newSecret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key-0123456789abcdef");
    vi.stubEnv("SESSION_SIGNING_SECRET", newSecret);
    vi.stubEnv("SESSION_SIGNING_SECRET_PREVIOUS", oldSecret);
    vi.stubEnv("ADMIN_USERNAME", "rootadmin");
    vi.stubEnv("ADMIN_PASSWORD_HASH", "scrypt:16384$8$1:00:00");
    vi.resetModules();

    const {
      DUMMY_PEPPERED_PIN_SCRYPT_HASH,
      signSessionToken,
      verifyRecoveryPinAsync,
      verifySessionTokenWithKeyStatus,
    } = await import("@/lib/server/crypto");
    const { getAdminEnv } = await import("@/lib/server/env");

    expect(DUMMY_PEPPERED_PIN_SCRYPT_HASH.startsWith("scryptp:16384$8$1:")).toBe(true);
    expect(await verifyRecoveryPinAsync("1234", DUMMY_PEPPERED_PIN_SCRYPT_HASH)).toBe(false);

    const deviceId = "550e8400-e29b-41d4-a716-446655440000";
    const oldToken = signSessionToken(deviceId, oldSecret);
    const currentToken = signSessionToken(deviceId, newSecret);
    const unknownToken = signSessionToken(deviceId, "cccccccccccccccccccccccccccccccccccccccccccc");

    const fromOld = verifySessionTokenWithKeyStatus(oldToken);
    expect(fromOld?.payload?.deviceId).toBe(deviceId);
    expect(fromOld?.rotated).toBe(true);

    const fromCurrent = verifySessionTokenWithKeyStatus(currentToken);
    expect(fromCurrent?.payload?.deviceId).toBe(deviceId);
    expect(fromCurrent?.rotated).toBe(false);

    const fromUnknown = verifySessionTokenWithKeyStatus(unknownToken);
    expect(fromUnknown).toBeNull();

    const adminEnv = getAdminEnv();
    expect(adminEnv?.previousSessionSecrets).toEqual([oldSecret]);
  });

  it("binds admin session tokens to TOTP state and blocks in-memory revoked tokens on SSR", async () => {
    const adminSecret = "dddddddddddddddddddddddddddddddddddddddddddd";
    const cookieJar = new Map<string, string>();

    vi.stubEnv("ADMIN_USERNAME", "secadmin");
    vi.stubEnv("ADMIN_PASSWORD_HASH", "scrypt:16384$8$1:11:22");
    vi.stubEnv("SESSION_SIGNING_SECRET", adminSecret);
    vi.stubEnv("ADMIN_TOTP_SECRET", "JBSWY3DPEHPK3PXP");
    vi.resetModules();

    vi.doMock("next/headers", () => ({
      cookies: async () => ({
        get: (name: string) =>
          cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined,
        getAll: () =>
          Array.from(cookieJar.entries()).map(([name, value]) => ({ name, value })),
      }),
    }));
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        from: () => ({
          upsert: async () => ({ error: new Error("db unreachable") }),
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: new Error("db unreachable") }),
            }),
          }),
        }),
      }),
    }));

    const adminAuth = await import("@/lib/server/adminAuth");
    const envWithTotp = {
      adminUsername: "secadmin",
      adminPasswordHash: "scrypt:16384$8$1:11:22",
      sessionSecret: adminSecret,
      adminTotpSecret: "JBSWY3DPEHPK3PXP",
    };
    const envWithRotatedTotp = {
      ...envWithTotp,
      adminTotpSecret: "MFRGGZDFMZTWQ2LK",
    };

    const token = adminAuth.signAdminSessionToken("secadmin", envWithTotp);
    const verified = adminAuth.verifyAdminSessionToken(token, envWithTotp);
    expect(verified).not.toBeNull();
    expect(verified?.mfa).toBe(true);
    // Rotating TOTP secret invalidates prior admin tokens immediately
    expect(adminAuth.verifyAdminSessionToken(token, envWithRotatedTotp)).toBeNull();

    // Even when DB is down during logout/revocation, SSR session check obeys revokedJtiMemory
    cookieJar.set(adminAuth.ADMIN_SESSION_COOKIE_NAME, token);
    expect(await adminAuth.getAdminSessionFromCookiesAsync()).not.toBeNull();
    if (verified?.jti) {
      await adminAuth.revokeAdminToken(verified.jti, verified.exp);
    }
    expect(await adminAuth.getAdminSessionFromCookiesAsync()).toBeNull();
  });

  it("awaits backward-drift TOTP replay burn before returning", async () => {
    vi.resetModules();
    const burnedKeys = new Set<string>();
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => ({
        rpc: vi.fn(async (_fnName: string, params: { p_key?: string }) => {
          await new Promise((r) => setTimeout(r, 5));
          const k = String(params?.p_key ?? "");
          if (burnedKeys.has(k)) {
            return {
              data: [{ allowed: false, remaining: 0, retry_after_seconds: 60 }],
              error: null,
            };
          }
          burnedKeys.add(k);
          return {
            data: [{ allowed: true, remaining: 0, retry_after_seconds: 0 }],
            error: null,
          };
        }),
      }),
    }));

    const { clearTotpReplayCache, generateTotpCode, verifyTotpCodeAsync } = await import(
      "@/lib/server/totp"
    );
    clearTotpReplayCache();

    const secret = "JBSWY3DPEHPK3PXP";
    const nowMs = 1_760_000_000_000;
    const prevStepCode = generateTotpCode(secret, nowMs - 30_000);
    const currentStepCode = generateTotpCode(secret, nowMs);
    expect(prevStepCode).toBeTruthy();
    expect(currentStepCode).toBeTruthy();

    // Verify current step: awaits burning current step AND backward drift step - 1
    expect(
      await verifyTotpCodeAsync(secret, currentStepCode!, { nowMs, windowSteps: 1 })
    ).toBe(true);
    // Replaying exact step or backward-drift step is rejected immediately after resolution
    expect(
      await verifyTotpCodeAsync(secret, currentStepCode!, { nowMs, windowSteps: 1 })
    ).toBe(false);
    expect(
      await verifyTotpCodeAsync(secret, prevStepCode!, { nowMs, windowSteps: 1 })
    ).toBe(false);
  });

  it("fails closed on dashboardLoader RPC error and enforces DB rate limit on invalid header probes", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key-0123456789abcdef");
    vi.stubEnv("SESSION_SIGNING_SECRET", TEST_SECRET);
    vi.resetModules();

    const rateLimitKeys: string[] = [];
    vi.doMock("@/lib/server/rateLimit", () => ({
      checkRateLimit: vi.fn(async (key: string) => {
        rateLimitKeys.push(key);
        return { allowed: true, remaining: 5, retryAfterSeconds: 0 };
      }),
      checkMemoryRateLimit: vi.fn(() => ({
        allowed: true,
        remaining: 5,
        retryAfterSeconds: 0,
      })),
      isMemoryRateLimited: vi.fn(() => false),
    }));

    const mockSupabase = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "XX000", message: "internal db error" },
      })),
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { code: "XX000", message: "db error" },
            }),
          }),
        }),
      })),
    };
    vi.doMock("@/lib/server/supabaseAdmin", () => ({
      getSupabaseAdmin: () => mockSupabase,
    }));

    const { authenticateAndLoadDashboard } = await import("@/lib/server/dashboardLoader");
    const req = new Request("https://scoretracker-lyart.vercel.app/api/dashboard", {
      headers: {
        "x-device-id": "550e8400-e29b-41d4-a716-446655440000",
        "x-device-secret": "bad-secret-value-for-probe-test",
        "x-forwarded-for": "203.0.113.77",
      },
    });

    const result = await authenticateAndLoadDashboard(
      mockSupabase as unknown as Parameters<typeof authenticateAndLoadDashboard>[0],
      req
    );
    expect(result.authenticated).toBe(false);
    expect(rateLimitKeys.some((k) => k.startsWith("header_auth_fail:"))).toBe(true);
  });

  it("rejects spoofed X-Forwarded-Host origins and respects ALLOWED_ORIGINS allowlist", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://scoretracker-lyart.vercel.app");
    vi.stubEnv("ALLOWED_ORIGINS", "https://allowed.partner.edu");
    vi.resetModules();

    const { verifySameOrigin } = await import("@/lib/server/origin");

    const spoofed = new Request("http://localhost:3000/api/marks/FIN101", {
      method: "PUT",
      headers: {
        origin: "https://evil.attacker.com",
        "x-forwarded-host": "evil.attacker.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(verifySameOrigin(spoofed)).toBe(false);

    const allowlisted = new Request("http://localhost:3000/api/marks/FIN101", {
      method: "PUT",
      headers: {
        origin: "https://allowed.partner.edu",
      },
    });
    expect(verifySameOrigin(allowlisted)).toBe(true);
  });

  it("preserves active limited buckets during memory rate-limit eviction under bucket flood", async () => {
    const { checkMemoryRateLimit, clearMemoryRateLimits, isMemoryRateLimited } = await import(
      "@/lib/server/rateLimit"
    );
    clearMemoryRateLimits();

    expect(checkMemoryRateLimit("blocked-attacker", 2, 120).allowed).toBe(true);
    expect(checkMemoryRateLimit("blocked-attacker", 2, 120).allowed).toBe(true);
    expect(checkMemoryRateLimit("blocked-attacker", 2, 120).allowed).toBe(false);

    for (let i = 0; i < 2100; i += 1) {
      checkMemoryRateLimit(`benign-client-${i}`, 10, 120);
    }

    expect(isMemoryRateLimited("blocked-attacker", 2)).toBe(true);
    expect(checkMemoryRateLimit("blocked-attacker", 2, 120).allowed).toBe(false);
    clearMemoryRateLimits();
  });

  it("sanitizes CSV cells, PillNav URLs, prototype keys, analytics inputs, and prod errors", async () => {
    const { sanitizeCsvCell } = await import("@/components/admin/AdminDashboard");
    const { toSafeHref, toSafeImgSrc } = await import("@/components/reactbits/PillNav");
    const { getSubjectColor } = await import("@/lib/subjectColors");
    const { computeOverviewAnalytics, computeTrimesterComparison, getTrimesterComponents } = await import("@/lib/analytics");

    expect(sanitizeCsvCell("=SUM(1,2)")).toBe(`"'=SUM(1,2)"`);
    expect(sanitizeCsvCell("  =CMD|'/C calc'!A0")).toBe(`"'  =CMD|'/C calc'!A0"`);
    expect(sanitizeCsvCell("\u00A0@evil")).toBe(`"'\u00A0@evil"`);
    expect(sanitizeCsvCell("\uFEFF+1")).toBe(`"'\uFEFF+1"`);
    expect(sanitizeCsvCell("\tfoo")).toBe(`"'\tfoo"`);
    expect(sanitizeCsvCell("line1\r\n=1+1")).toBe(`"line1 =1+1"`);

    expect(toSafeHref("/subjects")).toBe("/subjects");
    expect(toSafeHref("#overview")).toBe("#overview");
    expect(toSafeHref("https://example.com/path")).toBe("https://example.com/path");
    expect(toSafeHref("javascript:alert(1)")).toBe("#");
    expect(toSafeHref("//evil.example.com/phish")).toBe("#");
    expect(toSafeImgSrc("data:image/svg+xml,<svg/>")).toBe("");
    expect(toSafeImgSrc("//evil.example.com/img.png")).toBe("");

    expect(typeof getSubjectColor("constructor").accent).toBe("string");
    expect(getSubjectColor("__proto__").accent).toBe(getSubjectColor("NONEXISTENT_CODE").accent);

    const pollutedSubjects = [
      JSON.parse(
        '{"code":"__proto__","name":"Bad","shortName":"BAD","credits":3,"trimester":1,"has_mcq":false,"split_up":[{"key":"__proto__","label":"Bad","shortLabel":"BAD","weight":100,"inputMax":100,"color":"url(https://evil.test)","group":"cia"}]}'
      ),
      {
        code: "FIN101",
        name: "Finance",
        shortName: "FIN",
        credits: 3,
        trimester: 1,
        has_mcq: false,
        split_up: [
          {
            key: "cia1",
            label: "CIA 1",
            shortLabel: "CIA1",
            weight: 20,
            inputMax: 20,
            color: "javascript:alert(1)",
            group: "cia",
          },
        ],
      },
    ];
    const typedSubjects = pollutedSubjects as unknown as Parameters<typeof computeOverviewAnalytics>[0];
    const comps = getTrimesterComponents(typedSubjects);
    const analytics = computeOverviewAnalytics(typedSubjects, { FIN101: { cia1: 15 } });
    const trimesterAnalytics = computeTrimesterComparison(typedSubjects, { FIN101: { cia1: 15 } });
    expect(({} as Record<string, unknown>).FIN101).toBeUndefined();
    expect(({} as Record<string, unknown>).Bad).toBeUndefined();
    expect(analytics.overviewData.length).toBeGreaterThan(0);
    expect(trimesterAnalytics.rows.length).toBe(1);
    expect(comps.find((c) => c.key === "cia1")?.color).toMatch(/^#[0-9a-fA-F]{3,8}$/);
  });

  it("masks raw error details in production and queues pending offline session resets", async () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };
    vi.stubGlobal("localStorage", fakeStorage);
    vi.stubGlobal("window", { localStorage: fakeStorage });
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();

    const deviceMod = await import("@/lib/device");
    expect(deviceMod.formatUserError(new Error("postgresql://secret@db/prod leaked"))).toBe(
      "Something went wrong. Try again."
    );
    expect(
      deviceMod.formatUserError(new deviceMod.ApiError(401, "PIN mismatch"))
    ).toBe("PIN mismatch");

    store.set(deviceMod.TRIMESTER_STORAGE_KEY, "2");
    store.set(deviceMod.SOUND_ENABLED_STORAGE_KEY, "false");
    store.set(deviceMod.DEVICE_SECRET_KEY, "stale-secret");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
    await deviceMod.resetBrowserSession();
    expect(store.get(deviceMod.TRIMESTER_STORAGE_KEY)).toBeUndefined();
    expect(store.get(deviceMod.SOUND_ENABLED_STORAGE_KEY)).toBeUndefined();
    expect(store.get(deviceMod.DEVICE_SECRET_KEY)).toBeUndefined();
    expect(store.get(deviceMod.PENDING_SESSION_RESET_KEY)).toBe("1");

    const calls: Array<{ url: string; method?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method });
        if (url === "/api/session/reset") {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            deviceId: "550e8400-e29b-41d4-a716-446655440000",
            profileId: "660e8400-e29b-41d4-a716-446655440000",
            isNewDevice: true,
          }),
          { status: 200 }
        );
      })
    );
    await deviceMod.ensureSession();
    expect(calls.map((c) => c.url)).toEqual(["/api/session/reset", "/api/session/init"]);
    expect(store.get(deviceMod.PENDING_SESSION_RESET_KEY)).toBeUndefined();
  });

  it("enforces comprehensive SQL migration and HKDF backup workflow checks", () => {
    const migrationSql = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261219_comprehensive_security_hardening.sql"),
      "utf8"
    );
    expect(migrationSql).toContain("hashtextextended(");
    expect(migrationSql).toContain("profile_subjects_profile_code_lower_uidx");
    expect(migrationSql).toContain("LEAST(");
    expect(migrationSql).toContain("2000000000");

    const backupYml = fs.readFileSync(
      path.join(process.cwd(), ".github/workflows/supabase-backup.yml"),
      "utf8"
    );
    expect(backupYml).toContain("-lt 24");
    expect(backupYml).toContain("hkdfSync");
    expect(backupYml).toContain("prune_operational_tables(90)");
  });
});
