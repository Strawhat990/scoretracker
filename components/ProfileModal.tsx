"use client";

import { useEffect, useRef, useState } from "react";
import {
  PROFILE_DRAFT_KEY,
  formatUserError,
  updateProfileDetails,
} from "@/lib/device";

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

const ACCENT = "#C81E32";
const GLOW = "rgba(200,30,50,0.45)";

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
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "success">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const pinValid = recoveryPin === "" || /^\d{4,6}$/.test(recoveryPin);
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
    if (!pinValid) {
      setErrorMsg("Recovery PIN must be 4 to 6 digits.");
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
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-modal-title"
        className="glass-panel relative max-h-[90dvh] w-full overflow-y-auto rounded-t-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-w-sm sm:rounded-card sm:pb-5"
        style={{ boxShadow: `0 0 40px 4px ${GLOW}, 0 20px 60px rgba(0,0,0,0.5)` }}
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 id="profile-modal-title" className="font-serif text-lg font-semibold text-white">
            Your Details
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/55 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <p className="mb-4 text-sm text-white/55">
          Add your name and registration number. This will sync across your devices.
        </p>

        {draftRestored && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-[#C81E32]/40 bg-[#C81E32]/15 px-3 py-2 text-[11px] text-white">
            <span>Restored unsaved draft</span>
            <button
              type="button"
              onClick={discardDraft}
              className="inline-flex shrink-0 items-center rounded px-1.5 py-0.5 font-mono text-[10px] underline hover:text-white"
            >
              Discard
            </button>
          </div>
        )}

        {offlineNow && (
          <div className="mb-3 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            Offline — Name &amp; Reg No edits stay saved locally until you reconnect and Save.
          </div>
        )}

        <form onSubmit={handleSave}>
          <label className="mb-3 block">
            <span className="mb-1 block text-[11px] font-medium text-white/50">Name</span>
            <input
              type="text"
              className="glass-input px-3 py-2 text-left"
              style={{ textAlign: "left", ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
              value={name}
              onChange={(e) => updateName(e.target.value)}
              placeholder="John Doe"
            />
          </label>

          <label className="mb-3 block">
            <span className="mb-1 block text-[11px] font-medium text-white/50">Registration No.</span>
            <input
              type="text"
              className="glass-input px-3 py-2 text-left"
              style={{ textAlign: "left", ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
              value={regNo}
              onChange={(e) => updateRegNo(e.target.value)}
              placeholder="e.g. 23MBA001"
            />
          </label>

          <label className="mb-5 block">
            <span className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium text-white/50">
              <span>Recovery PIN (optional, 4–6 digits)</span>
              {hasRecoveryPin && (
                <span className="shrink-0 font-mono text-[10px] text-emerald-400/85">PIN set ✓</span>
              )}
            </span>
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              className="glass-input px-3 py-2 text-left tracking-widest"
              style={{ textAlign: "left", ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
              value={recoveryPin}
              onChange={(e) => setRecoveryPin(e.target.value.replace(/\D/g, ""))}
              placeholder={hasRecoveryPin ? "•••• (enter to change)" : "Protects account recovery"}
            />
          </label>

          <div className="flex gap-3">
            <button
              type="button"
              onClick={onClose}
              className="btn-press inline-flex h-10 flex-1 items-center justify-center rounded-[10px] border border-white/12 bg-white/[0.04] text-sm font-medium text-white/75 transition-colors hover:bg-white/[0.08] hover:text-white"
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
              className="btn-press inline-flex h-10 flex-1 items-center justify-center rounded-[10px] text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-40"
              style={{ background: ACCENT, color: "#FFFFFF", boxShadow: `0 0 16px ${GLOW}` }}
            >
              {status === "loading" ? "Saving…" : status === "success" ? "Saved ✓" : "Save"}
            </button>
          </div>
          {status === "error" && <p className="mt-2 text-xs text-rose-400">{errorMsg}</p>}
        </form>
      </div>
    </div>
  );
}
