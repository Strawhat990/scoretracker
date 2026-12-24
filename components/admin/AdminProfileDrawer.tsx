"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useOriginTransition } from "@/components/useOriginTransition";
import {
  EXTRA_ITEM_BY_KEY,
  ExtraKey,
  createEmptyExtraMarksMap,
  getExtraItemsForTrimester,
  isExtraKey,
} from "@/lib/extraMarks";
import { fetchWithTimeout, formatUserError } from "@/lib/device";
import {
  LEGACY_MARK_KEYS,
  MCQ_FIELDS,
  computeGrade,
  computeSubItemsScore,
  getDefaultSplitUp,
  getSubItemKeys,
} from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import { Marks, Subject, SubjectComponent } from "@/types";
import MarkInput from "@/components/MarkInput";
import TrimesterSelect from "@/components/TrimesterSelect";
import GoogleIcon from "@/components/GoogleIcon";
import { AdminDevice, AdminExtraMark, AdminProfile } from "./types";

interface AdminProfileDrawerProps {
  profile: AdminProfile;
  subjects: Subject[];
  profileMarks: Marks[];
  profileExtraMarks: AdminExtraMark[];
  devices: AdminDevice[];
  onClose: () => void;
  onProfilePatched: (
    profileId: string,
    patch: Partial<Pick<AdminProfile, "name" | "reg_no" | "hasRecoveryPin" | "hasRecoveryKey" | "updated_at">>
  ) => void;
  onSubjectSaved: (profileId: string, subjectCode: string, savedRow: Partial<Marks>, updatedAt: string) => void;
  onExtraSaved: (profileId: string, type: ExtraKey, marks: number | null, updatedAt: string) => void;
  onDeviceToggled: (deviceId: string, revokedAt: string | null) => void;
  onDeleted: (profileId: string) => void;
}

const LEGACY_TOP_KEYS = new Set<string>([
  ...LEGACY_MARK_KEYS,
  ...MCQ_FIELDS,
]);

function getEffectiveSplitUp(subject: Subject): SubjectComponent[] {
  return Array.isArray(subject.split_up) && subject.split_up.length > 0
    ? subject.split_up
    : getDefaultSplitUp(subject.code);
}

function readDraftField(marks: Partial<Marks>, key: string): number | null {
  if (LEGACY_TOP_KEYS.has(key)) {
    const legacyVal = (marks as Record<string, unknown>)[key];
    if (typeof legacyVal === "number" && Number.isFinite(legacyVal)) {
      return legacyVal;
    }
    if (legacyVal === null) return null;
  }
  const customVal = marks.custom_marks?.[key];
  return typeof customVal === "number" && Number.isFinite(customVal) ? customVal : null;
}

function writeDraftField(
  marks: Partial<Marks>,
  key: string,
  val: number | null
): Partial<Marks> {
  if (LEGACY_TOP_KEYS.has(key)) {
    return { ...marks, [key]: val };
  }
  return {
    ...marks,
    custom_marks: {
      ...(marks.custom_marks ?? {}),
      [key]: val,
    },
  };
}

interface DrawerSubjectCardProps {
  subject: Subject;
  marks: Partial<Marks>;
  isDirty: boolean;
  isSaving: boolean;
  notice?: { type: "ok" | "err"; text: string };
  onUpdateField: (code: string, fieldKey: string, val: number | null) => void;
  onUpdateSubItem: (code: string, comp: SubjectComponent, subKey: string, val: number | null) => void;
  onSave: (code: string) => void;
}

