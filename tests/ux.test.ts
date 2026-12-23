import fs from "fs";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeNavHref } from "@/components/BottomPillNav";
import {
  PROFILE_NAME_MAX,
  PROFILE_REG_NO_MAX,
  validateProfileStep,
} from "@/components/ProfileModal";
import { getExtraItemsForTrimester } from "@/lib/extraMarks";
import { parseMarkDraft } from "@/lib/grading";
import { SUBJECT_COLORS, colorFromHex, getSubjectColor, isValidHexColor } from "@/lib/subjectColors";
import {
  ApiError,
  DASHBOARD_CACHE_KEY,
  DEVICE_ID_KEY,
  DEVICE_SECRET_KEY,
  DashboardResponse,
  OPEN_SUBJECTS_KEY,
  PENDING_EXTRA_KEY,
  PENDING_MARKS_KEY,
  PROFILE_DRAFT_KEY,
  PROFILE_ID_KEY,
  PROFILE_PROMPT_DISMISSED_KEY,
  clearLocalSession,
  ensureSession,
  formatUserError,
  isAuthRejectionError,
  isNetworkError,
  readDashboardCache,
  reconcileDashboardData,
  redeemSyncCode,
  resetBrowserSession,
  updateCachedSubjectsAndPending,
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

  it("deep-merges custom_marks and handles stale snapshots without split_up", () => {
    const storage = createMockStorage();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);

    // Simulate a legacy/stale cached snapshot without split_up or color_hex
    const staleSnapshot = {
      data: {
        deviceId: "11111111-1111-4111-8111-111111111111",
        profileId: "22222222-2222-4222-8222-222222222222",
        subjects: [
          {
            code: "MBA131",
            short_name: "A/C",
            full_name: "Financial Accounting",
            sort_order: 1,
            trimester: 1,
          },
          {
            code: "CUST10",
            short_name: "LAB",
            full_name: "Custom Lab",
            sort_order: 2,
            trimester: 1,
            split_up: "corrupt-non-array",
          },
        ],
        marks: [
          {
            profile_id: "22222222-2222-4222-8222-222222222222",
            subject_code: "CUST10",
            cia1: 12,
            cia2: null,
            class_participation: null,
            cia3: null,
            end_sem: null,
            custom_marks: { lab1: 18, project: 10 },
          },
        ],
        extraMarks: [],
        profile: {
          name: "Alex",
          reg_no: null,
          hasRecoveryPin: false,
          hasRecoveryKey: false,
        },
      },
      cachedAt: 1700000000000,
    };

    storage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(staleSnapshot));
    const cached = readDashboardCache();
    expect(cached).not.toBeNull();
    expect(cached!.data.subjects[0].split_up).toBeUndefined();
    expect(cached!.data.subjects[1].split_up).toBeUndefined();

    const reconciled = reconcileDashboardData(
      cached!.data,
      {
        CUST10: {
          cia1: 14,
          custom_marks: JSON.parse('{"project":14,"viva":20,"__proto__":99}'),
        },
      },
      {}
    );

    expect(reconciled.subjects[0].split_up).toBeUndefined();
    expect(reconciled.subjects[1].split_up).toBeUndefined();
    expect(reconciled.marksMap.CUST10.cia1).toBe(14);
    expect(reconciled.marksMap.CUST10.custom_marks).toEqual({
      lab1: 18,
      project: 14,
      viva: 20,
    });
  });

  it("updates dashboard cache, open subjects, and pending marks on subject rename and delete", () => {
    const storage = createMockStorage();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);

    const dashboard: DashboardResponse = {
      deviceId: "11111111-1111-4111-8111-111111111111",
      profileId: "22222222-2222-4222-8222-222222222222",
      subjects: [
        {
          code: "MBA131",
          short_name: "A/C",
          full_name: "Financial Accounting",
          sort_order: 1,
          trimester: 1,
        },
        {
          code: "MBA132",
          short_name: "ME",
          full_name: "Managerial Economics",
          sort_order: 2,
          trimester: 1,
        },
      ],
      marks: [
        {
          profile_id: "22222222-2222-4222-8222-222222222222",
          subject_code: "MBA131",
          cia1: 12,
          cia2: null,
          class_participation: null,
          cia3: null,
          end_sem: null,
        },
        {
          profile_id: "22222222-2222-4222-8222-222222222222",
          subject_code: "MBA132",
          cia1: 15,
          cia2: null,
          class_participation: null,
          cia3: null,
          end_sem: null,
        },
      ],
      extraMarks: [],
      profile: {
        name: "Alex",
        reg_no: null,
        hasRecoveryPin: false,
        hasRecoveryKey: false,
      },
    };

    writeDashboardCache(dashboard);
    storage.setItem(OPEN_SUBJECTS_KEY, JSON.stringify(["MBA131", "MBA132"]));
    storage.setItem(
      PENDING_MARKS_KEY,
      JSON.stringify({
        MBA131: { cia2: 22, custom_marks: { quiz1: 9 } },
        MBA132: { cia3: 13 },
      })
    );

    // Rename MBA131 -> MBA131R
    const renamedSubjects = [
      { ...dashboard.subjects[0], code: "MBA131R", short_name: "AC-R" },
      dashboard.subjects[1],
    ];
    updateCachedSubjectsAndPending(renamedSubjects, "MBA131", "MBA131R");

    const afterRenameCache = readDashboardCache()!;
    expect(afterRenameCache.data.subjects.map((s) => s.code)).toEqual(["MBA131R", "MBA132"]);
    expect(afterRenameCache.data.marks.map((m) => m.subject_code)).toEqual(["MBA131R", "MBA132"]);
    expect(JSON.parse(storage.getItem(OPEN_SUBJECTS_KEY)!)).toEqual(["MBA131R", "MBA132"]);
    const pendingAfterRename = JSON.parse(storage.getItem(PENDING_MARKS_KEY)!);
    expect(pendingAfterRename.MBA131).toBeUndefined();
    expect(pendingAfterRename.MBA131R).toEqual({ cia2: 22, custom_marks: { quiz1: 9 } });

    // Remove MBA132 and MBA131R (archive/delete) -> removes marks, open state, and clears empty pending key
    updateCachedSubjectsAndPending([renamedSubjects[0]], undefined, undefined, "MBA132");
    expect(readDashboardCache()!.data.marks.map((m) => m.subject_code)).toEqual(["MBA131R"]);
    expect(JSON.parse(storage.getItem(OPEN_SUBJECTS_KEY)!)).toEqual(["MBA131R"]);
    expect(JSON.parse(storage.getItem(PENDING_MARKS_KEY)!)).toEqual({
      MBA131R: { cia2: 22, custom_marks: { quiz1: 9 } },
    });

    updateCachedSubjectsAndPending([], undefined, undefined, "MBA131R");
    expect(storage.getItem(PENDING_MARKS_KEY)).toBeNull();
  });
});

