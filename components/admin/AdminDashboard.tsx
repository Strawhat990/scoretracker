"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { computeGrade, getDefaultSplitUp, hasEnteredMarks } from "@/lib/grading";
import { fetchWithTimeout, formatUserError } from "@/lib/device";
import { getSubjectColor } from "@/lib/subjectColors";
import { ExtraKey } from "@/lib/extraMarks";
import {
  Marks,
  Subject,
  SubjectComponent,
  SupportCategory,
  SupportQueryRecord,
  SupportStatus,
} from "@/types";
import StatusMark from "@/components/reactbits/StatusMark";
import RotatingBrandHeader from "@/components/RotatingBrandHeader";
import TrimesterSelect from "@/components/TrimesterSelect";
import GoogleIcon from "@/components/GoogleIcon";
import { AdminSkeleton } from "@/components/PageSkeletons";
import { AdminDevice, AdminOverviewData, AdminProfile } from "./types";

const AdminProfileDrawer = dynamic(() => import("./AdminProfileDrawer"), { ssr: false });

interface AdminDashboardProps {
  username: string;
}

type TabKey = "students" | "subjects" | "support" | "security";
type FilterKey = "all" | "active" | "unnamed" | "google" | "no_google" | "legacy";
type SupportFilterKey = "all" | SupportStatus;
type SortKey = "avg_desc" | "updated_desc" | "name_asc" | "reg_asc";

interface SupportStatsSummary {
  open: number;
  in_progress: number;
  resolved: number;
  total: number;
  truncated: boolean;
}

type AdminOverviewResponse = AdminOverviewData & {
  supportStats?: SupportStatsSummary;
  securityEventsTotal?: number;
};

interface AggregatedTrimSubject {
  subject: Subject;
  isCustom: boolean;
  archivedCount: number;
  isArchivedOnly: boolean;
}

const TEXT_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

const SUPPORT_CATEGORY_META: Record<
  SupportCategory,
  { label: string; badgeClass: string }
> = {
  bug: { label: "Bug", badgeClass: "border-rose-400/25 bg-rose-500/15 text-rose-300" },
  sync_recovery: {
    label: "Sync / Recovery",
    badgeClass: "border-amber-400/25 bg-amber-500/15 text-amber-300",
  },
  grading: {
    label: "Grading",
    badgeClass: "border-[#00C8FF]/35 bg-[#00C8FF]/15 text-[#5CE1FF]",
  },
  feature: { label: "Feature", badgeClass: "border-[#9B6BFF]/45 bg-[#9B6BFF]/20 text-[#B794FF]" },
  other: { label: "Other", badgeClass: "border-white/15 bg-white/10 text-white/70" },
};

const SUPPORT_STATUS_META: Record<
  SupportStatus,
  {
    label: string;
    markStatus: "pending" | "running" | "done";
    badgeClass: string;
    markColor: string;
  }
> = {
  open: {
    label: "Open",
    markStatus: "pending",
    badgeClass: "border-amber-400/30 bg-amber-500/15 text-amber-200",
    markColor: "#FBBF24",
  },
  in_progress: {
    label: "In Progress",
    markStatus: "running",
    badgeClass: "border-[#3B48F6]/50 bg-[#3B48F6]/25 text-white",
    markColor: "#5CE1FF",
  },
  resolved: {
    label: "Resolved",
    markStatus: "done",
    badgeClass: "border-emerald-400/30 bg-emerald-500/15 text-emerald-200",
    markColor: "#4ADE80",
  },
};

function getEffectiveSplitUp(subject: Subject): SubjectComponent[] {
  return Array.isArray(subject.split_up) && subject.split_up.length > 0
    ? subject.split_up
    : getDefaultSplitUp(subject.code);
}

import { sanitizeCsvCell } from "@/lib/csv";
export { sanitizeCsvCell };

interface SupportQueryCardProps {
  query: SupportQueryRecord;
  linkedProfile: AdminProfile | null;
  onOpenStudent: (profileId: string) => void;
  onUpdated: (updated: SupportQueryRecord) => void;
  onDeleted: (id: string) => void;
  onUnauthorized: () => void;
}