const DrawerSubjectCard = memo(function DrawerSubjectCard({
  subject: s,
  marks: m,
  isDirty,
  isSaving,
  notice,
  onUpdateField,
  onUpdateSubItem,
  onSave,
}: DrawerSubjectCardProps) {
  const splitUp = useMemo(() => getEffectiveSplitUp(s), [s]);
  const grade = useMemo(() => computeGrade(m, splitUp), [m, splitUp]);
  const color = useMemo(() => getSubjectColor(s.code, s.color_hex), [s.code, s.color_hex]);
  const isArchived = Boolean(s.is_archived);
  const subItemComps = useMemo(
    () => splitUp.filter((comp) => comp.subItems && comp.subItems.count > 0),
    [splitUp]
  );

  return (
    <div
      className={`rounded-xl border p-3.5 ${
        isArchived
          ? "border-amber-400/20 bg-white/[0.015] opacity-80"
          : isDirty
          ? "border-amber-400/35 bg-amber-500/[0.03]"
          : "border-white/10 bg-white/[0.025]"
      }`}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold" style={{ color: color.accent }}>
              {s.code} · {s.short_name}
            </span>
            {s.is_custom && (
              <span className="rounded-full border border-[#9B6BFF]/40 bg-[#9B6BFF]/20 px-1.5 py-0.5 font-mono text-[9px] text-white">
                Custom
              </span>
            )}
            {isArchived && (
              <span className="rounded-full border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] text-amber-200">
                Archived · Read-only
              </span>
            )}
            {isDirty && (
              <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] text-amber-200">
                Unsaved
              </span>
            )}
          </div>
          <p className="truncate text-xs text-white/70">{s.full_name}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-xs font-semibold text-white">
            {grade.grandTotal.toFixed(1)}/{grade.totalMax}
            {grade.totalMax !== 100 && (
              <span className="ml-1 text-[10px] font-normal text-white/50">
                ({grade.percentage.toFixed(1)}%)
              </span>
            )}
          </span>
          {!isArchived && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => onSave(s.code)}
              className="inline-flex h-7 items-center justify-center rounded-lg border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-2.5 font-mono text-[11px] font-semibold text-white hover:bg-[#3B48F6]/35 disabled:opacity-40"
            >
              {isSaving ? "…" : "Save"}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {splitUp.map((comp) => {
          const hasSub = Boolean(comp.subItems && comp.subItems.count > 0);
          return (
            <label key={comp.key} className="flex flex-col justify-between">
              <span
                className="mb-1 block truncate font-mono text-[10px] text-white/45"
                title={`${comp.label} (max ${comp.maxRaw}, weight ${comp.weight})`}
              >
                {comp.shortLabel || comp.label} /{comp.maxRaw}
                {comp.weight !== comp.maxRaw ? ` (w${comp.weight})` : ""}
              </span>
              <MarkInput
                ariaLabel={`${s.code} ${comp.label}`}
                disabled={isArchived || hasSub}
                value={readDraftField(m, comp.key)}
                max={comp.maxRaw}
                step={0.5}
                onChange={(val) => onUpdateField(s.code, comp.key, val)}
                className="glass-input px-1.5 py-1.5 text-xs disabled:opacity-60"
              />
            </label>
          );
        })}
      </div>

      {subItemComps.map((comp) => {
        const sub = comp.subItems!;
        const subKeys = getSubItemKeys(comp);
        const prefix = sub.labelPrefix ?? "Item ";
        const parentScore = readDraftField(m, comp.key);
        return (
          <div
            key={`${comp.key}-subs`}
            className="mt-2.5 border-t border-white/5 pt-2.5"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-white/50">
                {comp.label} Sub-items ({sub.count} × /{sub.maxEach})
              </span>
              <span className="font-mono text-[10px] text-white/60">
                {parentScore != null ? parentScore.toFixed(1) : "—"} /{comp.maxRaw}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {subKeys.map((sk, idx) => (
                <label key={sk} className="flex flex-col justify-between">
                  <span className="mb-1 block font-mono text-[9px] text-white/45">
                    {prefix}{idx + 1} /{sub.maxEach}
                  </span>
                  <MarkInput
                    ariaLabel={`${s.code} ${comp.label} ${prefix}${idx + 1}`}
                    disabled={isArchived}
                    value={readDraftField(m, sk)}
                    max={sub.maxEach}
                    step={0.5}
                    onChange={(val) => onUpdateSubItem(s.code, comp, sk, val)}
                    className="glass-input px-1 py-1 text-xs disabled:opacity-60"
                  />
                </label>
              ))}
            </div>
          </div>
        );
      })}

      {notice && (
        <p
          className={`mt-2 font-mono text-[11px] ${
            notice.type === "err" ? "text-rose-400" : "text-emerald-400"
          }`}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
});

export default function AdminProfileDrawer({
  profile,
  subjects,
  profileMarks,
  profileExtraMarks,
  devices,
  onClose,
  onProfilePatched,
  onSubjectSaved,
  onExtraSaved,
  onDeviceToggled,
  onDeleted,
}: AdminProfileDrawerProps) {
  const router = useRouter();
  const [name, setName] = useState(profile.name ?? "");
  const [regNo, setRegNo] = useState(profile.reg_no ?? "");
  const [newPin, setNewPin] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [syncCode, setSyncCode] = useState<string | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);

  const [trimesterTab, setTrimesterTab] = useState<number>(1);
  const [draftMarks, setDraftMarks] = useState<Record<string, Partial<Marks>>>({});
  const [dirtySubjects, setDirtySubjects] = useState<Set<string>>(new Set());
  const [savingSubjects, setSavingSubjects] = useState<Set<string>>(() => new Set());
  const [savingAll, setSavingAll] = useState(false);
  const [subjectNotice, setSubjectNotice] = useState<
    Record<string, { type: "ok" | "err"; text: string }>
  >({});

  const [draftExtra, setDraftExtra] = useState<Record<ExtraKey, number | null>>(
    () => createEmptyExtraMarksMap()
  );
  const [dirtyExtra, setDirtyExtra] = useState<Set<ExtraKey>>(new Set());
  const [savingExtras, setSavingExtras] = useState<Set<string>>(() => new Set());
  const [extraNotice, setExtraNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [deviceBusy, setDeviceBusy] = useState<string | null>(null);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const profileDirty =
    name !== (profile.name ?? "") ||
    regNo !== (profile.reg_no ?? "") ||
    newPin !== "";
  const hasUnsavedChanges =
    profileDirty || dirtySubjects.size > 0 || dirtyExtra.size > 0;
  const hasUnsavedRef = useRef(hasUnsavedChanges);
  hasUnsavedRef.current = hasUnsavedChanges;

  const { panelRef, backdropRef, requestClose: animatedClose } = useOriginTransition({
    onClose,
    slideFromRight: true,
    handleEscape: false,
  });

  const requestClose = useCallback(() => {
    if (hasUnsavedRef.current) {
      setConfirmDiscard(true);
      return;
    }
    animatedClose();
  }, [animatedClose]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    setName(profile.name ?? "");
    setRegNo(profile.reg_no ?? "");
    setNewPin("");
    setProfileMsg(null);
    setSyncCode(null);
    setDeleteConfirm("");
    setDeleteError(null);
    setDeviceError(null);
    setExtraNotice(null);
    setConfirmDiscard(false);

    const bySubject = new Map<string, Marks>();
    for (const m of profileMarks) {
      bySubject.set(m.subject_code, m);
    }
    const mMap: Record<string, Partial<Marks>> = {};
    for (const s of subjects) {
      const found = bySubject.get(s.code);
      mMap[s.code] = found
        ? { ...found, custom_marks: { ...(found.custom_marks ?? {}) } }
        : { custom_marks: {} };
    }
    setDraftMarks(mMap);
    setDirtySubjects(new Set());
    setSubjectNotice({});
    const activeTrims = [
      ...new Set(subjects.filter((s) => !s.is_archived).map((s) => s.trimester)),
    ].sort((a, b) => a - b);
    const fallbackTrims = [...new Set(subjects.map((s) => s.trimester))].sort((a, b) => a - b);
    const nextTrims = activeTrims.length > 0 ? activeTrims : fallbackTrims;
    if (nextTrims.length > 0 && !nextTrims.includes(trimesterTab)) {
      setTrimesterTab(nextTrims[0]);
    }

    const extraMap = createEmptyExtraMarksMap();
    for (const em of profileExtraMarks) {
      if (isExtraKey(em.type)) {
        extraMap[em.type] = em.marks ?? null;
      }
    }
    setDraftExtra(extraMap);
    setDirtyExtra(new Set());
    // Reset drafts only when switching to a different student profile
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id]);

  async function patchProfile(payload: Record<string, unknown>, successText: string) {
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const res = await fetchWithTimeout(`/api/admin/profiles/${encodeURIComponent(profile.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        router.refresh();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProfileMsg({ type: "err", text: data?.error ?? "Update failed" });
        return;
      }
      setNewPin("");
      setProfileMsg({ type: "ok", text: successText });
      setConfirmDiscard(false);
      const patch: Partial<Pick<AdminProfile, "name" | "reg_no" | "hasRecoveryPin" | "hasRecoveryKey" | "updated_at">> = {
        updated_at: data.updatedAt ?? new Date().toISOString(),
      };
      if ("name" in payload) {
        const nextName = (payload.name as string | null) ?? null;
        patch.name = nextName;
        setName(nextName ?? "");
      }
      if ("reg_no" in payload) {
        const rawReg = (payload.reg_no as string | null) ?? null;
        const normalizedReg = rawReg ? rawReg.toUpperCase() : null;
        patch.reg_no = normalizedReg;
        setRegNo(normalizedReg ?? "");
      }
      if (payload.clearRecoveryPin) patch.hasRecoveryPin = false;
      else if (payload.recoveryPin) patch.hasRecoveryPin = true;
      if (payload.clearRecoveryKey) patch.hasRecoveryKey = false;
      onProfilePatched(profile.id, patch);
    } catch (err: unknown) {
      setProfileMsg({ type: "err", text: formatUserError(err, "Network error") });
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (newPin && !/^\d{4,6}$/.test(newPin)) {
      setProfileMsg({ type: "err", text: "Recovery PIN must be 4–6 digits." });
      return;
    }
    await patchProfile(
      {
        name: name.trim() || null,
        reg_no: regNo.trim() ? regNo.trim().toUpperCase() : null,
        ...(newPin ? { recoveryPin: newPin } : {}),
      },
      "Profile updated"
    );
  }

  async function handleGenerateSyncCode() {
    setSyncLoading(true);
    setProfileMsg(null);
    try {
      const res = await fetchWithTimeout(
        `/api/admin/profiles/${encodeURIComponent(profile.id)}/sync-code`,
        { method: "POST" }
      );
      if (res.status === 401) {
        router.refresh();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.code) {
        setProfileMsg({ type: "err", text: data?.error ?? "Could not generate code" });
        return;
      }
      setSyncCode(data.code);
    } catch (err: unknown) {
      setProfileMsg({ type: "err", text: formatUserError(err, "Network error") });
    } finally {
      setSyncLoading(false);
    }
  }

  const archivedSet = useMemo(() => {
    const s = new Set<string>();
    for (const subj of subjects) {
      if (subj.is_archived) s.add(subj.code);
    }
    return s;
  }, [subjects]);

  const updateDraftField = useCallback((code: string, fieldKey: string, val: number | null) => {
    if (archivedSet.has(code)) return;
    setDraftMarks((prev) => ({
      ...prev,
      [code]: writeDraftField(prev[code] ?? {}, fieldKey, val),
    }));
    setDirtySubjects((prev) => new Set(prev).add(code));
    setConfirmDiscard(false);
  }, [archivedSet]);

  const updateSubItemField = useCallback((
    code: string,
    comp: SubjectComponent,
    subKey: string,
    val: number | null
  ) => {
    if (archivedSet.has(code)) return;
    const sub = comp.subItems;
    if (!sub) return;
    const subKeys = getSubItemKeys(comp);

    setDraftMarks((prev) => {
      const updated = writeDraftField(prev[code] ?? {}, subKey, val);
      const subValues: Record<string, number | null> = {};
      for (const sk of subKeys) {
        subValues[sk] = readDraftField(updated, sk);
      }
      const rollup = computeSubItemsScore(
        subValues,
        { ...sub, keys: subKeys },
        comp.maxRaw
      );
      return {
        ...prev,
        [code]: writeDraftField(updated, comp.key, rollup),
      };
    });
    setDirtySubjects((prev) => new Set(prev).add(code));
    setConfirmDiscard(false);
  }, [archivedSet]);

  async function handleSaveSubject(code: string): Promise<boolean> {
    const m = draftMarks[code] ?? {};
    const subj = subjects.find((s) => s.code === code);
    if (subj?.is_archived) return false;
    const splitUp = subj ? getEffectiveSplitUp(subj) : getDefaultSplitUp(code);
    setSavingSubjects((prev) => new Set(prev).add(code));
    setSubjectNotice((prev) => {
      const next = { ...prev };
      delete next[code];
      return next;
    });
    try {
      const payload: Partial<Marks> = {};
      const customMarksPatch: Record<string, number | null> = {};

      for (const comp of splitUp) {
        let compRaw = readDraftField(m, comp.key);

        if (comp.subItems && comp.subItems.count > 0) {
          const sub = comp.subItems;
          const subKeys = getSubItemKeys(comp);
          const subValues: Record<string, number | null> = {};
          let anySubEntered = false;

          for (const sk of subKeys) {
            const rawSub = readDraftField(m, sk);
            const clampedSub =
              rawSub != null ? Math.max(0, Math.min(rawSub, sub.maxEach)) : null;
            subValues[sk] = clampedSub;
            if (clampedSub != null) anySubEntered = true;

            if (LEGACY_TOP_KEYS.has(sk)) {
              (payload as Record<string, unknown>)[sk] = clampedSub;
            } else {
              customMarksPatch[sk] = clampedSub;
            }
          }

          if (anySubEntered) {
            compRaw = computeSubItemsScore(
              subValues,
              { ...sub, keys: subKeys },
              comp.maxRaw
            );
          }
        }

        const clampedComp =
          compRaw != null ? Math.max(0, Math.min(compRaw, comp.maxRaw)) : null;
        if (LEGACY_TOP_KEYS.has(comp.key)) {
          (payload as Record<string, unknown>)[comp.key] = clampedComp;
        } else {
          customMarksPatch[comp.key] = clampedComp;
        }
      }

      if (Object.keys(customMarksPatch).length > 0) {
        payload.custom_marks = customMarksPatch;
      }

      const res = await fetchWithTimeout(
        `/api/admin/profiles/${encodeURIComponent(profile.id)}/marks/${encodeURIComponent(code)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      if (res.status === 401) {
        router.refresh();
        return false;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubjectNotice((prev) => ({
          ...prev,
          [code]: { type: "err", text: data?.error ?? "Save failed" },
        }));
        return false;
      }
      setSubjectNotice((prev) => ({
        ...prev,
        [code]: { type: "ok", text: "Saved ✓" },
      }));
      setDirtySubjects((prev) => {
        const next = new Set(prev);
        next.delete(code);
        return next;
      });
      onSubjectSaved(profile.id, code, data?.marks ?? payload, data.updatedAt ?? new Date().toISOString());
      return true;
    } catch (err: unknown) {
      setSubjectNotice((prev) => ({
        ...prev,
        [code]: { type: "err", text: formatUserError(err, "Network error") },
      }));
      return false;
    } finally {
      setSavingSubjects((prev) => {
        const next = new Set(prev);
        next.delete(code);
        return next;
      });
    }
  }

  const saveSubjectHandlerRef = useRef(handleSaveSubject);
  saveSubjectHandlerRef.current = handleSaveSubject;
  const handleSaveSubjectStable = useCallback((code: string) => {
    void saveSubjectHandlerRef.current(code);
  }, []);

  async function handleSaveExtra(type: ExtraKey, value: number | null): Promise<boolean> {
    setSavingExtras((prev) => new Set(prev).add(type));
    setExtraNotice(null);
    const label = EXTRA_ITEM_BY_KEY[type].adminLabel;
    try {
      const res = await fetchWithTimeout(
        `/api/admin/profiles/${encodeURIComponent(profile.id)}/extra-marks/${encodeURIComponent(type)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ marks: value }),
        }
      );
      if (res.status === 401) {
        router.refresh();
        return false;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setExtraNotice({ type: "err", text: data?.error ?? `Failed to save ${label}` });
        return false;
      }
      setDirtyExtra((prev) => {
        const next = new Set(prev);
        next.delete(type);
        return next;
      });
      setExtraNotice({ type: "ok", text: `${label} saved ✓` });
      onExtraSaved(profile.id, type, value, data.updatedAt ?? new Date().toISOString());
      return true;
    } catch (err: unknown) {
      setExtraNotice({ type: "err", text: formatUserError(err, "Network error") });
      return false;
    } finally {
      setSavingExtras((prev) => {
        const next = new Set(prev);
        next.delete(type);
        return next;
      });
    }
  }

  async function handleSaveAllDirtyMarks() {
    setSavingAll(true);
    try {
      await Promise.all([
        ...Array.from(dirtySubjects).map((code) => handleSaveSubject(code)),
        ...Array.from(dirtyExtra).map((extraType) =>
          handleSaveExtra(extraType, draftExtra[extraType] ?? null)
        ),
      ]);
    } finally {
      setSavingAll(false);
    }
  }

  async function handleToggleDevice(device: AdminDevice) {
    setDeviceBusy(device.device_id);
    setDeviceError(null);
    try {
      const res = await fetchWithTimeout(`/api/admin/devices/${encodeURIComponent(device.device_id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revoked: !device.revoked_at }),
      });
      if (res.status === 401) {
        router.refresh();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDeviceError(data?.error ?? "Failed to update device status.");
        return;
      }
      onDeviceToggled(device.device_id, data.revoked_at ?? null);
    } catch (err: unknown) {
      setDeviceError(formatUserError(err, "Network error updating device."));
    } finally {
      setDeviceBusy(null);
    }
  }

  async function handleDeleteProfile() {
    if (deleteConfirm !== "DELETE") return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetchWithTimeout(`/api/admin/profiles/${encodeURIComponent(profile.id)}`, {
        method: "DELETE",
      });
      if (res.status === 401) {
        router.refresh();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDeleteError(data?.error ?? "Failed to delete profile.");
        return;
      }
      onDeleted(profile.id);
    } catch (err: unknown) {
      setDeleteError(formatUserError(err, "Network error deleting profile."));
    } finally {
      setDeleting(false);
    }
  }

  const trimesters = useMemo(
    () => [...new Set(subjects.map((s) => s.trimester))].sort((a, b) => a - b),
    [subjects]
  );
  const effectiveTrimester =
    trimesters.length === 0 || trimesters.includes(trimesterTab)
      ? trimesterTab
      : trimesters[0];
  const visibleSubjects = useMemo(
    () =>
      subjects
        .filter((s) => s.trimester === effectiveTrimester)
        .sort(
          (a, b) =>
            Number(Boolean(a.is_archived)) - Number(Boolean(b.is_archived)) ||
            a.sort_order - b.sort_order
        ),
    [subjects, effectiveTrimester]
  );
  const visibleExtraItems = getExtraItemsForTrimester(effectiveTrimester);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        ref={backdropRef}
        className="absolute inset-0 bg-black/70"
        onClick={requestClose}
      />
      <aside
        ref={panelRef as React.RefObject<HTMLElement>}
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-profile-drawer-title"
        className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-white/10 bg-[#2C2B30]/98 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-widest text-[#B794FF]">
              Student Record
            </p>
            <h2 id="admin-profile-drawer-title" className="truncate font-serif text-xl font-bold text-white">
              {profile.name || "Unnamed Student"}{" "}
              {profile.reg_no && (
                <span className="font-mono text-sm font-normal text-white/55">
                  ({profile.reg_no})
                </span>
              )}
            </h2>
            <p className="mt-0.5 truncate font-mono text-[11px] text-white/35">
              ID: {profile.id}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={requestClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/55 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg aria-hidden="true" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {confirmDiscard && hasUnsavedChanges && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/25 bg-amber-500/15 px-4 py-3 text-xs text-amber-100 sm:px-6">
            <span>You have unsaved edits in this drawer. Discard them?</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="inline-flex h-7 items-center justify-center rounded-lg border border-white/20 px-2.5 font-mono text-[11px] text-white hover:bg-white/10"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => animatedClose({ force: true })}
                className="inline-flex h-7 items-center justify-center rounded-lg bg-rose-500/30 px-2.5 font-mono text-[11px] font-semibold text-rose-100 hover:bg-rose-500/45"
              >
                Discard &amp; Close
              </button>
            </div>
          </div>
        )}

        {/* Scrollable body */}
        <div className="flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
          {/* 1. Profile & Recovery Controls */}
          <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <h3 className="mb-3 font-mono text-xs font-semibold uppercase tracking-wider text-white/70">
              Profile & Recovery
            </h3>
            <form onSubmit={handleSaveProfile} className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-[11px] text-white/45">Name</span>
                <input
                  name="studentName"
                  type="text"
                  autoComplete="off"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Student name"
                  className="glass-input px-3 py-2 text-left text-sm"
                  style={{ textAlign: "left" }}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] text-white/45">Reg No.</span>
                <input
                  name="studentRegNo"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={regNo}
                  onChange={(e) => setRegNo(e.target.value)}
                  placeholder="e.g. 2410506"
                  className="glass-input px-3 py-2 text-left text-sm"
                  style={{ textAlign: "left" }}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] text-white/45">
                  Set New PIN {profile.hasRecoveryPin && "(set ✓)"}
                </span>
                <input
                  name="studentNewPin"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={6}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))}
                  placeholder="4–6 digits"
                  className="glass-input px-3 py-2 text-left text-sm"
                  style={{ textAlign: "left" }}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
                {profile.hasGoogleLink ? (
                  <span
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-500/12 px-2.5 font-mono text-[11px] text-emerald-200"
                    title={
                      profile.googleLastLoginAt
                        ? `Last Google login: ${new Date(profile.googleLastLoginAt).toLocaleString()}`
                        : undefined
                    }
                  >
                    <GoogleIcon className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Google linked{profile.googleEmail ? ` · ${profile.googleEmail}` : ""}
                      {profile.googleLastLoginAt
                        ? ` · ${new Date(profile.googleLastLoginAt).toLocaleDateString()}`
                        : ""}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 font-mono text-[11px] text-white/45">
                    Not signed in with Google
                  </span>
                )}
                <button
                  type="submit"
                  disabled={profileSaving}
                  className="inline-flex h-8 items-center justify-center rounded-lg bg-[#3B48F6] px-3.5 font-mono text-[11px] font-semibold text-white hover:bg-[#303CE0] disabled:opacity-40"
                >
                  {profileSaving ? "Saving…" : "Save Profile"}
                </button>
                {profile.hasRecoveryPin && (
                  <button
                    type="button"
                    disabled={profileSaving}
                    onClick={() => patchProfile({ clearRecoveryPin: true }, "Recovery PIN cleared")}
                    className="inline-flex h-8 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 font-mono text-[11px] text-amber-300 hover:bg-amber-500/20"
                  >
                    Clear PIN
                  </button>
                )}
                {profile.hasRecoveryKey && (
                  <button
                    type="button"
                    disabled={profileSaving}
                    onClick={() => patchProfile({ clearRecoveryKey: true }, "Backup key revoked")}
                    className="inline-flex h-8 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 font-mono text-[11px] text-amber-300 hover:bg-amber-500/20"
                  >
                    Revoke Recovery Key
                  </button>
                )}
                <button
                  type="button"
                  disabled={syncLoading}
                  onClick={handleGenerateSyncCode}
                  className="inline-flex h-8 items-center justify-center rounded-lg border border-white/15 bg-white/5 px-3 font-mono text-[11px] text-white/80 hover:bg-white/10 sm:ml-auto"
                >
                  {syncLoading ? "Generating…" : "Generate 6-Digit Sync Code"}
                </button>
              </div>
            </form>

            {syncCode && (
              <div className="mt-3 flex items-center justify-between rounded-xl border border-[#9B6BFF]/40 bg-[#9B6BFF]/15 px-4 py-2.5">
                <span className="text-xs text-white">One-time sync code (10 min):</span>
                <span className="font-mono text-lg font-bold tracking-[0.25em] text-white">
                  {syncCode}
                </span>
              </div>
            )}

            {profileMsg && (
              <p
                className={`mt-2.5 font-mono text-xs ${
                  profileMsg.type === "ok" ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {profileMsg.text}
              </p>
            )}
          </section>

          {/* 2. Marks Editor */}
          <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <div className="relative z-20 mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-white/70">
                  Subject Marks
                </h3>
                {(dirtySubjects.size > 0 || dirtyExtra.size > 0) && (
                  <button
                    type="button"
                    disabled={savingAll}
                    onClick={handleSaveAllDirtyMarks}
                    className="inline-flex h-7 items-center justify-center rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 font-mono text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    {savingAll
                      ? "Saving all…"
                      : `Save All (${dirtySubjects.size + dirtyExtra.size})`}
                  </button>
                )}
              </div>
              <TrimesterSelect
                trimesters={trimesters.length > 0 ? trimesters : [effectiveTrimester]}
                value={effectiveTrimester}
                onChange={setTrimesterTab}
                align="right"
                size="sm"
                compact
                disabled={trimesters.length === 0}
                ariaLabel="Select Trimester"
              />
            </div>

            {visibleSubjects.length === 0 ? (
              <p className="rounded-xl border border-dashed border-white/10 py-6 text-center font-mono text-xs text-white/40">
                No subjects configured for this student.
              </p>
            ) : (
              <div className="space-y-3">
                {visibleSubjects.map((s) => (
                  <DrawerSubjectCard
                    key={s.code}
                    subject={s}
                    marks={draftMarks[s.code] ?? {}}
                    isDirty={!s.is_archived && dirtySubjects.has(s.code)}
                    isSaving={savingSubjects.has(s.code)}
                    notice={subjectNotice[s.code]}
                    onUpdateField={updateDraftField}
                    onUpdateSubItem={updateSubItemField}
                    onSave={handleSaveSubjectStable}
                  />
                ))}
              </div>
            )}

            {/* Extra Marks */}
            {visibleExtraItems.length > 0 && (
              <div className="mt-4 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-2">
                {visibleExtraItems.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-end gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-3"
                  >
                    <label className="flex-1">
                      <span className="mb-1 block font-mono text-[10px] text-white/50">
                        {item.adminLabel} /{item.max} {dirtyExtra.has(item.key) && "•"}
                      </span>
                      <MarkInput
                        ariaLabel={`Trimester ${item.trimester} ${item.adminLabel}`}
                        value={draftExtra[item.key] ?? null}
                        max={item.max}
                        step={0.5}
                        onChange={(val) => {
                          setDraftExtra((prev) => ({ ...prev, [item.key]: val }));
                          setDirtyExtra((prev) => new Set(prev).add(item.key));
                          setConfirmDiscard(false);
                        }}
                        className="glass-input h-8 py-0 text-xs"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={savingExtras.has(item.key)}
                      onClick={() => handleSaveExtra(item.key, draftExtra[item.key] ?? null)}
                      className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/5 px-3 font-mono text-[11px] text-white/80 hover:bg-white/10"
                    >
                      {savingExtras.has(item.key) ? "…" : "Save"}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {extraNotice && (
              <p
                className={`mt-2 font-mono text-[11px] ${
                  extraNotice.type === "err" ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {extraNotice.text}
              </p>
            )}
          </section>

          {/* 3. Linked Devices */}
          <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <h3 className="mb-3 font-mono text-xs font-semibold uppercase tracking-wider text-white/70">
              Linked Devices ({devices.length})
            </h3>
            {deviceError && (
              <p className="mb-2.5 font-mono text-xs text-rose-400">{deviceError}</p>
            )}
            {devices.length === 0 ? (
              <p className="text-xs text-white/40">No devices attached to this profile.</p>
            ) : (
              <div className="space-y-2">
                {devices.map((d) => (
                  <div
                    key={d.device_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <code className="font-mono text-[11px] text-white/80">
                          {d.device_id}
                        </code>
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-[9px] uppercase ${
                            d.revoked_at
                              ? "bg-rose-500/15 text-rose-300"
                              : d.isClaimed
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {d.revoked_at ? "Revoked" : d.isClaimed ? "Secured" : "Legacy"}
                        </span>
                      </div>
                      <p className="mt-0.5 font-mono text-[10px] text-white/40">
                        Last seen: {new Date(d.last_seen_at).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={deviceBusy === d.device_id}
                      onClick={() => handleToggleDevice(d)}
                      className={`inline-flex h-7 items-center justify-center rounded-lg border px-2.5 font-mono text-[11px] ${
                        d.revoked_at
                          ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                          : "border-rose-400/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                      }`}
                    >
                      {deviceBusy === d.device_id
                        ? "…"
                        : d.revoked_at
                        ? "Restore"
                        : "Revoke"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4. Danger Zone */}
          <section className="rounded-2xl border border-rose-500/20 bg-rose-500/[0.05] p-4">
            <h3 className="mb-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-rose-300">
              Danger Zone
            </h3>
            <p className="mb-3 text-xs text-white/50">
              Permanently deletes this profile, all marks, and all linked devices. Type{" "}
              <code className="font-mono text-rose-300">DELETE</code> to confirm.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder="Type DELETE"
                className="glass-input h-8 max-w-[160px] px-3 py-0 text-left text-xs"
                style={{ textAlign: "left" }}
              />
              <button
                type="button"
                disabled={deleteConfirm !== "DELETE" || deleting}
                onClick={handleDeleteProfile}
                className="inline-flex h-8 items-center justify-center rounded-lg border border-rose-400/35 bg-rose-500/20 px-3.5 font-mono text-xs font-semibold text-rose-200 hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {deleting ? "Deleting…" : "Delete Profile"}
              </button>
            </div>
            {deleteError && (
              <p className="mt-2 font-mono text-xs text-rose-400">{deleteError}</p>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