describe("subject colors and navigation helpers", () => {
  it("resolves custom hex colors and falls back cleanly on invalid hex values", () => {
    expect(isValidHexColor("#2dd4bf")).toBe(true);
    expect(isValidHexColor("#FFF")).toBe(false);
    expect(colorFromHex("not-hex")).toBeNull();

    expect(getSubjectColor("MBA131", "#ff5500")).toEqual({
      accent: "#FF5500",
      glow: "rgba(255,85,0,0.55)",
      soft: "rgba(255,85,0,0.12)",
    });

    // Invalid custom hex falls back to built-in subject color or generic fallback
    expect(getSubjectColor("MBA131", "invalid")).toEqual(SUBJECT_COLORS.MBA131);
    expect(getSubjectColor("MBA131", "#123")).toEqual(SUBJECT_COLORS.MBA131);
    expect(getSubjectColor("CUSTOM99", "bad-hex")).toEqual({
      accent: "#9B6BFF",
      glow: "rgba(155,107,255,0.42)",
      soft: "rgba(155,107,255,0.14)",
    });
    expect(getSubjectColor("CUSTOM99", null)).toEqual({
      accent: "#9B6BFF",
      glow: "rgba(155,107,255,0.42)",
      soft: "rgba(155,107,255,0.14)",
    });
  });

  it("normalizes navigation hrefs across root, subjects, support, and unknown routes", () => {
    expect(normalizeNavHref(null)).toBeUndefined();
    expect(normalizeNavHref("/")).toBe("/");
    expect(normalizeNavHref("/subjects")).toBe("/subjects");
    expect(normalizeNavHref("/subjects/new")).toBe("/subjects");
    expect(normalizeNavHref("/support")).toBe("/support");
    expect(normalizeNavHref("/support/faq")).toBe("/support");
    expect(normalizeNavHref("/admin")).toBeUndefined();
    expect(normalizeNavHref("/recover")).toBeUndefined();
  });
});

