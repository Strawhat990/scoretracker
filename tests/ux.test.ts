import { afterEach, describe, expect, it, vi } from "vitest";
import { getExtraItemsForTrimester } from "@/lib/extraMarks";
import { parseMarkDraft } from "@/lib/grading";
import {
  ApiError,
  DASHBOARD_CACHE_KEY,
  DashboardResponse,
  OPEN_SUBJECTS_KEY,
  PROFILE_DRAFT_KEY,
  PROFILE_PROMPT_DISMISSED_KEY,
  clearLocalSession,
  formatUserError,
  isAuthRejectionError,
  isNetworkError,
  readDashboardCache,
  reconcileDashboardData,
  writeDashboardCache,
} from "@/lib/device";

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

describe("parseMarkDraft decimal and boundary handling", () => {
  it("preserves intermediate decimal typing states without erasing input", () => {
    expect(parseMarkDraft("", 15)).toEqual({
      accept: true,
      display: "",
      numeric: null,
      clampedHigh: false,
    });
    expect(parseMarkDraft(".", 15)).toEqual({
      accept: true,
      display: ".",
      numeric: null,
      clampedHigh: false,
    });
    expect(parseMarkDraft("12.", 15)).toEqual({
      accept: true,
      display: "12.",
      numeric: 12,
      clampedHigh: false,
    });
    expect(parseMarkDraft(".5", 15)).toEqual({
      accept: true,
      display: ".5",
      numeric: 0.5,
      clampedHigh: false,
    });
    expect(parseMarkDraft("12.0", 15)).toEqual({
      accept: true,
      display: "12.0",
      numeric: 12,
      clampedHigh: false,
    });
  });

  it("rejects non-numeric strings and flags over-max inputs while clamping", () => {
    expect(parseMarkDraft("abc", 15).accept).toBe(false);
    expect(parseMarkDraft("-5", 15).accept).toBe(false);
    expect(parseMarkDraft("1.2.3", 15).accept).toBe(false);
    expect(parseMarkDraft("99", 15)).toEqual({
      accept: true,
      display: "99",
      numeric: 15,
      clampedHigh: true,
    });
  });
});

describe("network and auth error classification", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("normalizes browser network failures into friendly offline/timeout messages", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new Error("Load failed"))).toBe(true);
    expect(formatUserError(new TypeError("Failed to fetch"))).toBe(
      "No internet connection. Check your network and try again."
    );

    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";
    expect(isNetworkError(abortErr)).toBe(true);
    expect(formatUserError(abortErr)).toBe(
      "Connection timed out. Check your internet and try again."
    );
  });

  it("separates 401/403 auth rejections from offline errors", () => {
    const authErr = new ApiError(401, "Unauthorized");
    const revokedErr = new ApiError(403, "Device access revoked");
    const badInputErr = new ApiError(400, "Invalid mark values");

    expect(isAuthRejectionError(authErr)).toBe(true);
    expect(isAuthRejectionError(revokedErr)).toBe(true);
    expect(isAuthRejectionError(badInputErr)).toBe(false);
    expect(isNetworkError(authErr)).toBe(false);
    expect(formatUserError(badInputErr)).toBe("Invalid mark values");
  });

  it("throws ApiError cleanly when server returns non-JSON 502 error response", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>Bad Gateway</html>", { status: 502 }))
    );

    const { createSyncCode, updateProfileDetails } = await import("@/lib/device");
    await expect(createSyncCode()).rejects.toMatchObject({
      name: "ApiError",
      status: 502,
      message: "Failed to create sync code",
    });
    await expect(updateProfileDetails({ name: "Alex" })).rejects.toMatchObject({
      name: "ApiError",
      status: 502,
      message: "Failed to save profile",
    });
  });
});

describe("offline dashboard cache and draft reconciliation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes, reads, reconciles pending drafts, and clears local session caches cleanly", () => {
    const storage = createMockStorage();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);

    const sampleDashboard: DashboardResponse = {
      deviceId: "11111111-1111-4111-8111-111111111111",
      profileId: "22222222-2222-4222-8222-222222222222",
      subjects: [
        {
          code: "MBA131",
          short_name: "A/C",
          full_name: "Financial Accounting for Managers",
          sort_order: 1,
          trimester: 1,
        },
      ],
      marks: [
        {
          profile_id: "22222222-2222-4222-8222-222222222222",
          subject_code: "MBA131",
          cia1: 12,
          cia2: 20,
          class_participation: 14,
          cia3: null,
          end_sem: null,
        },
      ],
      extraMarks: [
        { type: "mentoring", marks: 40 },
        { type: "mentoring_t2", marks: 44 },
      ],
      profile: {
        name: "Alex",
        reg_no: "2410506",
        hasRecoveryPin: true,
        hasRecoveryKey: false,
      },
    };

    writeDashboardCache(sampleDashboard);
    const cached = readDashboardCache();
    expect(cached?.data.profileId).toBe(sampleDashboard.profileId);

    const reconciled = reconcileDashboardData(
      cached!.data,
      { MBA131: { cia1: 14.5, cia2: null } },
      { aim: 85, scp: 91 }
    );

    expect(reconciled.marksMap.MBA131.cia1).toBe(14.5);
    expect(reconciled.marksMap.MBA131.cia2).toBeNull();
    expect(reconciled.marksMap.MBA131.class_participation).toBe(14);
    expect(reconciled.extraMap.mentoring).toBe(40);
    expect(reconciled.extraMap.aim).toBe(85);
    expect(reconciled.extraMap.mentoring_t2).toBe(44);
    expect(reconciled.extraMap.scp).toBe(91);

    expect(getExtraItemsForTrimester(1).map((i) => ({ key: i.key, max: i.max }))).toEqual([
      { key: "mentoring", max: 50 },
      { key: "aim", max: 100 },
    ]);
    expect(getExtraItemsForTrimester(2).map((i) => ({
      key: i.key,
      label: i.label,
      shortLabel: i.shortLabel,
      max: i.max,
    }))).toEqual([
      { key: "mentoring_t2", label: "Mentoring", shortLabel: "MEN", max: 50 },
      { key: "scp", label: "Social Concern Project", shortLabel: "SCP", max: 100 },
    ]);

    storage.setItem(PROFILE_DRAFT_KEY, '{"name":"Draft"}');
    storage.setItem(PROFILE_PROMPT_DISMISSED_KEY, "true");
    storage.setItem(OPEN_SUBJECTS_KEY, '["MBA131"]');

    clearLocalSession();
    expect(storage.getItem(DASHBOARD_CACHE_KEY)).toBeNull();
    expect(storage.getItem(PROFILE_DRAFT_KEY)).toBeNull();
    expect(storage.getItem(PROFILE_PROMPT_DISMISSED_KEY)).toBeNull();
    expect(storage.getItem(OPEN_SUBJECTS_KEY)).toBeNull();
  });
});
