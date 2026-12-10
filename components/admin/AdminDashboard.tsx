"use client";

import dynamic from "next/dynamic";
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { computeGrade, hasEnteredMarks } from "@/lib/grading";
import { fetchWithTimeout, formatUserError } from "@/lib/device";
import { getSubjectColor } from "@/lib/subjectColors";
import { ExtraKey } from "@/lib/extraMarks";
import { Marks } from "@/types";
import { AdminDevice, AdminOverviewData, AdminProfile } from "./types";

const AdminProfileDrawer = dynamic(() => import("./AdminProfileDrawer"), { ssr: false });

interface AdminDashboardProps {
  username: string;
}

type TabKey = "students" | "subjects" | "security";
type FilterKey = "all" | "active" | "unnamed" | "unprotected" | "legacy";
type SortKey = "avg_desc" | "updated_desc" | "name_asc" | "reg_asc";

const TEXT_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

function sanitizeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function AdminDashboard({ username }: AdminDashboardProps) {
  const router = useRouter();
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("students");
  const [trimester, setTrimester] = useState<number>(1);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [sortBy, setSortBy] = useState<SortKey>("avg_desc");
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setError(null);
    setActionError(null);
    setRefreshing(true);
    try {
      const res = await fetchWithTimeout("/api/admin/overview", {
        method: "GET",
      });
      if (res.status === 401) {
        router.refresh();
        return;
      }
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error ?? "Failed to load admin overview");
      }
      setData(json as AdminOverviewData);
    } catch (err: unknown) {
      setError(formatUserError(err, "Failed to load admin dashboard"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [router]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  async function handleLogout() {
    setLoggingOut(true);
    setActionError(null);
    try {
      const res = await fetchWithTimeout("/api/admin/logout", {
        method: "POST",
      });
      if (!res.ok) {
        throw new Error("Could not sign out cleanly. Try again.");
      }
      router.refresh();
    } catch (err: unknown) {
      setActionError(formatUserError(err, "Sign-out failed."));
      setLoggingOut(false);
    }
  }

  const subjectsForTrim = useMemo(
    () => (data?.subjects ?? []).filter((s) => s.trimester === trimester),
    [data?.subjects, trimester]
  );

  const availableTrimesters = useMemo(
    () => [...new Set((data?.subjects ?? []).map((s) => s.trimester))].sort((a, b) => a - b),
    [data?.subjects]
  );

  const marksByProfile = useMemo(() => {
    const listMap = new Map<string, Marks[]>();
    const codeMap = new Map<string, Map<string, Marks>>();
    for (const m of data?.marks ?? []) {
      const arr = listMap.get(m.profile_id) ?? [];
      arr.push(m);
      listMap.set(m.profile_id, arr);

      let byCode = codeMap.get(m.profile_id);
      if (!byCode) {
        byCode = new Map<string, Marks>();
        codeMap.set(m.profile_id, byCode);
      }
      byCode.set(m.subject_code, m);
    }
    return { listMap, codeMap };
  }, [data?.marks]);

  const extraByProfile = useMemo(() => {
    const map = new Map<string, AdminOverviewData["extraMarks"]>();
    for (const em of data?.extraMarks ?? []) {
      const arr = map.get(em.profile_id) ?? [];
      arr.push(em);
      map.set(em.profile_id, arr);
    }
    return map;
  }, [data?.extraMarks]);

  const devicesByProfile = useMemo(() => {
    const map = new Map<string, AdminDevice[]>();
    for (const d of data?.devices ?? []) {
      const arr = map.get(d.profile_id) ?? [];
      arr.push(d);
      map.set(d.profile_id, arr);
    }
    return map;
  }, [data?.devices]);

  const enrichedProfiles = useMemo(() => {
    if (!data) return [];
    return data.profiles.map((p) => {
      const pMarks = marksByProfile.listMap.get(p.id) ?? [];
      const pMarksByCode = marksByProfile.codeMap.get(p.id);
      const pDevices = devicesByProfile.get(p.id) ?? [];
      let total = 0;
      let enteredSubjects = 0;
      const trimEvaluatedTotals: [string, number][] = [];
      for (const s of subjectsForTrim) {
        const row = pMarksByCode?.get(s.code);
        if (!row) continue;
        const g = computeGrade(row);
        total += g.grandTotal;
        if (g.evaluatedMax > 0) {
          enteredSubjects++;
          trimEvaluatedTotals.push([s.code, g.grandTotal]);
        }
      }
      const avg = subjectsForTrim.length > 0 ? total / subjectsForTrim.length : 0;
      const anyMarks = pMarks.some(hasEnteredMarks);
      let lastSeen: string | null = null;
      let hasLegacyDevice = false;
      for (const d of pDevices) {
        if (!lastSeen || d.last_seen_at > lastSeen) lastSeen = d.last_seen_at;
        if (!d.isClaimed && !d.revoked_at) hasLegacyDevice = true;
      }

      return {
        profile: p,
        marks: pMarks,
        marksByCode: pMarksByCode,
        devices: pDevices,
        avg,
        enteredSubjects,
        trimEvaluatedTotals,
        anyMarks,
        lastSeen,
        hasLegacyDevice,
      };
    });
  }, [data, marksByProfile, devicesByProfile, subjectsForTrim]);

  const filteredProfiles = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return enrichedProfiles
      .filter((item) => {
        if (filter === "active" && !item.anyMarks) return false;
        if (filter === "unnamed" && (item.profile.name || item.profile.reg_no)) return false;
        if (
          filter === "unprotected" &&
          (item.profile.hasRecoveryPin || item.profile.hasRecoveryKey)
        ) {
          return false;
        }
        if (filter === "legacy" && !item.hasLegacyDevice) return false;

        if (!q) return true;
        return (
          (item.profile.name ?? "").toLowerCase().includes(q) ||
          (item.profile.reg_no ?? "").toLowerCase().includes(q) ||
          item.profile.id.toLowerCase().includes(q) ||
          item.devices.some((d) => d.device_id.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (sortBy === "avg_desc") return b.avg - a.avg;
        if (sortBy === "name_asc") {
          return TEXT_COLLATOR.compare(a.profile.name ?? "zzz", b.profile.name ?? "zzz");
        }
        if (sortBy === "reg_asc") {
          return TEXT_COLLATOR.compare(a.profile.reg_no ?? "zzz", b.profile.reg_no ?? "zzz");
        }
        const aTime = a.lastSeen ?? a.profile.updated_at ?? "";
        const bTime = b.lastSeen ?? b.profile.updated_at ?? "";
        return bTime > aTime ? 1 : bTime < aTime ? -1 : 0;
      });
  }, [enrichedProfiles, filter, deferredSearch, sortBy]);

  const stats = useMemo(() => {
    let withMarksCount = 0;
    let trimActiveCount = 0;
    let trimAvgSum = 0;
    for (const item of enrichedProfiles) {
      if (item.anyMarks) withMarksCount++;
      if (item.enteredSubjects > 0) {
        trimActiveCount++;
        trimAvgSum += item.avg;
      }
    }

    const devices = data?.devices ?? [];
    let revokedDevices = 0;
    let legacyDevices = 0;
    for (const d of devices) {
      if (d.revoked_at) revokedDevices++;
      else if (!d.isClaimed) legacyDevices++;
    }

    const dayAgo = Date.now() - 86_400_000;
    let recentEvents = 0;
    for (const e of data?.securityEvents ?? []) {
      if (Date.parse(e.created_at) >= dayAgo) recentEvents++;
    }

    return {
      total: enrichedProfiles.length,
      withMarksCount,
      classAvg: trimActiveCount > 0 ? trimAvgSum / trimActiveCount : 0,
      totalDevices: devices.length,
      revokedDevices,
      legacyDevices,
      recentEvents,
    };
  }, [enrichedProfiles, data]);

  const subjectStats = useMemo(() => {
    const accMap = new Map<string, { count: number; sum: number; min: number; max: number }>();
    for (const s of subjectsForTrim) {
      accMap.set(s.code, { count: 0, sum: 0, min: Infinity, max: -Infinity });
    }
    for (const item of enrichedProfiles) {
      for (const [code, grandTotal] of item.trimEvaluatedTotals) {
        const acc = accMap.get(code);
        if (!acc) continue;
        acc.count++;
        acc.sum += grandTotal;
        if (grandTotal > acc.max) acc.max = grandTotal;
        if (grandTotal < acc.min) acc.min = grandTotal;
      }
    }
    return subjectsForTrim.map((s) => {
      const acc = accMap.get(s.code)!;
      return {
        subject: s,
        count: acc.count,
        avg: acc.count > 0 ? acc.sum / acc.count : 0,
        max: acc.count > 0 ? acc.max : 0,
        min: acc.count > 0 ? acc.min : 0,
      };
    });
  }, [subjectsForTrim, enrichedProfiles]);

  const handleProfilePatched = useCallback(
    (
      profileId: string,
      patch: Partial<Pick<AdminProfile, "name" | "reg_no" | "hasRecoveryPin" | "hasRecoveryKey" | "updated_at">>
    ) => {
      setData((prev) =>
        prev
          ? {
              ...prev,
              profiles: prev.profiles.map((p) => (p.id === profileId ? { ...p, ...patch } : p)),
            }
          : prev
      );
    },
    []
  );

  const handleSubjectSaved = useCallback(
    (profileId: string, subjectCode: string, savedRow: Partial<Marks>, updatedAt: string) => {
      setData((prev) => {
        if (!prev) return prev;
        const idx = prev.marks.findIndex(
          (m) => m.profile_id === profileId && m.subject_code === subjectCode
        );
        const nextRow: Marks = {
          profile_id: profileId,
          subject_code: subjectCode,
          cia1: savedRow.cia1 ?? null,
          cia2: savedRow.cia2 ?? null,
          class_participation: savedRow.class_participation ?? null,
          mcq1: savedRow.mcq1 ?? null,
          mcq2: savedRow.mcq2 ?? null,
          mcq3: savedRow.mcq3 ?? null,
          mcq4: savedRow.mcq4 ?? null,
          mcq5: savedRow.mcq5 ?? null,
          cia3: savedRow.cia3 ?? null,
          end_sem: savedRow.end_sem ?? null,
          updated_at: updatedAt,
        };
        const nextMarks =
          idx >= 0
            ? prev.marks.map((m, i) => (i === idx ? nextRow : m))
            : [...prev.marks, nextRow];
        return { ...prev, marks: nextMarks };
      });
    },
    []
  );

  const handleExtraSaved = useCallback(
    (profileId: string, type: ExtraKey, marksVal: number | null, updatedAt: string) => {
      setData((prev) => {
        if (!prev) return prev;
        const idx = prev.extraMarks.findIndex(
          (e) => e.profile_id === profileId && e.type === type
        );
        const nextItem = { profile_id: profileId, type, marks: marksVal, updated_at: updatedAt };
        const nextExtra =
          idx >= 0
            ? prev.extraMarks.map((e, i) => (i === idx ? nextItem : e))
            : [...prev.extraMarks, nextItem];
        return { ...prev, extraMarks: nextExtra };
      });
    },
    []
  );

  const handleDeviceToggled = useCallback((deviceId: string, revokedAt: string | null) => {
    setData((prev) =>
      prev
        ? {
            ...prev,
            devices: prev.devices.map((d) =>
              d.device_id === deviceId ? { ...d, revoked_at: revokedAt } : d
            ),
          }
        : prev
    );
  }, []);

  const handleProfileDeleted = useCallback((profileId: string) => {
    setSelectedProfileId(null);
    setData((prev) =>
      prev
        ? {
            ...prev,
            profiles: prev.profiles.filter((p) => p.id !== profileId),
            marks: prev.marks.filter((m) => m.profile_id !== profileId),
            extraMarks: prev.extraMarks.filter((e) => e.profile_id !== profileId),
            devices: prev.devices.filter((d) => d.profile_id !== profileId),
          }
        : prev
    );
  }, []);

  function handleExportCsv() {
    if (!data) return;
    const headers = [
      "Profile ID",
      "Name",
      "Reg No",
      `Trimester ${trimester} Avg`,
      ...subjectsForTrim.map((s) => `${s.code} (${s.short_name})`),
      "Recovery PIN",
      "Recovery Key",
      "Devices",
    ];
    const rows = filteredProfiles.map((item) => {
      const subjectScores = subjectsForTrim.map((s) => {
        const m = item.marksByCode?.get(s.code);
        return m ? computeGrade(m).grandTotal.toFixed(1) : "";
      });
      return [
        item.profile.id,
        item.profile.name ?? "",
        item.profile.reg_no ?? "",
        item.avg.toFixed(1),
        ...subjectScores,
        item.profile.hasRecoveryPin ? "Yes" : "No",
        item.profile.hasRecoveryKey ? "Yes" : "No",
        String(item.devices.length),
      ]
        .map(sanitizeCsvCell)
        .join(",");
    });

    const csv = [headers.map(sanitizeCsvCell).join(","), ...rows].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `scoretracker-trim${trimester}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const selectedProfile: AdminProfile | null =
    data?.profiles.find((p) => p.id === selectedProfileId) ?? null;

  if (loading) {
    return (
      <main className="mx-auto min-h-screen max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="skeleton mb-6 h-14 w-72 rounded-xl" />
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton h-24 rounded-2xl" />
          ))}
        </div>
        <div className="skeleton h-96 w-full rounded-2xl" />
      </main>
    );
  }

  if (error || !data) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
        <p className="font-mono text-sm text-rose-400">{error ?? "Unable to load admin data"}</p>
        <button
          type="button"
          onClick={loadOverview}
          className="mt-4 inline-flex h-9 items-center justify-center rounded-full border border-white/15 bg-white/5 px-5 text-sm text-white/80 hover:bg-white/10"
        >
          Retry
        </button>
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8">
      {/* Header */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-widest text-sky-300/75">
            Admin Console · Signed in as {username}
          </p>
          <h1 className="font-serif text-2xl font-bold text-white sm:text-3xl">
            Score Tracker Control Center
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshing}
            onClick={loadOverview}
            className="inline-flex h-8 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-3 font-mono text-xs text-white/80 transition-colors hover:bg-white/10 disabled:opacity-50"
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            disabled={filteredProfiles.length === 0}
            onClick={handleExportCsv}
            className="inline-flex h-8 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 font-mono text-xs text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Export CSV
          </button>
          <a
            href="/"
            className="inline-flex h-8 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-3 font-mono text-xs text-white/80 transition-colors hover:bg-white/10"
          >
            Student View
          </a>
          <button
            type="button"
            disabled={loggingOut}
            onClick={handleLogout}
            className="inline-flex h-8 items-center justify-center rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 font-mono text-xs text-rose-200 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
          >
            {loggingOut ? "Signing out…" : "Logout"}
          </button>
        </div>
      </header>

      {actionError && (
        <div className="mb-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-2.5 font-mono text-xs text-rose-300">
          {actionError}
        </div>
      )}

      {/* KPI Strip */}
      <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="glass-card--static rounded-2xl p-4">
          <p className="font-mono text-[10px] uppercase tracking-wider text-white/40">Students</p>
          <p className="mt-1 font-mono text-2xl font-bold text-white">{stats.total}</p>
          <p className="font-mono text-[11px] text-white/45">{stats.withMarksCount} with marks</p>
        </div>
        <div className="glass-card--static rounded-2xl p-4">
          <p className="font-mono text-[10px] uppercase tracking-wider text-white/40">
            Trim {trimester} Avg
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-sky-300">
            {stats.classAvg.toFixed(1)}
          </p>
          <p className="font-mono text-[11px] text-white/45">Active cohort /100</p>
        </div>
        <div className="glass-card--static rounded-2xl p-4">
          <p className="font-mono text-[10px] uppercase tracking-wider text-white/40">Devices</p>
          <p className="mt-1 font-mono text-2xl font-bold text-white">{stats.totalDevices}</p>
          <p className="font-mono text-[11px] text-white/45">{stats.revokedDevices} revoked</p>
        </div>
        <div className="glass-card--static rounded-2xl p-4">
          <p className="font-mono text-[10px] uppercase tracking-wider text-white/40">
            Unclaimed Legacy
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-amber-300">
            {stats.legacyDevices}
          </p>
          <p className="font-mono text-[11px] text-white/45">Pre-BFF devices</p>
        </div>
        <div className="glass-card--static col-span-2 rounded-2xl p-4 sm:col-span-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-white/40">
            Events (24h)
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-emerald-300">
            {stats.recentEvents}
          </p>
          <p className="font-mono text-[11px] text-white/45">Security audit log</p>
        </div>
      </section>

      {/* Tabs & Trimester Switcher */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex max-w-full flex-wrap gap-1 rounded-xl border border-white/10 bg-white/[0.04] p-1">
          {(
            [
              { key: "students", label: `Students (${filteredProfiles.length})` },
              { key: "subjects", label: "Subjects" },
              { key: "security", label: `Security Log (${data.securityEvents.length})` },
            ] as { key: TabKey; label: string }[]
          ).map((t) => (
            <button
              type="button"
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`inline-flex h-8 items-center justify-center rounded-lg px-3 font-mono text-xs font-semibold transition-colors sm:px-3.5 ${
                tab === t.key ? "bg-white/15 text-white" : "text-white/50 hover:text-white/80"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {(availableTrimesters.length ? availableTrimesters : [1, 2]).map((t) => (
            <button
              type="button"
              key={t}
              onClick={() => setTrimester(t)}
              className={`inline-flex h-8 items-center justify-center rounded-full border px-3 font-mono text-xs font-semibold transition-colors ${
                trimester === t
                  ? "border-sky-400/50 bg-sky-500/20 text-sky-200"
                  : "border-white/10 bg-white/[0.04] text-white/50 hover:text-white/80"
              }`}
            >
              Trimester {t}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: STUDENTS */}
      {tab === "students" && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, reg no, profile ID, or device ID…"
              className="glass-input h-10 flex-1 min-w-[240px] px-4 py-0 text-left text-sm"
              style={{ textAlign: "left" }}
            />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="h-10 rounded-xl border border-white/15 bg-[#0f1628] px-3 font-mono text-xs text-white/85"
            >
              <option value="avg_desc">Sort: Average ↓</option>
              <option value="updated_desc">Sort: Last Active ↓</option>
              <option value="name_asc">Sort: Name A–Z</option>
              <option value="reg_asc">Sort: Reg No</option>
            </select>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: "All" },
                { key: "active", label: "Has Marks" },
                { key: "unnamed", label: "Unnamed" },
                { key: "unprotected", label: "No PIN/Key" },
                { key: "legacy", label: "Legacy Device" },
              ] as { key: FilterKey; label: string }[]
            ).map((f) => (
              <button
                type="button"
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`inline-flex h-7 items-center justify-center rounded-full border px-3 font-mono text-[11px] transition-colors ${
                  filter === f.key
                    ? "border-sky-400/50 bg-sky-500/20 text-sky-200"
                    : "border-white/10 bg-white/[0.03] text-white/50 hover:text-white/80"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="glass-card--static overflow-hidden rounded-2xl">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-mono text-[10px] uppercase tracking-wider text-white/40">
                    <th className="px-4 py-3">Student</th>
                    <th className="px-4 py-3">Reg No</th>
                    <th className="px-4 py-3 text-right">Trim {trimester} Avg</th>
                    <th className="px-4 py-3 text-center">Subjects</th>
                    <th className="px-4 py-3">Recovery</th>
                    <th className="px-4 py-3 text-center">Devices</th>
                    <th className="px-4 py-3">Last Active</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProfiles.map((item) => (
                    <tr
                      key={item.profile.id}
                      className="border-b border-white/[0.05] transition-colors hover:bg-white/[0.03]"
                    >
                      <td className="px-4 py-3">
                        <p className="font-medium text-white">
                          {item.profile.name || (
                            <span className="italic text-white/35">Unnamed</span>
                          )}
                        </p>
                        <p className="font-mono text-[10px] text-white/30">
                          {item.profile.id.slice(0, 8)}…
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-white/75">
                        {item.profile.reg_no || "—"}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-sky-300">
                        {item.avg.toFixed(1)}
                        <span className="text-white/30">/100</span>
                      </td>
                      <td className="px-4 py-3 text-center font-mono text-white/70">
                        {item.enteredSubjects}/{subjectsForTrim.length}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {item.profile.hasRecoveryPin && (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                              PIN
                            </span>
                          )}
                          {item.profile.hasRecoveryKey && (
                            <span className="rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                              Key
                            </span>
                          )}
                          {!item.profile.hasRecoveryPin && !item.profile.hasRecoveryKey && (
                            <span className="rounded-full bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300/80">
                              None
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center font-mono text-white/70">
                        {item.devices.length}
                        {item.hasLegacyDevice && (
                          <span className="ml-1 text-[10px] text-amber-300" title="Legacy unclaimed">
                            *
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-white/45">
                        {item.lastSeen
                          ? new Date(item.lastSeen).toLocaleDateString()
                          : item.profile.created_date}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedProfileId(item.profile.id)}
                          className="inline-flex h-7 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-500/15 px-3 font-mono text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25"
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredProfiles.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-sm text-white/40">
                        No profiles match the current filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* TAB 2: SUBJECTS */}
      {tab === "subjects" && (
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {subjectStats.length === 0 && (
            <div className="col-span-full rounded-2xl border border-dashed border-white/10 py-12 text-center font-mono text-xs text-white/45">
              No subjects configured for Trimester {trimester}.
            </div>
          )}
          {subjectStats.map(({ subject, count, avg, max, min }) => {
            const color = getSubjectColor(subject.code);
            return (
              <div key={subject.code} className="glass-card--static rounded-2xl p-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold" style={{ color: color.accent }}>
                    {subject.code} · {subject.short_name}
                  </span>
                  <span className="font-mono text-[11px] text-white/45">{count} entered</span>
                </div>
                <h3 className="mt-1 truncate font-serif text-base font-semibold text-white">
                  {subject.full_name}
                </h3>
                <div className="mt-4 grid grid-cols-3 gap-2 text-center font-mono">
                  <div className="rounded-xl bg-white/[0.03] p-2">
                    <span className="block text-[9px] uppercase text-white/40">Avg</span>
                    <span className="text-sm font-bold text-white">{avg.toFixed(1)}</span>
                  </div>
                  <div className="rounded-xl bg-white/[0.03] p-2">
                    <span className="block text-[9px] uppercase text-emerald-400/70">High</span>
                    <span className="text-sm font-bold text-emerald-300">{max.toFixed(1)}</span>
                  </div>
                  <div className="rounded-xl bg-white/[0.03] p-2">
                    <span className="block text-[9px] uppercase text-rose-400/70">Low</span>
                    <span className="text-sm font-bold text-rose-300">{min.toFixed(1)}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* TAB 3: SECURITY LOG */}
      {tab === "security" && (
        <section className="glass-card--static overflow-hidden rounded-2xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[10px] uppercase tracking-wider text-white/40">
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Event</th>
                  <th className="px-4 py-3">Profile / Device</th>
                  <th className="px-4 py-3">IP Tag</th>
                  <th className="px-4 py-3">Details</th>
                </tr>
              </thead>
              <tbody>
                {data.securityEvents.map((ev) => {
                  const isBad =
                    ev.event_type.includes("failed") ||
                    ev.event_type.includes("rejected") ||
                    ev.event_type.includes("revoked") ||
                    ev.event_type.includes("deleted");
                  const isAdmin = ev.event_type.startsWith("admin_");
                  return (
                    <tr key={ev.id} className="border-b border-white/[0.05]">
                      <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-white/50">
                        {new Date(ev.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] ${
                            isBad
                              ? "bg-rose-500/15 text-rose-300"
                              : isAdmin
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {ev.event_type}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-white/60">
                        {ev.profile_id ? `p:${ev.profile_id.slice(0, 8)}` : "—"}
                        {ev.device_id ? ` d:${ev.device_id.slice(0, 8)}` : ""}
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-white/45">
                        {ev.ip_tag ?? "—"}
                      </td>
                      <td className="max-w-xs truncate px-4 py-2.5 text-[11px] text-white/45">
                        {Object.keys(ev.metadata ?? {}).length > 0
                          ? JSON.stringify(ev.metadata)
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
                {data.securityEvents.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-white/40">
                      No security events recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {selectedProfile && (
        <AdminProfileDrawer
          profile={selectedProfile}
          subjects={data.subjects}
          profileMarks={marksByProfile.listMap.get(selectedProfile.id) ?? []}
          profileExtraMarks={extraByProfile.get(selectedProfile.id) ?? []}
          devices={devicesByProfile.get(selectedProfile.id) ?? []}
          onClose={() => setSelectedProfileId(null)}
          onProfilePatched={handleProfilePatched}
          onSubjectSaved={handleSubjectSaved}
          onExtraSaved={handleExtraSaved}
          onDeviceToggled={handleDeviceToggled}
          onDeleted={handleProfileDeleted}
        />
      )}
    </main>
  );
}
