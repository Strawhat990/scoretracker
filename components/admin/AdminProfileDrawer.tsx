"use client";

import { useEffect, useState } from "react";
import { MAX, clampInput, computeGrade } from "@/lib/grading";
import { getSubjectColor } from "@/lib/subjectColors";
import { Marks, Subject } from "@/types";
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
  onExtraSaved: (profileId: string, type: "mentoring" | "aim", marks: number | null, updatedAt: string) => void;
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
  const [name, setName] = useState(profile.name ?? "");
  const [regNo, setRegNo] = useState(profile.reg_no ?? "");
  const [newPin, setNewPin] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [syncCode, setSyncCode] = useState<string | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);

  const [trimesterTab, setTrimesterTab] = useState<number>(1);
  const [draftMarks, setDraftMarks] = useState<Record<string, Partial<Marks>>>({});
  const [savingSubject, setSavingSubject] = useState<string | null>(null);
  const [subjectNotice, setSubjectNotice] = useState<Record<string, string>>({});

  const [mentoring, setMentoring] = useState<number | null>(null);
  const [aim, setAim] = useState<number | null>(null);
  const [savingExtra, setSavingExtra] = useState<string | null>(null);

  const [deviceBusy, setDeviceBusy] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setName(profile.name ?? "");
    setRegNo(profile.reg_no ?? "");
    setNewPin("");
    setProfileMsg(null);
    setSyncCode(null);
    setDeleteConfirm("");

    const mMap: Record<string, Partial<Marks>> = {};
    for (const s of subjects) {
      const found = profileMarks.find((m) => m.subject_code === s.code);
      mMap[s.code] = found ? { ...found } : {};
    }
    setDraftMarks(mMap);
    setSubjectNotice({});

    const men = profileExtraMarks.find((e) => e.type === "mentoring")?.marks ?? null;
    const aimRow = profileExtraMarks.find((e) => e.type === "aim")?.marks ?? null;
    setMentoring(men);
    setAim(aimRow);
    // Reset drafts only when switching to a different student profile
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
      setProfileMsg({ type: "ok", text: successText });
      const patch: Partial<Pick<AdminProfile, "name" | "reg_no" | "hasRecoveryPin" | "hasRecoveryKey" | "updated_at">> = {
        updated_at: data.updatedAt ?? new Date().toISOString(),
      };
      if ("name" in payload) patch.name = (payload.name as string | null) ?? null;
      if ("reg_no" in payload) patch.reg_no = (payload.reg_no as string | null) ?? null;
      if (payload.clearRecoveryPin) patch.hasRecoveryPin = false;
      else if (payload.recoveryPin) patch.hasRecoveryPin = true;
      if (payload.clearRecoveryKey) patch.hasRecoveryKey = false;
      onProfilePatched(profile.id, patch);
    } catch {
      setProfileMsg({ type: "err", text: "Network error" });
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
    } catch {
      setProfileMsg({ type: "err", text: "Network error" });
    } finally {
      setSyncLoading(false);
    }
  }

  function updateDraftField(code: string, field: keyof Marks, val: number | null) {
    setDraftMarks((prev) => ({
      ...prev,
      [code]: { ...(prev[code] ?? {}), [field]: val },
    }));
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
  }

  async function handleSaveSubject(code: string) {
    const m = draftMarks[code] ?? {};
    setSavingSubject(code);
    setSubjectNotice((prev) => ({ ...prev, [code]: "" }));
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
        setSubjectNotice((prev) => ({ ...prev, [code]: data?.error ?? "Save failed" }));
        return;
      }
      setSubjectNotice((prev) => ({ ...prev, [code]: "Saved ✓" }));
      onSubjectSaved(profile.id, code, payload, data.updatedAt ?? new Date().toISOString());
    } catch {
      setSubjectNotice((prev) => ({ ...prev, [code]: "Network error" }));
    } finally {
      setSavingSubject(null);
    }
  }

  async function handleSaveExtra(type: "mentoring" | "aim", value: number | null) {
    setSavingExtra(type);
    try {
      const res = await fetch(
        `/api/admin/profiles/${encodeURIComponent(profile.id)}/extra-marks/${type}`,
        {
          method: "PUT",
          credentials: "include",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ marks: value }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onExtraSaved(profile.id, type, value, data.updatedAt ?? new Date().toISOString());
      }
    } finally {
      setSavingExtra(null);
    }
  }

  async function handleToggleDevice(device: AdminDevice) {
    setDeviceBusy(device.device_id);
    try {
      const res = await fetch(`/api/admin/devices/${encodeURIComponent(device.device_id)}`, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revoked: !device.revoked_at }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onDeviceToggled(device.device_id, data.revoked_at ?? null);
      }
    } finally {
      setDeviceBusy(null);
    }
  }

  async function handleDeleteProfile() {
    if (deleteConfirm !== "DELETE") return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/profiles/${encodeURIComponent(profile.id)}`, {
        method: "DELETE",
        credentials: "include",
        cache: "no-store",
      });
      if (res.ok) {
        onDeleted(profile.id);
      }
    } finally {
      setDeleting(false);
    }
  }

  const visibleSubjects = subjects.filter((s) => s.trimester === trimesterTab);
  const trimesters = [...new Set(subjects.map((s) => s.trimester))].sort();

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm">
      <div className="absolute inset-0" onClick={onClose} />
      <aside className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-white/10 bg-[#0b1020]/95 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-4">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-widest text-sky-300/70">
              Student Record
            </p>
            <h2 className="truncate font-serif text-xl font-bold text-white">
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
            onClick={onClose}
            className="rounded-full p-1.5 text-white/50 hover:bg-white/10 hover:text-white"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* 1. Profile & Recovery Controls */}
          <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <h3 className="mb-3 font-mono text-xs font-semibold uppercase tracking-wider text-white/70">
              Profile & Recovery
            </h3>
            <form onSubmit={handleSaveProfile} className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-[11px] text-white/45">Name</span>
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
                <span className="mb-1 block text-[11px] text-white/45">Reg No.</span>
                <input
                  type="text"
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
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))}
                  placeholder="4–6 digits"
                  className="glass-input px-3 py-2 text-left text-sm"
                  style={{ textAlign: "left" }}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
                <button
                  type="submit"
                  disabled={profileSaving}
                  className="rounded-lg bg-sky-400 px-3.5 py-1.5 text-xs font-semibold text-[#0a0e1a] hover:opacity-90 disabled:opacity-40"
                >
                  {profileSaving ? "Saving…" : "Save Profile"}
                </button>
                {profile.hasRecoveryPin && (
                  <button
                    type="button"
                    disabled={profileSaving}
                    onClick={() => patchProfile({ clearRecoveryPin: true }, "Recovery PIN cleared")}
                    className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-1.5 font-mono text-[11px] text-amber-300 hover:bg-amber-500/20"
                  >
                    Clear PIN
                  </button>
                )}
                {profile.hasRecoveryKey && (
                  <button
                    type="button"
                    disabled={profileSaving}
                    onClick={() => patchProfile({ clearRecoveryKey: true }, "Backup key revoked")}
                    className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-1.5 font-mono text-[11px] text-amber-300 hover:bg-amber-500/20"
                  >
                    Revoke Recovery Key
                  </button>
                )}
                <button
                  type="button"
                  disabled={syncLoading}
                  onClick={handleGenerateSyncCode}
                  className="ml-auto rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 font-mono text-[11px] text-white/80 hover:bg-white/10"
                >
                  {syncLoading ? "Generating…" : "Generate 6-Digit Sync Code"}
                </button>
              </div>
            </form>

            {syncCode && (
              <div className="mt-3 flex items-center justify-between rounded-xl border border-sky-400/30 bg-sky-500/10 px-4 py-2.5">
                <span className="text-xs text-sky-200">One-time sync code (10 min):</span>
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
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-white/70">
                Subject Marks
              </h3>
              <div className="flex gap-1 rounded-lg bg-white/5 p-1">
                {trimesters.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTrimesterTab(t)}
                    className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                      trimesterTab === t ? "bg-white/15 text-white" : "text-white/45 hover:text-white/75"
                    }`}
                  >
                    Trim {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              {visibleSubjects.map((s) => {
                const m = draftMarks[s.code] ?? {};
                const grade = computeGrade(m, s.code);
                const color = getSubjectColor(s.code);
                const hasMcqs = s.code === "MBA134" || s.code === "MBA236";

                return (
                  <div
                    key={s.code}
                    className="rounded-xl border border-white/10 bg-white/[0.025] p-3.5"
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-mono text-xs font-semibold" style={{ color: color.accent }}>
                          {s.code} · {s.short_name}
                        </span>
                        <p className="truncate text-xs text-white/70">{s.full_name}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-white">
                          {grade.grandTotal.toFixed(1)}/100
                        </span>
                        <button
                          type="button"
                          disabled={savingSubject === s.code}
                          onClick={() => handleSaveSubject(s.code)}
                          className="rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                        >
                          {savingSubject === s.code ? "…" : "Save"}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-5 gap-2">
                      {SCORE_FIELDS.map((f) => (
                        <label key={f.key} className="block">
                          <span className="mb-1 block font-mono text-[10px] text-white/45">
                            {f.label} /{f.max}
                          </span>
                          <input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            max={f.max}
                            step={0.5}
                            disabled={hasMcqs && f.key === "class_participation"}
                            value={m[f.key] ?? ""}
                            placeholder="—"
                            onChange={(e) =>
                              updateDraftField(s.code, f.key, clampInput(e.target.value, f.max))
                            }
                            className="glass-input px-1.5 py-1.5 text-xs disabled:opacity-60"
                          />
                        </label>
                      ))}
                    </div>

                    {hasMcqs && (
                      <div className="mt-2.5 grid grid-cols-5 gap-2 border-t border-white/5 pt-2.5">
                        {[1, 2, 3, 4, 5].map((q) => {
                          const mcqKey = `mcq${q}` as keyof Marks;
                          return (
                            <label key={mcqKey} className="block">
                              <span className="mb-1 block font-mono text-[9px] text-white/40">
                                Q{q} /15
                              </span>
                              <input
                                type="number"
                                inputMode="decimal"
                                min={0}
                                max={15}
                                step={0.5}
                                value={m[mcqKey] ?? ""}
                                placeholder="—"
                                onChange={(e) =>
                                  updateMcqField(s.code, mcqKey, clampInput(e.target.value, 15))
                                }
                                className="glass-input px-1 py-1 text-xs"
                              />
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {subjectNotice[s.code] && (
                      <p className="mt-2 font-mono text-[11px] text-emerald-400">
                        {subjectNotice[s.code]}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Extra Marks */}
            <div className="mt-4 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-2">
              <div className="flex items-end gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-3">
                <label className="flex-1">
                  <span className="mb-1 block font-mono text-[10px] text-white/50">
                    Mentoring /50
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    value={mentoring ?? ""}
                    placeholder="—"
                    onChange={(e) => setMentoring(clampInput(e.target.value, 50))}
                    className="glass-input py-1.5 text-xs"
                  />
                </label>
                <button
                  type="button"
                  disabled={savingExtra === "mentoring"}
                  onClick={() => handleSaveExtra("mentoring", mentoring)}
                  className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 font-mono text-[11px] text-white/80 hover:bg-white/10"
                >
                  {savingExtra === "mentoring" ? "…" : "Save"}
                </button>
              </div>
              <div className="flex items-end gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-3">
                <label className="flex-1">
                  <span className="mb-1 block font-mono text-[10px] text-white/50">AIM /100</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={aim ?? ""}
                    placeholder="—"
                    onChange={(e) => setAim(clampInput(e.target.value, 100))}
                    className="glass-input py-1.5 text-xs"
                  />
                </label>
                <button
                  type="button"
                  disabled={savingExtra === "aim"}
                  onClick={() => handleSaveExtra("aim", aim)}
                  className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 font-mono text-[11px] text-white/80 hover:bg-white/10"
                >
                  {savingExtra === "aim" ? "…" : "Save"}
                </button>
              </div>
            </div>
          </section>

          {/* 3. Linked Devices */}
          <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <h3 className="mb-3 font-mono text-xs font-semibold uppercase tracking-wider text-white/70">
              Linked Devices ({devices.length})
            </h3>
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
                      className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] ${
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
            <div className="flex gap-2">
              <input
                type="text"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder="Type DELETE"
                className="glass-input max-w-[160px] px-3 py-1.5 text-left text-xs"
                style={{ textAlign: "left" }}
              />
              <button
                type="button"
                disabled={deleteConfirm !== "DELETE" || deleting}
                onClick={handleDeleteProfile}
                className="rounded-lg border border-rose-400/35 bg-rose-500/20 px-3.5 py-1.5 font-mono text-xs font-semibold text-rose-200 hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {deleting ? "Deleting…" : "Delete Profile"}
              </button>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
