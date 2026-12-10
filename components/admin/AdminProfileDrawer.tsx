"use client";

import { useCallback, useEffect, useState } from "react";
import {
  EXTRA_ITEM_BY_KEY,
  ExtraKey,
  createEmptyExtraMarksMap,
  getExtraItemsForTrimester,
  isExtraKey,
} from "@/lib/extraMarks";
import { formatUserError } from "@/lib/device";
import { MAX, computeGrade } from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { validateProfilePin } from "@/lib/uiValidation";
import { Marks, Subject } from "@/types";
import MarkInput from "@/components/MarkInput";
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

const SCORE_FIELDS: {
  key: keyof Pick<Marks, "cia1" | "cia2" | "class_participation" | "cia3" | "end_sem">;
  label: string;
  max: number;
}[] = [
  { key: "cia1", label: "CIA 1", max: MAX.cia1 },
  { key: "cia2", label: "CIA 2", max: MAX.cia2 },
  { key: "class_participation", label: "CP", max: MAX.class_participation },
  { key: "cia3", label: "CIA 3", max: MAX.cia3 },
  { key: "end_sem", label: "End Sem", max: MAX.end_sem_scaled },
];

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
  useBodyScrollLock(true);

  const [name, setName] = useState(profile.name ?? "");
  const [regNo, setRegNo] = useState(profile.reg_no ?? "");
  const [newPin, setNewPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [syncCode, setSyncCode] = useState<string | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);

  const [trimesterTab, setTrimesterTab] = useState<number>(1);
  const [draftMarks, setDraftMarks] = useState<Record<string, Partial<Marks>>>({});
  const [dirtySubjects, setDirtySubjects] = useState<Set<string>>(new Set());
  const [savingSubject, setSavingSubject] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [subjectNotice, setSubjectNotice] = useState<
    Record<string, { type: "ok" | "err"; text: string }>
  >({});

  const [draftExtra, setDraftExtra] = useState<Record<ExtraKey, number | null>>(
    () => createEmptyExtraMarksMap()
  );
  const [dirtyExtra, setDirtyExtra] = useState<Set<ExtraKey>>(new Set());
  const [savingExtra, setSavingExtra] = useState<string | null>(null);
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

  const requestClose = useCallback(() => {
    if (hasUnsavedChanges) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [hasUnsavedChanges, onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestClose]);

  useEffect(() => {
    setName(profile.name ?? "");
    setRegNo(profile.reg_no ?? "");
    setNewPin("");
    setPinError(null);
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
      mMap[s.code] = found ? { ...found } : {};
    }
    setDraftMarks(mMap);
    setDirtySubjects(new Set());
    setSubjectNotice({});

    const extraMap = createEmptyExtraMarksMap();
    for (const em of profileExtraMarks) {
      if (isExtraKey(em.type)) {
        extraMap[em.type] = em.marks ?? null;
      }
    }
    setDraftExtra(extraMap);
    setDirtyExtra(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id]);

  async function patchProfile(payload: Record<string, unknown>, successText: string) {
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const res = await fetch(`/api/admin/profiles/${encodeURIComponent(profile.id)}`, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProfileMsg({ type: "err", text: data?.error ?? "Update failed" });
        return;
      }
      setNewPin("");
      setPinError(null);
      setProfileMsg({ type: "ok", text: successText });
      setConfirmDiscard(false);
      const patch: Partial<Pick<AdminProfile, "name" | "reg_no" | "hasRecoveryPin" | "hasRecoveryKey" | "updated_at">> = {
        updated_at: data.updatedAt ?? new Date().toISOString(),
      };
      if ("name" in payload) patch.name = (payload.name as string | null) ?? null;
      if ("reg_no" in payload) patch.reg_no = (payload.reg_no as string | null) ?? null;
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
    const pinCheck = validateProfilePin(newPin);
    if (pinCheck) {
      setPinError(pinCheck);
      setProfileMsg({ type: "err", text: pinCheck });
      return;
    }
    await patchProfile(
      {
        name: name.trim() || null,
        reg_no: regNo.trim() || null,
        ...(newPin ? { recoveryPin: newPin } : {}),
      },
      "Profile updated"
    );
  }

  async function handleGenerateSyncCode() {
    setSyncLoading(true);
    setProfileMsg(null);
    try {
      const res = await fetch(`/api/admin/profiles/${encodeURIComponent(profile.id)}/sync-code`, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });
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

  function updateDraftField(code: string, field: keyof Marks, val: number | null) {
    setDraftMarks((prev) => ({
      ...prev,
      [code]: { ...(prev[code] ?? {}), [field]: val },
    }));
    setDirtySubjects((prev) => new Set(prev).add(code));
    setConfirmDiscard(false);
  }

  function updateMcqField(code: string, mcqKey: keyof Marks, val: number | null) {
    setDraftMarks((prev) => {
      const cur = { ...(prev[code] ?? {}), [mcqKey]: val };
      let total = 0;
      let any = false;
      for (let i = 1; i <= 5; i++) {
        const score = cur[`mcq${i}` as keyof Marks] as number | null | undefined;
        if (score != null) {
          total += score / 5;
          any = true;
        }
      }
      cur.class_participation = any ? Number(total.toFixed(1)) : null;
      return { ...prev, [code]: cur };
    });
    setDirtySubjects((prev) => new Set(prev).add(code));
    setConfirmDiscard(false);
  }

  async function handleSaveSubject(code: string): Promise<boolean> {
    const m = draftMarks[code] ?? {};
    setSavingSubject(code);
    setSubjectNotice((prev) => {
      const next = { ...prev };
      delete next[code];
      return next;
    });
    try {
      const payload = {
        cia1: m.cia1 ?? null,
        cia2: m.cia2 ?? null,
        class_participation: m.class_participation ?? null,
        mcq1: m.mcq1 ?? null,
        mcq2: m.mcq2 ?? null,
        mcq3: m.mcq3 ?? null,
        mcq4: m.mcq4 ?? null,
        mcq5: m.mcq5 ?? null,
        cia3: m.cia3 ?? null,
        end_sem: m.end_sem != null ? Math.min(m.end_sem, MAX.end_sem_scaled) : null,
      };
      const res = await fetch(
        `/api/admin/profiles/${encodeURIComponent(profile.id)}/marks/${encodeURIComponent(code)}`,
        {
          method: "PUT",
          credentials: "include",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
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
      onSubjectSaved(profile.id, code, payload, data.updatedAt ?? new Date().toISOString());
      return true;
    } catch (err: unknown) {
      setSubjectNotice((prev) => ({
        ...prev,
        [code]: { type: "err", text: formatUserError(err, "Network error") },
      }));
      return false;
    } finally {
      setSavingSubject(null);
    }
  }

  async function handleSaveExtra(type: ExtraKey, value: number | null): Promise<boolean> {
    setSavingExtra(type);
    setExtraNotice(null);
    const label = EXTRA_ITEM_BY_KEY[type].adminLabel;
    try {
      const res = await fetch(
        `/api/admin/profiles/${encodeURIComponent(profile.id)}/extra-marks/${encodeURIComponent(type)}`,
        {
          method: "PUT",
          credentials: "include",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ marks: value }),
        }
      );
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
      setSavingExtra(null);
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
      const res = await fetch(`/api/admin/devices/${encodeURIComponent(device.device_id)}`, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revoked: !device.revoked_at }),
      });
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
      const res = await fetch(`/api/admin/profiles/${encodeURIComponent(profile.id)}`, {
        method: "DELETE",
        credentials: "include",
        cache: "no-store",
      });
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

  const visibleSubjects = subjects.filter((s) => s.trimester === trimesterTab);
  const visibleExtraItems = getExtraItemsForTrimester(trimesterTab);
  const trimesters = [...new Set(subjects.map((s) => s.trimester))].sort();

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="modal-backdrop-enter absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={requestClose}
      />
      <aside className="drawer-panel-enter relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-white/15 bg-[#0b1020]/95 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/15 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="font-mono text-xs leading-4 uppercase tracking-[0.06em] text-sky-300">
              Student Record
            </p>
            <h2 className="mt-1 truncate font-sans text-2xl leading-8 font-bold tracking-[-0.02em] text-white">
              {profile.name || "Unnamed Student"}{" "}
              {profile.reg_no && (
                <span className="font-mono text-sm leading-5 font-medium text-white/75">
                  ({profile.reg_no})
                </span>
              )}
            </h2>
            <p className="mt-1 truncate font-mono text-xs leading-4 text-white/65">
              ID: {profile.id}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={requestClose}
            className="btn-press inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {confirmDiscard && hasUnsavedChanges && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-400/30 bg-amber-500/15 px-4 py-3 text-sm leading-5 text-amber-100 sm:px-6">
            <span>You have unsaved edits in this drawer. Discard them?</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-white/25 px-4 py-2 font-mono text-xs leading-4 font-semibold text-white hover:bg-white/10"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl bg-rose-500/35 px-4 py-2 font-mono text-xs leading-4 font-bold text-rose-100 hover:bg-rose-500/50"
              >
                Discard &amp; Close
              </button>
            </div>
          </div>
        )}

        {/* Scrollable body */}
        <div className="dark-scroll flex-1 space-y-6 overflow-y-auto overscroll-contain p-4 sm:p-6">
          {/* 1. Profile & Recovery Controls */}
          <section className="rounded-2xl border border-white/15 bg-white/[0.03] p-6">
            <h3 className="mb-4 font-mono text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/85">
              Profile &amp; Recovery
            </h3>
            <form onSubmit={handleSaveProfile} className="grid gap-4 sm:grid-cols-3">
              <label className="block">
                <span className="mb-2 block text-xs leading-4 font-semibold text-white/80">Name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Student name"
                  className="glass-input px-3 py-2 text-left text-sm"
                  style={{ textAlign: "left" }}
                />
              </label>
              <label className="block">
                <span className="mb-2 block text-xs leading-4 font-semibold text-white/80">Reg No.</span>
                <input
                  type="text"
                  value={regNo}
                  onChange={(e) => setRegNo(e.target.value)}
                  placeholder="e.g. 2410506"
                  className="glass-input px-3 py-2 text-left text-sm"
                  style={{ textAlign: "left" }}
                />
              </label>
              <div>
                <label className="block">
                  <span className="mb-2 block text-xs leading-4 font-semibold text-white/80">
                    Set New PIN {profile.hasRecoveryPin && "(set ✓)"}
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    aria-invalid={Boolean(pinError)}
                    value={newPin}
                    onChange={(e) => {
                      setNewPin(e.target.value.replace(/\D/g, ""));
                      setPinError(null);
                    }}
                    onBlur={() => setPinError(validateProfilePin(newPin))}
                    placeholder="4–6 digits"
                    className={`glass-input px-3 py-2 text-left text-sm${
                      pinError ? " glass-input--error" : ""
                    }`}
                    style={{ textAlign: "left" }}
                  />
                </label>
                {pinError && (
                  <p role="alert" className="mt-1 text-xs leading-4 text-rose-300">
                    {pinError}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
                <button
                  type="submit"
                  disabled={profileSaving}
                  className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 font-mono text-xs leading-4 font-bold text-[#0A0E1A] hover:opacity-90 disabled:opacity-40"
                >
                  {profileSaving ? "Saving…" : "Save Profile"}
                </button>
                {profile.hasRecoveryPin && (
                  <button
                    type="button"
                    disabled={profileSaving}
                    onClick={() => patchProfile({ clearRecoveryPin: true }, "Recovery PIN cleared")}
                    className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/15 px-4 py-2 font-mono text-xs leading-4 font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    Clear PIN
                  </button>
                )}
                {profile.hasRecoveryKey && (
                  <button
                    type="button"
                    disabled={profileSaving}
                    onClick={() => patchProfile({ clearRecoveryKey: true }, "Backup key revoked")}
                    className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/15 px-4 py-2 font-mono text-xs leading-4 font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    Revoke Key
                  </button>
                )}
                <button
                  type="button"
                  disabled={syncLoading}
                  onClick={handleGenerateSyncCode}
                  className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-white/20 bg-white/[0.04] px-4 py-2 font-mono text-xs leading-4 font-semibold text-white/90 hover:bg-white/10 sm:ml-auto"
                >
                  {syncLoading ? "Generating…" : "Generate Sync Code"}
                </button>
              </div>
            </form>

            {syncCode && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/35 bg-sky-500/15 p-4">
                <span className="text-sm leading-5 text-sky-100">One-time sync code (10 min):</span>
                <span className="font-mono text-xl leading-7 font-bold tracking-[0.25em] text-white tabular-nums">
                  {syncCode}
                </span>
              </div>
            )}

            {profileMsg && (
              <p
                role={profileMsg.type === "err" ? "alert" : "status"}
                className={`mt-3 font-mono text-xs leading-4 font-semibold ${
                  profileMsg.type === "ok" ? "text-emerald-300" : "text-rose-300"
                }`}
              >
                {profileMsg.text}
              </p>
            )}
          </section>

          {/* 2. Marks Editor */}
          <section className="rounded-2xl border border-white/15 bg-white/[0.03] p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-mono text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/85">
                  Subject Marks
                </h3>
                {(dirtySubjects.size > 0 || dirtyExtra.size > 0) && (
                  <button
                    type="button"
                    disabled={savingAll}
                    onClick={handleSaveAllDirtyMarks}
                    className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-emerald-400/35 bg-emerald-500/20 px-4 py-2 font-mono text-xs leading-4 font-bold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-50"
                  >
                    {savingAll
                      ? "Saving all…"
                      : `Save All (${dirtySubjects.size + dirtyExtra.size})`}
                  </button>
                )}
              </div>
              <div className="flex gap-2 rounded-xl border border-white/10 bg-white/[0.04] p-1">
                {trimesters.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTrimesterTab(t)}
                    className={`btn-press inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2 font-mono text-xs leading-4 font-semibold transition-colors ${
                      trimesterTab === t ? "bg-white/15 text-white" : "text-white/75 hover:text-white"
                    }`}
                  >
                    Trim {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-4">
              {visibleSubjects.map((s) => {
                const m = draftMarks[s.code] ?? {};
                const grade = computeGrade(m);
                const color = getSubjectColor(s.code);
                const hasMcqs = s.code === "MBA134" || s.code === "MBA236";
                const isDirty = dirtySubjects.has(s.code);
                const notice = subjectNotice[s.code];

                return (
                  <div
                    key={s.code}
                    className={`rounded-xl border p-4 ${
                      isDirty
                        ? "border-amber-400/40 bg-amber-500/[0.04]"
                        : "border-white/15 bg-white/[0.03]"
                    }`}
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs leading-4 font-semibold" style={{ color: color.accent }}>
                            {s.code} · {s.short_name}
                          </span>
                          {isDirty && (
                            <span className="rounded-full bg-amber-500/20 px-2 py-0 font-mono text-xs leading-4 font-semibold text-amber-200">
                              Unsaved
                            </span>
                          )}
                        </div>
                        <p className="mt-1 truncate text-sm leading-5 font-medium text-white/85">{s.full_name}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span className="font-mono text-sm leading-5 font-bold text-white tabular-nums">
                          {grade.grandTotal.toFixed(1)}/100
                        </span>
                        <button
                          type="button"
                          disabled={savingSubject === s.code}
                          onClick={() => handleSaveSubject(s.code)}
                          className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-sky-400/35 bg-sky-500/15 px-4 py-2 font-mono text-xs leading-4 font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                        >
                          {savingSubject === s.code ? "…" : "Save"}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                      {SCORE_FIELDS.map((f) => (
                        <label key={f.key} className="flex flex-col justify-between">
                          <span className="mb-1 block font-mono text-xs leading-4 text-white/75">
                            {f.label} /{f.max}
                          </span>
                          <MarkInput
                            ariaLabel={`${s.code} ${f.label}`}
                            disabled={hasMcqs && f.key === "class_participation"}
                            value={m[f.key]}
                            max={f.max}
                            step={0.5}
                            onChange={(val) => updateDraftField(s.code, f.key, val)}
                            className="glass-input px-2 py-2 text-sm disabled:opacity-60"
                          />
                        </label>
                      ))}
                    </div>

                    {hasMcqs && (
                      <div className="mt-3 grid grid-cols-3 gap-3 border-t border-white/10 pt-3 sm:grid-cols-5">
                        {[1, 2, 3, 4, 5].map((q) => {
                          const mcqKey = `mcq${q}` as keyof Marks;
                          return (
                            <label key={mcqKey} className="flex flex-col justify-between">
                              <span className="mb-1 block font-mono text-xs leading-4 text-white/75">
                                Q{q} /15
                              </span>
                              <MarkInput
                                ariaLabel={`${s.code} MCQ Q${q}`}
                                value={m[mcqKey] as number | null | undefined}
                                max={15}
                                step={0.5}
                                onChange={(val) => updateMcqField(s.code, mcqKey, val)}
                                className="glass-input px-2 py-2 text-sm"
                              />
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {notice && (
                      <p
                        role={notice.type === "err" ? "alert" : "status"}
                        className={`mt-2 font-mono text-xs leading-4 font-semibold ${
                          notice.type === "err" ? "text-rose-300" : "text-emerald-300"
                        }`}
                      >
                        {notice.text}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Extra Marks */}
            {visibleExtraItems.length > 0 && (
              <div className="mt-6 grid gap-4 border-t border-white/15 pt-6 sm:grid-cols-2">
                {visibleExtraItems.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-end gap-3 rounded-xl border border-white/15 bg-white/[0.03] p-4"
                  >
                    <label className="flex-1">
                      <span className="mb-2 block font-mono text-xs leading-4 text-white/80">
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
                        className="glass-input py-2 text-sm"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={savingExtra === item.key}
                      onClick={() => handleSaveExtra(item.key, draftExtra[item.key] ?? null)}
                      className="btn-press inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/[0.05] px-4 py-2 font-mono text-xs leading-4 font-semibold text-white/90 hover:bg-white/10"
                    >
                      {savingExtra === item.key ? "…" : "Save"}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {extraNotice && (
              <p
                role={extraNotice.type === "err" ? "alert" : "status"}
                className={`mt-3 font-mono text-xs leading-4 font-semibold ${
                  extraNotice.type === "err" ? "text-rose-300" : "text-emerald-300"
                }`}
              >
                {extraNotice.text}
              </p>
            )}
          </section>

          {/* 3. Linked Devices */}
          <section className="rounded-2xl border border-white/15 bg-white/[0.03] p-6">
            <h3 className="mb-4 font-mono text-xs leading-4 font-bold uppercase tracking-[0.06em] text-white/85">
              Linked Devices ({devices.length})
            </h3>
            {deviceError && (
              <p role="alert" className="mb-3 font-mono text-xs leading-4 text-rose-300">{deviceError}</p>
            )}
            {devices.length === 0 ? (
              <p className="text-sm leading-5 text-white/75">No devices attached to this profile.</p>
            ) : (
              <div className="space-y-3">
                {devices.map((d) => (
                  <div
                    key={d.device_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/15 bg-white/[0.02] p-4"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-xs leading-4 text-white/90">
                          {d.device_id}
                        </code>
                        <span
                          className={`rounded-full px-2 py-0 font-mono text-xs leading-4 font-semibold uppercase ${
                            d.revoked_at
                              ? "bg-rose-500/20 text-rose-200"
                              : d.isClaimed
                              ? "bg-emerald-500/20 text-emerald-200"
                              : "bg-amber-500/20 text-amber-200"
                          }`}
                        >
                          {d.revoked_at ? "Revoked" : d.isClaimed ? "Secured" : "Legacy"}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-xs leading-4 text-white/70">
                        Last seen: {new Date(d.last_seen_at).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={deviceBusy === d.device_id}
                      onClick={() => handleToggleDevice(d)}
                      className={`btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border px-4 py-2 font-mono text-xs leading-4 font-semibold ${
                        d.revoked_at
                          ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                          : "border-rose-400/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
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
          <section className="rounded-2xl border border-rose-400/30 bg-rose-500/[0.05] p-6">
            <h3 className="mb-2 font-mono text-xs leading-4 font-bold uppercase tracking-[0.06em] text-rose-300">
              Danger Zone
            </h3>
            <p className="mb-4 max-w-[65ch] text-sm leading-5 text-white/80">
              Permanently deletes this profile, all marks, and all linked devices. Type{" "}
              <code className="font-mono font-bold text-rose-300">DELETE</code> to confirm.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                aria-label="Type DELETE to confirm profile deletion"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder="Type DELETE"
                className="glass-input max-w-[180px] px-4 py-2 text-left text-sm"
                style={{ textAlign: "left" }}
              />
              <button
                type="button"
                disabled={deleteConfirm !== "DELETE" || deleting}
                onClick={handleDeleteProfile}
                className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-rose-400/40 bg-rose-500/20 px-6 py-2 font-mono text-xs leading-4 font-bold text-rose-200 hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {deleting ? "Deleting…" : "Delete Profile"}
              </button>
            </div>
            {deleteError && (
              <p role="alert" className="mt-3 font-mono text-xs leading-4 text-rose-300">{deleteError}</p>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