describe("wave 4-6 client resilience, cache filtering, and session hygiene", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("filters malformed entries from readDashboardCache instead of trusting corrupt JSON", () => {
    const storage = createMockStorage();
    vi.stubGlobal("window", { localStorage: storage });
    vi.stubGlobal("localStorage", storage);

    storage.setItem(
      DASHBOARD_CACHE_KEY,
      JSON.stringify({
        cachedAt: 1700000000000,
        data: {
          deviceId: "dev-1",
          profileId: "prof-1",
          subjects: [
            null,
            { full_name: "Missing code" },
            {
              code: "MBA131",
              short_name: "AC",
              full_name: "Accounting",
              sort_order: 1,
              trimester: 1,
              split_up: "not-an-array",
            },
          ],
          marks: [42, { cia1: 5 }, { subject_code: "MBA131", cia1: 8 }],
          extraMarks: [null, { marks: 5 }, { type: "mba_1_subject", marks: 75 }],
          profile: { name: "Sam", reg_no: null },
        },
      })
    );

    const parsed = readDashboardCache();
    expect(parsed).not.toBeNull();
    expect(parsed!.data.subjects).toHaveLength(1);
    expect(parsed!.data.subjects[0].code).toBe("MBA131");
    expect(parsed!.data.subjects[0].split_up).toBeUndefined();
    expect(parsed!.data.marks).toEqual([{ subject_code: "MBA131", cia1: 8 }]);
    expect(parsed!.data.extraMarks).toEqual([{ type: "mba_1_subject", marks: 75 }]);
  });

  it("clears prior profile drafts when ensureSession binds a new profile and stores rotated deviceId on redeem", async () => {
    const storage = createMockStorage({
      [DEVICE_ID_KEY]: "old-dev",
      [PROFILE_ID_KEY]: "old-prof",
      [PENDING_MARKS_KEY]: JSON.stringify({ MBA131: { cia1: 9 } }),
      [PENDING_EXTRA_KEY]: JSON.stringify({ mba_1_subject: 60 }),
    });
    vi.stubGlobal("window", { localStorage: storage });
    vi.stubGlobal("localStorage", storage);

    const inlineDashboard: DashboardResponse = {
      deviceId: "new-dev",
      profileId: "new-prof",
      subjects: [],
      marks: [],
      extraMarks: [],
      profile: { name: null, reg_no: null, hasRecoveryPin: false, hasRecoveryKey: false },
    };

    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/session/init") {
        return new Response(
          JSON.stringify({
            status: "created",
            deviceId: "new-dev",
            profileId: "new-prof",
            deviceSecret: "sec-new",
            dashboard: inlineDashboard,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "/api/sync/redeem") {
        return new Response(
          JSON.stringify({
            ok: true,
            deviceId: "rotated-dev",
            profileId: "target-prof",
            deviceSecret: "rotated-sec",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Offline");
    });
    vi.stubGlobal("fetch", fetchMock);

    const initOut = await ensureSession({ includeDashboard: true });
    expect(initOut.dashboard?.profileId).toBe("new-prof");
    expect(storage.getItem(PENDING_MARKS_KEY)).toBeNull();
    expect(storage.getItem(PENDING_EXTRA_KEY)).toBeNull();
    expect(storage.getItem(DEVICE_SECRET_KEY)).toBe("sec-new");

    const linkedProfile = await redeemSyncCode("123456");
    expect(linkedProfile).toBe("target-prof");
    expect(storage.getItem(DEVICE_ID_KEY)).toBe("rotated-dev");
    expect(storage.getItem(PROFILE_ID_KEY)).toBe("target-prof");
    expect(storage.getItem(DEVICE_SECRET_KEY)).toBe("rotated-sec");

    await resetBrowserSession();
    expect(storage.getItem(DEVICE_ID_KEY)).toBeNull();
    expect(storage.getItem(DEVICE_SECRET_KEY)).toBeNull();
  });

  it("ensures SyncModal checks flushRes.ok === false before clearing or overwriting pending drafts", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "components", "SyncModal.tsx"),
      "utf8"
    );
    expect(src).toContain("onFlushPending?: () => Promise<{ ok: boolean; error?: string } | void>");
    expect(src).toContain("flushRes && flushRes.ok === false");
  });
});