const SupportQueryCard = memo(function SupportQueryCard({
  query,
  linkedProfile,
  onOpenStudent,
  onUpdated,
  onDeleted,
  onUnauthorized,
}: SupportQueryCardProps) {
  const [statusDraft, setStatusDraft] = useState<SupportStatus>(query.status);
  const [notesDraft, setNotesDraft] = useState<string>(query.admin_notes ?? "");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setStatusDraft(query.status);
    setNotesDraft(query.admin_notes ?? "");
  }, [query.status, query.admin_notes, query.updated_at]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const categoryMeta = SUPPORT_CATEGORY_META[query.category] ?? SUPPORT_CATEGORY_META.other;
  const statusMeta = SUPPORT_STATUS_META[query.status] ?? SUPPORT_STATUS_META.open;
  const trimmedNotes = notesDraft.trim();
  const isDirty = statusDraft !== query.status || trimmedNotes !== (query.admin_notes ?? "").trim();

  async function handleCopyEmail() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(query.sender_email);
      } else {
        const el = document.createElement("textarea");
        el.value = query.sender_email;
        el.setAttribute("readonly", "");
        el.style.position = "absolute";
        el.style.left = "-9999px";
        document.body.appendChild(el);
        el.select();
        document.execCommand("copy");
        document.body.removeChild(el);
      }
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setFeedback({ type: "err", text: "Could not copy email to clipboard." });
    }
  }

  async function handleSaveUpdate() {
    setSaving(true);
    setFeedback(null);
    try {
      const normalizedNotes = trimmedNotes ? trimmedNotes : null;
      const res = await fetchWithTimeout(`/api/admin/support/${encodeURIComponent(query.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: statusDraft,
          adminNotes: normalizedNotes,
        }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "err", text: json?.error ?? "Failed to update query." });
        return;
      }
      const nextUpdatedAt = json?.query?.updated_at ?? json?.updatedAt ?? new Date().toISOString();
      const nextQuery: SupportQueryRecord = json?.query
        ? (json.query as SupportQueryRecord)
        : {
            ...query,
            status: statusDraft,
            admin_notes: normalizedNotes,
            resolved_at:
              statusDraft === "resolved" ? (query.resolved_at ?? nextUpdatedAt) : null,
            updated_at: nextUpdatedAt,
          };
      onUpdated(nextQuery);
      setFeedback({ type: "ok", text: "Saved ✓" });
    } catch (err: unknown) {
      setFeedback({ type: "err", text: formatUserError(err, "Network error saving update.") });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    setFeedback(null);
    try {
      const res = await fetchWithTimeout(`/api/admin/support/${encodeURIComponent(query.id)}`, {
        method: "DELETE",
      });
      if (res.status === 401) {
        setConfirmDelete(false);
        onUnauthorized();
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "err", text: json?.error ?? "Failed to delete query." });
        setConfirmDelete(false);
        return;
      }
      onDeleted(query.id);
    } catch (err: unknown) {
      setFeedback({ type: "err", text: formatUserError(err, "Network error deleting query.") });
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <article className="glass-card--static rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusMark
            status={statusMeta.markStatus}
            strike={false}
            size={16}
            color={statusMeta.markColor}
            doneColor="#4ADE80"
          />
          <span
            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${statusMeta.badgeClass}`}
          >
            {statusMeta.label}
          </span>
          <span
            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${categoryMeta.badgeClass}`}
          >
            {categoryMeta.label}
          </span>
          <span className="font-mono text-[10px] text-white/35">#{query.id.slice(0, 8)}</span>
        </div>

        <div className="text-right font-mono text-[11px] text-white/45">
          <span>{new Date(query.created_at).toLocaleString()}</span>
          {query.resolved_at && query.status === "resolved" && (
            <span className="block text-[10px] text-emerald-300/70">
              Resolved {new Date(query.resolved_at).toLocaleDateString()}
            </span>
          )}
        </div>
      </div>

      <h3 className="mt-3 font-serif text-base font-semibold text-white">{query.subject}</h3>
      <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-white/80">
        {query.message}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-white/10 bg-white/[0.025] px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-white">
            {query.sender_name || <span className="italic text-white/45">Anonymous</span>}
          </span>
          <span className="text-white/25">·</span>
          <span className="font-mono text-[11px] text-[#5CE1FF]">{query.sender_email}</span>
          <button
            type="button"
            onClick={handleCopyEmail}
            className="inline-flex h-6 items-center justify-center rounded-md border border-white/15 bg-white/5 px-2 font-mono text-[10px] text-white/75 transition-colors hover:bg-white/10 hover:text-white"
          >
            {copied ? "Copied ✓" : "Copy Email"}
          </button>
        </div>

        <div className="font-mono text-[11px] text-white/55">
          Reg: <span className="text-white/80">{query.reg_no || "—"}</span>
        </div>

        {query.profile_id && (
          <div className="ml-auto flex items-center gap-2">
            {linkedProfile ? (
              <button
                type="button"
                onClick={() => onOpenStudent(query.profile_id!)}
                className="inline-flex h-7 items-center justify-center rounded-lg border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-3 font-mono text-[11px] font-semibold text-white transition-colors hover:bg-[#3B48F6]/35"
              >
                Open Student
              </button>
            ) : (
              <span className="font-mono text-[10px] text-white/40">
                Linked profile deleted
              </span>
            )}
          </div>
        )}
      </div>

      <div className="mt-3 grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-[170px_1fr]">
        <label className="block">
          <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
            Status
          </span>
          <select
            aria-label={`Status for ${query.subject}`}
            value={statusDraft}
            onChange={(e) => {
              setStatusDraft(e.target.value as SupportStatus);
              setFeedback(null);
            }}
            className="h-9 w-full rounded-xl border border-white/12 bg-[#26252B] px-3 font-mono text-xs text-white"
          >
            <option value="open" className="bg-[#26252B] text-[#F4F4F6]">Open</option>
            <option value="in_progress" className="bg-[#26252B] text-[#F4F4F6]">In Progress</option>
            <option value="resolved" className="bg-[#26252B] text-[#F4F4F6]">Resolved</option>
          </select>
        </label>

        <label className="block">
          <span className="mb-1 flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-white/45">
            <span>Admin Notes</span>
            <span className="text-white/30">{notesDraft.length}/2000</span>
          </span>
          <textarea
            rows={2}
            maxLength={2000}
            value={notesDraft}
            onChange={(e) => {
              setNotesDraft(e.target.value);
              setFeedback(null);
            }}
            placeholder="Internal notes or resolution summary…"
            className="glass-input min-h-[60px] px-3 py-2 text-left text-xs font-normal"
            style={{ textAlign: "left" }}
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving || deleting}
            onClick={handleSaveUpdate}
            className="inline-flex h-8 items-center justify-center rounded-lg bg-[#3B48F6] px-3.5 font-mono text-[11px] font-semibold text-white transition-colors hover:bg-[#303CE0] disabled:opacity-40"
          >
            {saving ? "Saving…" : isDirty ? "Save Update*" : "Save Update"}
          </button>

          {!confirmDelete ? (
            <button
              type="button"
              disabled={saving || deleting}
              onClick={() => setConfirmDelete(true)}
              className="inline-flex h-8 items-center justify-center rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 font-mono text-[11px] text-rose-200 transition-colors hover:bg-rose-500/20 disabled:opacity-40"
            >
              Delete
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={deleting}
                onClick={handleDelete}
                className="inline-flex h-8 items-center justify-center rounded-lg border border-rose-400/40 bg-rose-500/25 px-3 font-mono text-[11px] font-semibold text-rose-100 hover:bg-rose-500/35 disabled:opacity-40"
              >
                {deleting ? "Deleting…" : "Confirm Delete"}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
                className="inline-flex h-8 items-center justify-center rounded-lg border border-white/15 bg-white/5 px-2.5 font-mono text-[11px] text-white/70 hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {feedback && (
          <p
            className={`font-mono text-xs ${
              feedback.type === "ok" ? "text-emerald-400" : "text-rose-400"
            }`}
          >
            {feedback.text}
          </p>
        )}
      </div>
    </article>
  );
});

const STUDENTS_PAGE_SIZE = 50;

interface EnrichedProfileRow {
  profile: AdminProfile;
  marks: Marks[];
  marksByCode: Map<string, Marks> | undefined;
  devices: AdminDevice[];
  subjectsByCode: Map<string, Subject>;
  totalTrimSubjects: number;
  hasCustomSubjects: boolean;
  avg: number;
  enteredSubjects: number;
  trimEvaluatedTotals: [string, number][];
  anyMarks: boolean;
  lastSeen: string | null;
  hasLegacyDevice: boolean;
}

const StudentRow = memo(function StudentRow({
  item,
  onManage,
}: {
  item: EnrichedProfileRow;
  onManage: (profileId: string) => void;
}) {
  return (
    <tr className="border-b border-white/[0.05] transition-colors hover:bg-white/[0.03]">
      <td className="px-4 py-3">
        <div className="flex items-center gap-1.5">
          <p className="font-medium text-white">
            {item.profile.name || <span className="italic text-white/35">Unnamed</span>}
          </p>
          {item.hasCustomSubjects && (
            <span className="rounded-full border border-[#9B6BFF]/45 bg-[#9B6BFF]/20 px-1.5 py-0.5 font-mono text-[9px] text-white">
              Custom
            </span>
          )}
        </div>
        <p className="font-mono text-[10px] text-white/30">{item.profile.id.slice(0, 8)}…</p>
      </td>
      <td className="px-4 py-3 font-mono text-white/75">{item.profile.reg_no || "—"}</td>
      <td className="px-4 py-3 text-right font-mono font-semibold text-[#B794FF]">
        {item.avg.toFixed(1)}
        <span className="text-white/30">/100</span>
      </td>
      <td className="px-4 py-3 text-center font-mono text-white/70">
        {item.enteredSubjects}/{item.totalTrimSubjects}
      </td>
      <td className="px-4 py-3">
        {item.profile.hasGoogleLink ? (
          <div
            className="flex flex-col items-start gap-0.5"
            title={[
              item.profile.googleEmail || "Google account linked",
              item.profile.googleLastLoginAt
                ? `Last login: ${new Date(item.profile.googleLastLoginAt).toLocaleString()}`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
              <GoogleIcon className="h-3 w-3 shrink-0" />
              Google
            </span>
            {item.profile.googleEmail && (
              <span className="max-w-[180px] truncate font-mono text-[10px] text-white/55">
                {item.profile.googleEmail}
              </span>
            )}
          </div>
        ) : (
          <span className="rounded-full bg-white/[0.06] px-2 py-0.5 font-mono text-[10px] text-white/35">
            Not linked
          </span>
        )}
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
          onClick={() => onManage(item.profile.id)}
          className="inline-flex h-7 items-center justify-center rounded-lg border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-3 font-mono text-[11px] font-semibold text-white hover:bg-[#3B48F6]/35"
        >
          Manage
        </button>
      </td>
    </tr>
  );
});

export default function AdminDashboard({ username }: AdminDashboardProps) {
  const router = useRouter();
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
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
  const [supportFilter, setSupportFilter] = useState<SupportFilterKey>("all");
  const [supportSearch, setSupportSearch] = useState("");
  const deferredSupportSearch = useDeferredValue(supportSearch);
  const [sortBy, setSortBy] = useState<SortKey>("avg_desc");
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [studentPage, setStudentPage] = useState(1);

  const handleManageProfile = useCallback((profileId: string) => {
    setSelectedProfileId(profileId);
  }, []);

  const handleUnauthorized = useCallback(() => {
    router.refresh();
  }, [router]);

  useEffect(() => {
    setStudentPage(1);
  }, [search, filter, sortBy, trimester]);

  const loadOverview = useCallback(async () => {
    setError(null);
    setActionError(null);
    setRefreshing(true);
    let sessionExpired = false;
    try {
      const res = await fetchWithTimeout("/api/admin/overview", {
        method: "GET",
      });
      if (res.status === 401) {
        sessionExpired = true;
        router.refresh();
        return;
      }
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error ?? "Failed to load admin overview");
      }
      setData(json as AdminOverviewResponse);
    } catch (err: unknown) {
      setError(formatUserError(err, "Failed to load admin dashboard"));
    } finally {
      if (!sessionExpired) {
        setLoading(false);
        setRefreshing(false);
      }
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
      if (res.status === 401) {
        router.refresh();
        return;
      }
      if (!res.ok) {
        throw new Error("Could not sign out cleanly. Try again.");
      }
      router.refresh();
    } catch (err: unknown) {
      setActionError(formatUserError(err, "Sign-out failed."));
      setLoggingOut(false);
    }
  }

  const aggregatedSubjectsForTrim = useMemo<AggregatedTrimSubject[]>(() => {
    const defaultCodes = new Set((data?.subjects ?? []).map((s) => s.code));
    const map = new Map<
      string,
      {
        subject: Subject;
        isCustom: boolean;
        hasActive: boolean;
        isCustomPreferred: boolean;
        archivedCount: number;
      }
    >();

    for (const s of data?.subjects ?? []) {
      if (s.trimester !== trimester) continue;
      map.set(s.code, {
        subject: s,
        isCustom: Boolean(s.is_custom),
        hasActive: true,
        isCustomPreferred: Boolean(s.is_custom),
        archivedCount: 0,
      });
    }

    for (const list of Object.values(data?.profileSubjects ?? {})) {
      for (const s of list) {
        if (s.trimester !== trimester) continue;
        const customFlag = Boolean(s.is_custom) || !defaultCodes.has(s.code);
        const existing = map.get(s.code);
        if (!s.is_archived) {
          if (!existing) {
            map.set(s.code, {
              subject: s,
              isCustom: customFlag,
              hasActive: true,
              isCustomPreferred: Boolean(s.is_custom),
              archivedCount: 0,
            });
          } else {
            if (!existing.hasActive || (Boolean(s.is_custom) && !existing.isCustomPreferred)) {
              existing.subject = s;
              existing.hasActive = true;
              existing.isCustomPreferred = Boolean(s.is_custom);
            }
            if (customFlag) existing.isCustom = true;
          }
        } else {
          if (!existing) {
            map.set(s.code, {
              subject: s,
              isCustom: customFlag,
              hasActive: false,
              isCustomPreferred: false,
              archivedCount: 1,
            });
          } else {
            existing.archivedCount += 1;
            if (customFlag) existing.isCustom = true;
          }
        }
      }
    }

    return [...map.values()]
      .map((entry) => ({
        subject: entry.subject,
        isCustom: entry.isCustom,
        archivedCount: entry.archivedCount,
        isArchivedOnly: !entry.hasActive && entry.archivedCount > 0,
      }))
      .sort(
        (a, b) =>
          Number(a.isArchivedOnly) - Number(b.isArchivedOnly) ||
          a.subject.sort_order - b.subject.sort_order ||
          TEXT_COLLATOR.compare(a.subject.code, b.subject.code)
      );
  }, [data?.subjects, data?.profileSubjects, trimester]);

  const availableTrimesters = useMemo(() => {
    const set = new Set<number>();
    for (const s of data?.subjects ?? []) {
      set.add(s.trimester);
    }
    for (const list of Object.values(data?.profileSubjects ?? {})) {
      for (const s of list) {
        set.add(s.trimester);
      }
    }
    return [...set].sort((a, b) => a - b);
  }, [data?.subjects, data?.profileSubjects]);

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

  const profileById = useMemo(() => {
    const map = new Map<string, AdminProfile>();
    for (const p of data?.profiles ?? []) {
      map.set(p.id, p);
    }
    return map;
  }, [data?.profiles]);

  const enrichedProfiles = useMemo(() => {
    if (!data) return [];
    const customMap = data.profileSubjects ?? {};
    return data.profiles.map((p) => {
      const pMarks = marksByProfile.listMap.get(p.id) ?? [];
      const pMarksByCode = marksByProfile.codeMap.get(p.id);
      const pDevices = devicesByProfile.get(p.id) ?? [];
      const rawCustomSubjects = customMap[p.id];
      const hasCustomSubjects = Array.isArray(rawCustomSubjects);
      const pSubjects = (hasCustomSubjects ? rawCustomSubjects : data.subjects).filter(
        (s) => !s.is_archived
      );
      const pSubjectsByCode = new Map<string, Subject>();
      for (const s of pSubjects) {
        pSubjectsByCode.set(s.code, s);
      }
      const pSubjectsForTrim = pSubjects.filter((s) => s.trimester === trimester);

      let totalPct = 0;
      let enteredSubjects = 0;
      const trimEvaluatedTotals: [string, number][] = [];
      for (const s of pSubjectsForTrim) {
        const row = pMarksByCode?.get(s.code);
        if (!row) continue;
        const splitUp = getEffectiveSplitUp(s);
        const g = computeGrade(row, splitUp);
        totalPct += g.percentage;
        if (g.evaluatedMax > 0) {
          enteredSubjects++;
          trimEvaluatedTotals.push([s.code, g.percentage]);
        }
      }
      const avg = pSubjectsForTrim.length > 0 ? totalPct / pSubjectsForTrim.length : 0;
      const anyMarks = pMarks.some((m) => {
        const subj = pSubjectsByCode.get(m.subject_code);
        return hasEnteredMarks(m, subj ? getEffectiveSplitUp(subj) : undefined);
      });
      let lastSeen: string | null = null;
      let hasLegacyDevice = false;
      for (const d of pDevices) {
        if (!lastSeen || d.last_seen_at > lastSeen) lastSeen = d.last_seen_at;
        if (!d.isClaimed && !d.revoked_at) hasLegacyDevice = true;
      }

      const searchText = [
        p.name ?? "",
        p.reg_no ?? "",
        p.googleEmail ?? "",
        p.id,
        ...pDevices.map((d) => d.device_id),
      ]
        .join("\0")
        .toLowerCase();

      return {
        profile: p,
        marks: pMarks,
        marksByCode: pMarksByCode,
        devices: pDevices,
        subjectsByCode: pSubjectsByCode,
        totalTrimSubjects: pSubjectsForTrim.length,
        hasCustomSubjects,
        avg,
        enteredSubjects,
        trimEvaluatedTotals,
        anyMarks,
        lastSeen,
        hasLegacyDevice,
        searchText,
      };
    });
  }, [data, marksByProfile, devicesByProfile, trimester]);

  const filteredProfiles = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return enrichedProfiles
      .filter((item) => {
        if (filter === "active" && !item.anyMarks) return false;
        if (filter === "unnamed" && (item.profile.name || item.profile.reg_no)) return false;
        if (filter === "google" && !item.profile.hasGoogleLink) return false;
        if (filter === "no_google" && item.profile.hasGoogleLink) return false;
        if (filter === "legacy" && !item.hasLegacyDevice) return false;

        if (!q) return true;
        return item.searchText.includes(q);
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

  const studentTotalPages = Math.max(1, Math.ceil(filteredProfiles.length / STUDENTS_PAGE_SIZE));
  const clampedStudentPage = Math.min(studentPage, studentTotalPages);
  const pagedProfiles = useMemo(() => {
    const start = (clampedStudentPage - 1) * STUDENTS_PAGE_SIZE;
    return filteredProfiles.slice(start, start + STUDENTS_PAGE_SIZE);
  }, [filteredProfiles, clampedStudentPage]);

  const stats = useMemo(() => {
    let withMarksCount = 0;
    let googleCount = 0;
    let trimActiveCount = 0;
    let trimAvgSum = 0;
    for (const item of enrichedProfiles) {
      if (item.anyMarks) withMarksCount++;
      if (item.profile.hasGoogleLink) googleCount++;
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
      googleCount,
      classAvg: trimActiveCount > 0 ? trimAvgSum / trimActiveCount : 0,
      totalDevices: devices.length,
      revokedDevices,
      legacyDevices,
      recentEvents,
    };
  }, [enrichedProfiles, data]);

  const supportQueries = useMemo(() => data?.supportQueries ?? [], [data?.supportQueries]);

  const supportCounts = useMemo(() => {
    if (data?.supportStats) {
      return {
        all: data.supportStats.total,
        open: data.supportStats.open,
        in_progress: data.supportStats.in_progress,
        resolved: data.supportStats.resolved,
      };
    }
    let open = 0;
    let inProgress = 0;
    let resolved = 0;
    for (const q of supportQueries) {
      if (q.status === "open") open++;
      else if (q.status === "in_progress") inProgress++;
      else if (q.status === "resolved") resolved++;
    }
    return {
      all: supportQueries.length,
      open,
      in_progress: inProgress,
      resolved,
    };
  }, [data?.supportStats, supportQueries]);

  const openSupportCount = data?.openSupportCount ?? (supportCounts.open + supportCounts.in_progress);

  const filteredSupportQueries = useMemo(() => {
    const q = deferredSupportSearch.trim().toLowerCase();
    return supportQueries.filter((item) => {
      if (supportFilter !== "all" && item.status !== supportFilter) return false;
      if (!q) return true;
      return (
        item.sender_email.toLowerCase().includes(q) ||
        (item.sender_name ?? "").toLowerCase().includes(q) ||
        (item.reg_no ?? "").toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q)
      );
    });
  }, [supportQueries, supportFilter, deferredSupportSearch]);

  const subjectStats = useMemo(() => {
    const accMap = new Map<string, { count: number; sum: number; min: number; max: number }>();
    for (const entry of aggregatedSubjectsForTrim) {
      accMap.set(entry.subject.code, { count: 0, sum: 0, min: Infinity, max: -Infinity });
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
    return aggregatedSubjectsForTrim.map((entry) => {
      const acc = accMap.get(entry.subject.code)!;
      return {
        subject: entry.subject,
        isCustom: entry.isCustom,
        archivedCount: entry.archivedCount,
        isArchivedOnly: entry.isArchivedOnly,
        count: acc.count,
        avg: acc.count > 0 ? acc.sum / acc.count : 0,
        max: acc.count > 0 ? acc.max : 0,
        min: acc.count > 0 ? acc.min : 0,
      };
    });
  }, [aggregatedSubjectsForTrim, enrichedProfiles]);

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
        const existingRow = idx >= 0 ? prev.marks[idx] : undefined;
        const mergedCustom =
          savedRow.custom_marks || existingRow?.custom_marks
            ? {
                ...(existingRow?.custom_marks ?? {}),
                ...(savedRow.custom_marks ?? {}),
              }
            : undefined;
        const nextRow: Marks = {
          profile_id: profileId,
          subject_code: subjectCode,
          cia1: "cia1" in savedRow ? (savedRow.cia1 ?? null) : (existingRow?.cia1 ?? null),
          cia2: "cia2" in savedRow ? (savedRow.cia2 ?? null) : (existingRow?.cia2 ?? null),
          class_participation:
            "class_participation" in savedRow
              ? (savedRow.class_participation ?? null)
              : (existingRow?.class_participation ?? null),
          mcq1: "mcq1" in savedRow ? (savedRow.mcq1 ?? null) : (existingRow?.mcq1 ?? null),
          mcq2: "mcq2" in savedRow ? (savedRow.mcq2 ?? null) : (existingRow?.mcq2 ?? null),
          mcq3: "mcq3" in savedRow ? (savedRow.mcq3 ?? null) : (existingRow?.mcq3 ?? null),
          mcq4: "mcq4" in savedRow ? (savedRow.mcq4 ?? null) : (existingRow?.mcq4 ?? null),
          mcq5: "mcq5" in savedRow ? (savedRow.mcq5 ?? null) : (existingRow?.mcq5 ?? null),
          cia3: "cia3" in savedRow ? (savedRow.cia3 ?? null) : (existingRow?.cia3 ?? null),
          end_sem: "end_sem" in savedRow ? (savedRow.end_sem ?? null) : (existingRow?.end_sem ?? null),
          ...(mergedCustom ? { custom_marks: mergedCustom } : {}),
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
    setData((prev) => {
      if (!prev) return prev;
      const nextProfileSubjects = { ...(prev.profileSubjects ?? {}) };
      delete nextProfileSubjects[profileId];
      return {
        ...prev,
        profiles: prev.profiles.filter((p) => p.id !== profileId),
        marks: prev.marks.filter((m) => m.profile_id !== profileId),
        extraMarks: prev.extraMarks.filter((e) => e.profile_id !== profileId),
        devices: prev.devices.filter((d) => d.profile_id !== profileId),
        profileSubjects: nextProfileSubjects,
        supportQueries: (prev.supportQueries ?? []).map((q) =>
          q.profile_id === profileId ? { ...q, profile_id: null } : q
        ),
      };
    });
  }, []);

  const handleSupportUpdated = useCallback((updated: SupportQueryRecord) => {
    setData((prev) => {
      if (!prev) return prev;
      const prevQueries = prev.supportQueries ?? [];
      const prevItem = prevQueries.find((q) => q.id === updated.id);
      const nextQueries = prevQueries.map((q) => (q.id === updated.id ? updated : q));
      let nextOpenCount = prev.openSupportCount ?? 0;
      const nextSupportStats = prev.supportStats ? { ...prev.supportStats } : undefined;
      if (prevItem && prevItem.status !== updated.status) {
        if (prevItem.status !== "resolved" && updated.status === "resolved") {
          nextOpenCount = Math.max(0, nextOpenCount - 1);
        } else if (prevItem.status === "resolved" && updated.status !== "resolved") {
          nextOpenCount += 1;
        }
        if (
          nextSupportStats &&
          (prevItem.status === "open" || prevItem.status === "in_progress" || prevItem.status === "resolved") &&
          (updated.status === "open" || updated.status === "in_progress" || updated.status === "resolved")
        ) {
          nextSupportStats[prevItem.status] = Math.max(0, nextSupportStats[prevItem.status] - 1);
          nextSupportStats[updated.status] += 1;
        }
      }
      return {
        ...prev,
        supportQueries: nextQueries,
        openSupportCount: nextOpenCount,
        ...(nextSupportStats ? { supportStats: nextSupportStats } : {}),
      };
    });
  }, []);

  const handleSupportDeleted = useCallback((id: string) => {
    setData((prev) => {
      if (!prev) return prev;
      const prevQueries = prev.supportQueries ?? [];
      const removed = prevQueries.find((q) => q.id === id);
      const nextQueries = prevQueries.filter((q) => q.id !== id);
      const nextOpenCount =
        removed && removed.status !== "resolved"
          ? Math.max(0, (prev.openSupportCount ?? 0) - 1)
          : (prev.openSupportCount ?? 0);
      const nextSupportStats = prev.supportStats ? { ...prev.supportStats } : undefined;
      if (
        removed &&
        nextSupportStats &&
        (removed.status === "open" || removed.status === "in_progress" || removed.status === "resolved")
      ) {
        nextSupportStats[removed.status] = Math.max(0, nextSupportStats[removed.status] - 1);
        nextSupportStats.total = Math.max(0, nextSupportStats.total - 1);
        nextSupportStats.truncated = nextSupportStats.total > nextQueries.length;
      }
      return {
        ...prev,
        supportQueries: nextQueries,
        openSupportCount: nextOpenCount,
        ...(nextSupportStats ? { supportStats: nextSupportStats } : {}),
      };
    });
  }, []);

  function handleExportCsv() {
    if (!data) return;
    const headers = [
      "Profile ID",
      "Name",
      "Reg No",
      `Trimester ${trimester} Avg`,
      ...aggregatedSubjectsForTrim.map(({ subject: s, isArchivedOnly }) =>
        isArchivedOnly ? `${s.code} (${s.short_name}) [Archived]` : `${s.code} (${s.short_name})`
      ),
      "Recovery PIN",
      "Recovery Key",
      "Google Linked",
      "Google Email",
      "Devices",
    ];
    const rows = filteredProfiles.map((item) => {
      const subjectScores = aggregatedSubjectsForTrim.map(({ subject: s }) => {
        const m = item.marksByCode?.get(s.code);
        if (!m) return "";
        const subj = item.subjectsByCode.get(s.code);
        if (subj && subj.trimester !== trimester) return "";
        const grade = computeGrade(m, getEffectiveSplitUp(subj ?? s));
        return grade.evaluatedMax > 0 ? grade.percentage.toFixed(1) : "";
      });
      return [
        item.profile.id,
        item.profile.name ?? "",
        item.profile.reg_no ?? "",
        item.avg.toFixed(1),
        ...subjectScores,
        item.profile.hasRecoveryPin ? "Yes" : "No",
        item.profile.hasRecoveryKey ? "Yes" : "No",
        item.profile.hasGoogleLink ? "Yes" : "No",
        item.profile.googleEmail ?? "",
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const selectedProfile: AdminProfile | null =
    data?.profiles.find((p) => p.id === selectedProfileId) ?? null;

  if (loading) {
    return <AdminSkeleton />;
  }

  if (error || !data) {
    return (
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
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
    <main id="main-content" tabIndex={-1} className="mx-auto min-h-screen max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8">
      {/* Header */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1.5">
          <RotatingBrandHeader as="div" size="sm" showSubtitle={false} />
          <p className="font-mono text-[11px] uppercase tracking-widest text-[#B794FF]">
            Admin Console · Signed in as {username}
          </p>
          <h1 className="font-display text-2xl font-extrabold tracking-[-0.025em] text-white sm:text-3xl">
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
          <Link
            href="/"
            className="inline-flex h-8 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-3 font-mono text-xs text-white/80 transition-colors hover:bg-white/10"
          >
            Student View
          </Link>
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
          <p className="font-mono text-[11px] text-white/45">
            {stats.withMarksCount} with marks · {stats.googleCount} Google
          </p>
        </div>
        <div className="glass-card--static rounded-2xl p-4">
          <p className="font-mono text-[10px] uppercase tracking-wider text-white/40">
            Trim {trimester} Avg
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#B794FF]">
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
      <div className="relative z-30 mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex max-w-full flex-wrap gap-1 rounded-xl border border-white/10 bg-white/[0.04] p-1">
          {(
            [
              { key: "students", label: `Students (${filteredProfiles.length})` },
              { key: "subjects", label: "Subjects" },
              { key: "support", label: `Support (${openSupportCount})` },
              { key: "security", label: `Security Log (${data.securityEventsTotal ?? data.securityEvents.length})` },
            ] as { key: TabKey; label: string }[]
          ).map((t) => {
            const hasAlertBadge = t.key === "support" && openSupportCount > 0;
            return (
              <button
                type="button"
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 font-mono text-xs font-semibold transition-colors sm:px-3.5 ${
                  tab === t.key
                    ? "bg-[#3B48F6] text-white"
                    : hasAlertBadge
                    ? "text-amber-200 hover:bg-amber-500/10 hover:text-amber-100"
                    : "text-white/60 hover:text-white"
                }`}
              >
                <span>{t.label}</span>
                {hasAlertBadge && (
                  <span
                    aria-hidden="true"
                    className="inline-block h-2 w-2 rounded-full bg-amber-400"
                  />
                )}
              </button>
            );
          })}
        </div>

        {(tab === "students" || tab === "subjects") && (
          <TrimesterSelect
            trimesters={availableTrimesters.length ? availableTrimesters : [1, 2]}
            value={trimester}
            onChange={setTrimester}
            align="right"
            size="sm"
            ariaLabel="Select Trimester"
          />
        )}
      </div>

      {/* TAB 1: STUDENTS */}
      {tab === "students" && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              aria-label="Search students"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, reg no, profile ID, or device ID…"
              className="glass-input h-10 flex-1 min-w-[240px] px-4 py-0 text-left text-sm"
              style={{ textAlign: "left" }}
            />
            <select
              aria-label="Sort students"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="h-10 rounded-xl border border-white/12 bg-[#26252B] px-3 font-mono text-xs text-white"
            >
              <option value="avg_desc" className="bg-[#26252B] text-[#F4F4F6]">Sort: Average ↓</option>
              <option value="updated_desc" className="bg-[#26252B] text-[#F4F4F6]">Sort: Last Active ↓</option>
              <option value="name_asc" className="bg-[#26252B] text-[#F4F4F6]">Sort: Name A–Z</option>
              <option value="reg_asc" className="bg-[#26252B] text-[#F4F4F6]">Sort: Reg No</option>
            </select>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: "All" },
                { key: "active", label: "Has Marks" },
                { key: "unnamed", label: "Unnamed" },
                { key: "google", label: `Google (${stats.googleCount})` },
                { key: "no_google", label: "No Google" },
                { key: "legacy", label: "Legacy Device" },
              ] as { key: FilterKey; label: string }[]
            ).map((f) => (
              <button
                type="button"
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`inline-flex h-7 items-center justify-center rounded-full border px-3 font-mono text-[11px] transition-colors ${
                  filter === f.key
                    ? "border-[#3B48F6]/65 bg-[#3B48F6] text-white"
                    : "border-white/10 bg-[#2C2B30] text-[#A8A8B3] hover:text-white"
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
                    <th className="px-4 py-3">Google</th>
                    <th className="px-4 py-3 text-center">Devices</th>
                    <th className="px-4 py-3">Last Active</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedProfiles.map((item) => (
                    <StudentRow
                      key={item.profile.id}
                      item={item}
                      onManage={handleManageProfile}
                    />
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
            {filteredProfiles.length > STUDENTS_PAGE_SIZE && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-4 py-2.5 font-mono text-[11px] text-white/60">
                <span>
                  Showing {(clampedStudentPage - 1) * STUDENTS_PAGE_SIZE + 1}–
                  {Math.min(clampedStudentPage * STUDENTS_PAGE_SIZE, filteredProfiles.length)} of{" "}
                  {filteredProfiles.length}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={clampedStudentPage <= 1}
                    onClick={() => setStudentPage((p) => Math.max(1, p - 1))}
                    className="inline-flex h-7 items-center rounded-lg border border-white/15 bg-white/[0.04] px-2.5 text-white/75 hover:bg-white/10 disabled:opacity-40"
                  >
                    Prev
                  </button>
                  <span>
                    Page {clampedStudentPage}/{studentTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={clampedStudentPage >= studentTotalPages}
                    onClick={() => setStudentPage((p) => Math.min(studentTotalPages, p + 1))}
                    className="inline-flex h-7 items-center rounded-lg border border-white/15 bg-white/[0.04] px-2.5 text-white/75 hover:bg-white/10 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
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
          {subjectStats.map(({ subject, isCustom, archivedCount, isArchivedOnly, count, avg, max, min }) => {
            const color = getSubjectColor(subject.code, subject.color_hex);
            return (
              <div
                key={subject.code}
                className={`glass-card--static rounded-2xl p-4 ${isArchivedOnly ? "opacity-75" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-semibold" style={{ color: color.accent }}>
                      {subject.code} · {subject.short_name}
                    </span>
                    {isCustom && (
                      <span className="rounded-full border border-[#9B6BFF]/45 bg-[#9B6BFF]/20 px-1.5 py-0.5 font-mono text-[9px] text-white">
                        Custom
                      </span>
                    )}
                    {isArchivedOnly ? (
                      <span className="rounded-full border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] text-amber-200">
                        Archived
                      </span>
                    ) : archivedCount > 0 ? (
                      <span className="rounded-full border border-amber-400/20 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] text-amber-200/80">
                        {archivedCount} archived
                      </span>
                    ) : null}
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-white/45">{count} entered</span>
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

      {/* TAB 3: SUPPORT QUERIES */}
      {tab === "support" && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={supportSearch}
              onChange={(e) => setSupportSearch(e.target.value)}
              placeholder="Search email, name, reg no, subject, or message…"
              className="glass-input h-10 flex-1 min-w-[240px] px-4 py-0 text-left text-sm"
              style={{ textAlign: "left" }}
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: `All (${supportCounts.all})` },
                { key: "open", label: `Open (${supportCounts.open})` },
                { key: "in_progress", label: `In Progress (${supportCounts.in_progress})` },
                { key: "resolved", label: `Resolved (${supportCounts.resolved})` },
              ] as { key: SupportFilterKey; label: string }[]
            ).map((f) => (
              <button
                type="button"
                key={f.key}
                onClick={() => setSupportFilter(f.key)}
                className={`inline-flex h-7 items-center justify-center rounded-full border px-3 font-mono text-[11px] transition-colors ${
                  supportFilter === f.key
                    ? "border-[#3B48F6]/65 bg-[#3B48F6] text-white"
                    : "border-white/10 bg-[#2C2B30] text-[#A8A8B3] hover:text-white"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {(data.supportStats?.truncated ||
            (data.supportStats && data.supportStats.total > supportQueries.length)) && (
            <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2 font-mono text-[11px] text-amber-200">
              Showing latest {supportQueries.length} of {data.supportStats.total} support queries (
              {openSupportCount} open or in progress total).
            </div>
          )}

          {filteredSupportQueries.length === 0 ? (
            <div className="glass-card--static rounded-2xl border border-dashed border-white/10 py-12 text-center font-mono text-xs text-white/45">
              {supportQueries.length === 0
                ? "No student support queries submitted yet."
                : "No support queries match the current filter."}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSupportQueries.map((q) => (
                <SupportQueryCard
                  key={q.id}
                  query={q}
                  linkedProfile={q.profile_id ? (profileById.get(q.profile_id) ?? null) : null}
                  onOpenStudent={handleManageProfile}
                  onUpdated={handleSupportUpdated}
                  onDeleted={handleSupportDeleted}
                  onUnauthorized={handleUnauthorized}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: SECURITY LOG */}
      {tab === "security" && (
        <section className="space-y-3">
          {typeof data.securityEventsTotal === "number" &&
            data.securityEventsTotal > data.securityEvents.length && (
              <div className="rounded-xl border border-white/15 bg-white/[0.04] px-3.5 py-2 font-mono text-[11px] text-white/70">
                Showing latest {data.securityEvents.length} of {data.securityEventsTotal} security
                events.
              </div>
            )}
          <div className="glass-card--static overflow-hidden rounded-2xl">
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
                              ? "bg-[#9B6BFF]/25 text-[#B794FF]"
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
          </div>
        </section>
      )}

      {selectedProfile && (
        <AdminProfileDrawer
          profile={selectedProfile}
          subjects={data.profileSubjects?.[selectedProfile.id] ?? data.subjects}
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
