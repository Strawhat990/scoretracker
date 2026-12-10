"use client";

import { useEffect, useRef, useState } from "react";
import {
  PROFILE_DRAFT_KEY,
  formatUserError,
  updateProfileDetails,
} from "@/lib/device";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { validateProfilePin } from "@/lib/uiValidation";

interface ProfileModalProps {
  defaultName?: string;
  defaultRegNo?: string;
  hasRecoveryPin?: boolean;
  hasSession?: boolean;
  isOffline?: boolean;
  onClose: () => void;
  onSaved: (name: string, regNo: string, hasRecoveryPin?: boolean) => void;
}

interface ProfileDraft {
  name?: string;
  regNo?: string;
}

const ACCENT = "#93C5FD";
const GLOW = "rgba(147,197,253,0.5)";

function readProfileDraft(): ProfileDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(PROFILE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProfileDraft;
    if (typeof parsed !== "object" || !parsed) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeProfileDraft(name: string, regNo: string, defaultName: string, defaultRegNo: string) {
  if (typeof window === "undefined") return;
  try {
    if (name === defaultName && regNo === defaultRegNo) {
      localStorage.removeItem(PROFILE_DRAFT_KEY);
    } else {
      localStorage.setItem(PROFILE_DRAFT_KEY, JSON.stringify({ name, regNo }));
    }
  } catch {
    /* ignore quota errors */
  }
}

export default function ProfileModal({
  defaultName = "",
  defaultRegNo = "",
  hasRecoveryPin = false,
  hasSession = true,
  isOffline = false,
  onClose,
  onSaved,
}: ProfileModalProps) {
  useBodyScrollLock(true);

  const initialDraft = readProfileDraft();
  const hasRestoredDraft = Boolean(
    initialDraft &&
      ((typeof initialDraft.name === "string" && initialDraft.name !== defaultName) ||
        (typeof initialDraft.regNo === "string" && initialDraft.regNo !== defaultRegNo))
  );

  const [name, setName] = useState(
    hasRestoredDraft && typeof initialDraft?.name === "string" ? initialDraft.name : defaultName
  );
  const [regNo, setRegNo] = useState(
    hasRestoredDraft && typeof initialDraft?.regNo === "string" ? initialDraft.regNo : defaultRegNo
  );
  const [draftRestored, setDraftRestored] = useState(hasRestoredDraft);
  const [recoveryPin, setRecoveryPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "success">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, [onClose]);

  const pinValid = validateProfilePin(recoveryPin) === null;
  const canClearExisting = Boolean(defaultName || defaultRegNo);
  const hasPayload = Boolean(name.trim() || regNo.trim() || recoveryPin || canClearExisting);
  const offlineNow =
    isOffline || (typeof navigator !== "undefined" && navigator.onLine === false);

  function updateName(val: string) {
    setName(val);
    writeProfileDraft(val, regNo, defaultName, defaultRegNo);
  }

  function updateRegNo(val: string) {
    setRegNo(val);
    writeProfileDraft(name, val, defaultName, defaultRegNo);
  }

  function discardDraft() {
    setName(defaultName);
    setRegNo(defaultRegNo);
    setDraftRestored(false);
    setErrorMsg("");
    setPinError(null);
    setStatus("idle");
    try {
      localStorage.removeItem(PROFILE_DRAFT_KEY);
    } catch {
      /* ignore */
    }
  }

  async function handleSave(e?: React.FormEvent) {
    e?.preventDefault();
    if (status === "loading" || status === "success") return;
    const pinCheck = validateProfilePin(recoveryPin);
    if (pinCheck) {
      setPinError(pinCheck);
      setErrorMsg(pinCheck);
      setStatus("error");
      return;
    }
    if (offlineNow || !hasSession) {
      setErrorMsg(
        offlineNow
          ? "Offline — your draft is saved locally. Connect to internet and hit Save."
          : "Device session not initialized yet. Reconnect to save profile details."
      );
      setStatus("error");
      return;
    }
    setStatus("loading");
    setErrorMsg("");
    try {
      const res = await updateProfileDetails({
        name,
        reg_no: regNo,
        ...(recoveryPin ? { recoveryPin } : {}),
      });

      try {
        localStorage.removeItem(PROFILE_DRAFT_KEY);
      } catch {
        /* ignore */
      }
      setDraftRestored(false);
      setStatus("success");
      closeTimerRef.current = setTimeout(() => {
        onSaved(name, regNo, res.hasRecoveryPin ?? hasRecoveryPin);
      }, 450);
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, "Couldn't save details. Try again."));
      setStatus("error");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <div
        className="modal-backdrop-enter absolute inset-0 bg-black/65 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-modal-title"
        className="glass-panel sheet-panel-enter dark-scroll relative max-h-[92dvh] w-full overflow-y-auto overscroll-contain rounded-t-card p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-card sm:pb-6"
        style={{ boxShadow: `0 0 40px 4px ${GLOW}, 0 20px 60px rgba(0,0,0,0.5)` }}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id="profile-modal-title" className="font-sans text-2xl leading-8 font-bold tracking-[-0.02em] text-white">
            Your Details
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="btn-press inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <p className="mb-6 max-w-[65ch] text-base leading-6 text-white/75">
          Add your name and registration number. This will sync across your devices.
        </p>

        {draftRestored && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-sky-400/30 bg-sky-500/10 p-3 text-xs leading-4 text-sky-200">
            <span>Restored unsaved draft</span>
            <button
              type="button"
              onClick={discardDraft}
              className="btn-press inline-flex min-h-[44px] shrink-0 items-center rounded-lg px-3 py-2 font-mono text-xs leading-4 font-semibold underline hover:text-white"
            >
              Discard
            </button>
          </div>
        )}

        {offlineNow && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs leading-4 text-amber-200">
            <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            <span>Offline — Name &amp; Reg No edits stay saved locally until you reconnect and Save.</span>
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-4">
          <label className="block">
            <span className="mb-2 block text-xs leading-4 font-semibold text-white/85">Name</span>
            <input
              type="text"
              className="glass-input px-4 py-2 text-left"
              style={{ textAlign: "left", ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
              value={name}
              onChange={(e) => updateName(e.target.value)}
              placeholder="John Doe"
            />
          </label>

          <label className="block">
            <span className="mb-2 block text-xs leading-4 font-semibold text-white/85">
              Registration No.
            </span>
            <input
              type="text"
              className="glass-input px-4 py-2 text-left"
              style={{ textAlign: "left", ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
              value={regNo}
              onChange={(e) => updateRegNo(e.target.value)}
              placeholder="e.g. 23MBA001"
            />
          </label>

          <div>
            <label className="block">
              <span className="mb-2 flex items-center justify-between gap-2 text-xs leading-4 font-semibold text-white/85">
                <span>Recovery PIN (optional, 4–6 digits)</span>
                {hasRecoveryPin && (
                  <span className="shrink-0 font-mono text-xs leading-4 text-emerald-300">PIN set ✓</span>
                )}
              </span>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                aria-invalid={Boolean(pinError)}
                className={`glass-input px-4 py-2 text-left tracking-widest${
                  pinError ? " glass-input--error" : ""
                }`}
                style={{ textAlign: "left", ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
                value={recoveryPin}
                onChange={(e) => {
                  const next = e.target.value.replace(/\D/g, "");
                  setRecoveryPin(next);
                  setPinError(null);
                  if (status === "error") setStatus("idle");
                }}
                onBlur={() => setPinError(validateProfilePin(recoveryPin))}
                placeholder={hasRecoveryPin ? "•••• (enter to change)" : "Protects account recovery"}
              />
            </label>
            {pinError && (
              <p role="alert" className="mt-1 flex items-center gap-1 text-xs leading-4 text-rose-300">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{pinError}</span>
              </p>
            )}
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-press inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-xl border border-white/20 bg-white/[0.04] px-4 py-2 text-sm leading-5 font-semibold text-white/90 transition-colors hover:bg-white/10 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                status === "loading" ||
                status === "success" ||
                !hasPayload ||
                !pinValid
              }
              className="btn-press inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-xl px-6 py-2 text-sm leading-5 font-bold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              style={{ background: ACCENT, color: "#0A0E1A", boxShadow: `0 0 16px ${GLOW}` }}
            >
              {status === "loading" ? "Saving…" : status === "success" ? "Saved ✓" : "Save"}
            </button>
          </div>
          {status === "error" && errorMsg && (
            <p role="alert" className="mt-2 flex items-center gap-2 text-sm leading-5 text-rose-300">
              <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
              </svg>
              <span>{errorMsg}</span>
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