describe("profile modal Stepper validation and wiring", () => {
  it("validates profile fields per step matching server limits", () => {
    expect(
      validateProfileStep(1, { name: "", regNo: "", recoveryPin: "" })
    ).toEqual({ ok: true });
    expect(
      validateProfileStep(1, {
        name: "A".repeat(PROFILE_NAME_MAX + 1),
        regNo: "",
        recoveryPin: "",
      }).ok
    ).toBe(false);

    expect(
      validateProfileStep(2, { name: "", regNo: "23MBA001", recoveryPin: "" })
    ).toEqual({ ok: true });
    expect(
      validateProfileStep(2, {
        name: "",
        regNo: "R".repeat(PROFILE_REG_NO_MAX + 1),
        recoveryPin: "",
      }).ok
    ).toBe(false);

    expect(
      validateProfileStep(3, { name: "", regNo: "", recoveryPin: "" }).ok
    ).toBe(false);
    expect(
      validateProfileStep(3, {
        name: "",
        regNo: "",
        recoveryPin: "",
        canClearExisting: true,
      })
    ).toEqual({ ok: true });
    expect(
      validateProfileStep(3, {
        name: "Alex",
        regNo: "",
        recoveryPin: "12",
      }).ok
    ).toBe(false);
    expect(
      validateProfileStep(3, {
        name: "Alex",
        regNo: "23MBA001",
        recoveryPin: "4829",
      })
    ).toEqual({ ok: true });
  });

  it("wires React Bits Stepper in ProfileModal, DashboardClient, and components.json", () => {
    const modalSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "ProfileModal.tsx"),
      "utf8"
    );
    expect(modalSrc).toContain('import Stepper, { Step } from "@/components/reactbits/Stepper"');
    expect(modalSrc).toContain("linear={isOnboarding && clampedInitialStep === 1}");
    expect(modalSrc).toContain("err.status === 409");
    expect(modalSrc).toContain("setActiveStep(2)");
    expect(modalSrc).toContain("JSON.stringify({ name, regNo })");

    const dashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "DashboardClient.tsx"),
      "utf8"
    );
    expect(dashboardSrc).toContain("mode={profileModalConfig.mode}");
    expect(dashboardSrc).toContain("initialStep={profileModalConfig.initialStep}");
    expect(dashboardSrc).toMatch(/openProfileModal\(3\b/);

    const componentsJson = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "components.json"), "utf8")
    );
    expect(componentsJson.registries?.["@react-bits"]).toBe(
      "https://reactbits.dev/r/{name}.json"
    );
  });

  it("adopts window.__MBA_BOOT_PREFETCH__ once in loadDashboard and keeps critical path free of motion/react", async () => {
    const storage = createMockStorage({
      [DEVICE_ID_KEY]: "11111111-1111-4111-8111-111111111111",
      [PROFILE_ID_KEY]: "22222222-2222-4222-8222-222222222222",
    });
    const prefetchedPayload: DashboardResponse = {
      deviceId: "11111111-1111-4111-8111-111111111111",
      profileId: "22222222-2222-4222-8222-222222222222",
      subjects: [],
      marks: [],
      extraMarks: [],
      profile: {
        name: "Test",
        reg_no: "2410001",
        hasRecoveryPin: false,
        hasRecoveryKey: false,
      },
    };
    const mockWindow: Record<string, unknown> = {
      __MBA_BOOT_PREFETCH__: {
        mode: "dashboard",
        promise: Promise.resolve(
          new Response(JSON.stringify(prefetchedPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        ),
      },
    };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(prefetchedPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("fetch", fetchMock);

    try {
      const { loadDashboard } = await import("@/lib/device");
      const first = await loadDashboard();
      expect(first.profileId).toBe("22222222-2222-4222-8222-222222222222");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockWindow.__MBA_BOOT_PREFETCH__).toBeUndefined();

      await loadDashboard();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }

    const rubberSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "reactbits", "RubberSegment.tsx"),
      "utf8"
    );
    const statusSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "reactbits", "StatusMark.tsx"),
      "utf8"
    );
    expect(rubberSrc).not.toContain("motion/react");
    expect(statusSrc).not.toContain("motion/react");
  });
});

describe("TrimesterSelect dropdown integration", () => {
  it("uses reusable TrimesterSelect across all trimester switcher views with listbox semantics", () => {
    const selectSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "TrimesterSelect.tsx"),
      "utf8"
    );
    expect(selectSrc).toContain('aria-haspopup="listbox"');
    expect(selectSrc).toContain('role="listbox"');
    expect(selectSrc).toContain('role="option"');
    expect(selectSrc).toContain("Escape");
    expect(selectSrc).toContain("ArrowDown");
    expect(selectSrc).toContain("ArrowUp");
    expect(selectSrc).toContain("Home");
    expect(selectSrc).toContain("End");
    expect(selectSrc).toContain("cm-shell");
    expect(selectSrc).toContain("action");

    const views = [
      path.join("components", "DashboardClient.tsx"),
      path.join("components", "SubjectEditorClient.tsx"),
      path.join("components", "admin", "AdminDashboard.tsx"),
      path.join("components", "admin", "AdminProfileDrawer.tsx"),
    ];
    for (const relPath of views) {
      const src = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
      expect(src).toContain("<TrimesterSelect");
      expect(src).not.toContain("<RubberSegment");
    }

    const subjectsSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "SubjectEditorClient.tsx"),
      "utf8"
    );
    expect(subjectsSrc).toContain("Add Trimester");
    expect(subjectsSrc).toContain("onSelect: handleAddTrimester");
  });
});

describe("RotatingBrandHeader integration", () => {
  it("lazy-loads React Bits RotatingText with violet highlight and Option C labels across pages", () => {
    const headerSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "RotatingBrandHeader.tsx"),
      "utf8"
    );
    expect(headerSrc).toContain('import("@/components/reactbits/RotatingText")');
    expect(headerSrc).toContain("ssr: false");
    expect(headerSrc).toContain('highlightColor="#9B6BFF"');
    expect(headerSrc).toContain("font-display");
    expect(headerSrc).toContain('["Grades", "CIAs", "End Sems", "Progress"]');

    const views = [
      path.join("components", "DashboardClient.tsx"),
      path.join("components", "SubjectEditorClient.tsx"),
      path.join("components", "SupportClient.tsx"),
      path.join("app", "recover", "RecoverClient.tsx"),
    ];
    for (const relPath of views) {
      const src = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
      expect(src).toContain("<RotatingBrandHeader");
    }
  });
});

describe("Site-wide skeleton parity and warm SPA hydration", () => {
  it("keeps all route skeletons aligned with live layouts without stale labels or motion/react", () => {
    const skeletonsSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "PageSkeletons.tsx"),
      "utf8"
    );
    expect(skeletonsSrc).not.toContain("Developed by");
    expect(skeletonsSrc).not.toContain("Track CIA, class participation");
    expect(skeletonsSrc).not.toContain("MBA · Grade Tracker");
    expect(skeletonsSrc).not.toContain("motion/react");
    expect(skeletonsSrc).toContain("w-[164px]");
    expect(skeletonsSrc).toContain("pb-36");
    expect(skeletonsSrc).toContain("max-w-2xl");
    expect(skeletonsSrc).toContain("StaticBrandMark");

    const dashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "DashboardClient.tsx"),
      "utf8"
    );
    const subjectsSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "SubjectEditorClient.tsx"),
      "utf8"
    );
    expect(dashboardSrc).toContain("dashboardMountedOnce");
    expect(subjectsSrc).toContain("subjectsMountedOnce");
  });

  it("prevents transient horizontal scrollbar flashes on scrollable origin-transition modals", () => {
    const profileSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "ProfileModal.tsx"),
      "utf8"
    );
    const syncSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "SyncModal.tsx"),
      "utf8"
    );
    const editorSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "SubjectEditorClient.tsx"),
      "utf8"
    );
    expect(profileSrc).toContain("overflow-x-hidden overflow-y-auto");
    expect(syncSrc).toContain("overflow-x-hidden overflow-y-auto");
    expect(editorSrc).toContain("overflow-x-hidden overflow-y-auto");
  });

  it("wires in-place ExpandShell (.cm-shell / .cm-rows) for Profile, Analytics, and Sync panels", () => {
    const shellSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "ExpandShell.tsx"),
      "utf8"
    );
    expect(shellSrc).toContain("cm-shell");
    expect(shellSrc).toContain("cm-rows");
    expect(shellSrc).toContain("Escape");
    expect(shellSrc).toContain("canClose");
    expect(shellSrc).not.toContain("motion/react");

    const dashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "DashboardClient.tsx"),
      "utf8"
    );
    expect(dashboardSrc).toContain("<ExpandShell");
    expect(dashboardSrc).toContain("embedded");
    expect(dashboardSrc).not.toContain("captureOriginRect");
  });

  it("integrates Target Score RubberSegment, shared CSV export, and UndoToast above BottomPillNav", async () => {
    const { buildStudentMarksCsv, sanitizeCsvCell } = await import("@/lib/csv");
    expect(sanitizeCsvCell("=SUM(A1:A2)")).toBe(`"'=SUM(A1:A2)"`);

    const csv = buildStudentMarksCsv({
      subjects: [
        {
          code: "MBA131",
          short_name: "FIN",
          full_name: "Financial Accounting",
          sort_order: 1,
          trimester: 1,
        },
      ],
      marks: { MBA131: { cia1: 12, cia2: 20, class_participation: 13, cia3: 11, end_sem: 24 } },
      extraMarks: { mentoring: 44 },
      profileName: "=BadName",
      profileRegNo: "2410001",
      scope: "trimester",
      activeTrimester: 1,
    });
    expect(csv).toContain(`"Student: =BadName · 2410001"`);
    expect(csv).toContain(`"MBA131"`);
    expect(csv).toContain(`"80.0"`);
    expect(csv).toContain(`"80.0%"`);
    expect(csv).toContain(`"Mentoring"`);
    expect(csv).toContain(`"SUMMARY"`);

    const cardSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "SubjectCard.tsx"),
      "utf8"
    );
    expect(cardSrc).toContain("RubberSegment");
    expect(cardSrc).toContain("computeTargetScore");
    expect(cardSrc).toContain("StatusMark");
    expect(cardSrc).toContain("w-full max-w-full");
    expect(cardSrc).toContain("sm:w-auto");

    const analyticsSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "AnalyticsModal.tsx"),
      "utf8"
    );
    expect(analyticsSrc).toContain("sm:h-8 sm:w-auto");

    const toastSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "UndoToast.tsx"),
      "utf8"
    );
    expect(toastSrc).toContain("undo-toast-bar");
    expect(toastSrc).toContain("animationPlayState");
    expect(toastSrc).toContain("64px");
    expect(toastSrc).toContain("calc(100%-1.5rem)");
  });

  it("wires Goal tab and non-destructive What-If simulator inside AnalyticsModal", () => {
    const analyticsSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "AnalyticsModal.tsx"),
      "utf8"
    );
    expect(analyticsSrc).toContain('"goal"');
    expect(analyticsSrc).toContain("<AnalyticsGoalView");
    expect(analyticsSrc).toContain("hidden sm:inline-flex");
    expect(analyticsSrc).toContain("w-full max-w-full border border-white/10 sm:w-auto");

    const goalSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "AnalyticsGoalView.tsx"),
      "utf8"
    );
    expect(goalSrc).toContain("MarkInput");
    expect(goalSrc).toContain("RubberSegment");
    expect(goalSrc).toContain("StatusMark");
    expect(goalSrc).toContain("mergeWhatIfMarks");
    expect(goalSrc).toContain("computeTrimesterGoalSummary");
    expect(goalSrc).not.toContain("motion/react");
    expect(goalSrc).not.toContain("fetch(");
  });
});
