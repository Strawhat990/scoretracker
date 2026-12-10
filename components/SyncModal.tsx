"use client";

import { useEffect, useRef, useState } from "react";
import {
  createSyncCode,
  formatUserError,
  generateBackupRecoveryKey,
  redeemSyncCode,
} from "@/lib/device";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { validateSyncCode } from "@/lib/uiValidation";

interface SyncModalProps {
  hasRecoveryKey?: boolean;
  hasSession?: boolean;
  isOffline?: boolean;
  hasPendingEdits?: boolean;
  onFlushPending?: () => void;
  onClose: () => void;
  onSynced: () => void;
  onRecoveryKeyGenerated?: () => void;
}

const ACCENT = "#93C5FD";
const GLOW = "rgba(147,197,253,0.5)";

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function SyncModal({
  hasRecoveryKey = false,
  hasSession = true,
  isOffline = false,
  hasPendingEdits = false,
  onFlushPending,
  onClose,
  onSynced,
  onRecoveryKeyGenerated,
}: SyncModalProps) {
  useBodyScrollLock(true);

  const [tab, setTab] = useState<"generate" | "enter">("generate");
  const [code, setCode] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [entered, setEntered] = useState("");
  const [codeBlurError, setCodeBlurError] = useState<string | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "success">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<"idle" | "loading" | "copied" | "copy_failed" | "error">("idle");
  const [keyError, setKeyError] = useState("");
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const offlineNow =
    isOffline || (typeof navigator !== "undefined" && navigator.onLine === false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && status !== "success") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, [onClose, status]);

  useEffect(() => {
    if (!code || countdown <= 0) return;
    const t = setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [code, countdown]);

  async function handleGenerate() {
    if (offlineNow) {
      setErrorMsg("No internet connection. Sync codes require an internet connection.");
      setStatus("error");
      return;
    }
    setStatus("loading");
    setErrorMsg("");
    try {
      const c = await createSyncCode();
      setCode(c);
      setCodeCopied(false);
      setCountdown(600);
      setStatus("idle");
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, "Couldn't generate a code. Try again."));
      setStatus("error");
    }
  }

  async function handleCopySyncCode() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCodeCopied(true);
      setTimeout(() => setCodeCopied(false), 2000);
    } catch {
      setErrorMsg("Copy blocked by browser — select the code manually.");
      setStatus("error");
    }
  }

  async function handleRedeem(e?: React.FormEvent) {
    e?.preventDefault();
    const codeErr = validateSyncCode(entered);
    if (codeErr) {
      setCodeBlurError(codeErr);
      return;
    }
    if (status === "loading" || status === "success") return;
    if (hasPendingEdits && !confirmOverwrite) {
      setConfirmOverwrite(true);
      return;
    }
    if (offlineNow) {
      setErrorMsg("No internet connection. Connect to the internet to link this device.");
      setStatus("error");
      return;
    }
    setStatus("loading");
    setErrorMsg("");
    try {
      await redeemSyncCode(entered);
      setStatus("success");
      syncTimerRef.current = setTimeout(() => {
        onSynced();
      }, 900);
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, "That code is invalid or has expired."));
      setStatus("error");
    }
  }

  async function handleGenerateRecoveryKey() {
    if (offlineNow) {
      setKeyError("No internet connection. Connect online to create a recovery key.");
      setKeyStatus("error");
      return;
    }
    setKeyStatus("loading");
    setKeyError("");
    try {
      const key = await generateBackupRecoveryKey();
      setRecoveryKey(key);
      setKeyStatus("idle");
      onRecoveryKeyGenerated?.();
    } catch (err: unknown) {
      setKeyError(formatUserError(err, "Could not generate recovery key."));
      setKeyStatus("error");
    }
  }

  async function handleCopyKey() {
    if (!recoveryKey) return;
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setKeyStatus("copied");
      setTimeout(() => setKeyStatus("idle"), 2000);
    } catch {
      setKeyStatus("copy_failed");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <div
        className="modal-backdrop-enter absolute inset-0 bg-black/65 backdrop-blur-sm"
        onClick={() => {
          if (status !== "success") onClose();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sync-modal-title"
        className="glass-panel sheet-panel-enter dark-scroll relative max-h-[92dvh] w-full overflow-y-auto overscroll-contain rounded-t-card p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-card sm:pb-6"
        style={{ boxShadow: `0 0 40px 4px ${GLOW}, 0 20px 60px rgba(0,0,0,0.5)` }}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id="sync-modal-title" className="font-sans text-2xl leading-8 font-bold tracking-[-0.02em] text-white">
            Sync device
          </h2>
          <button
            type="button"
            aria-label="Close"
            disabled={status === "success"}
            onClick={onClose}
            className="btn-press inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-white/80 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-30"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {(offlineNow || !hasSession) && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs leading-4 text-amber-200">
            <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            <span>
              {offlineNow
                ? "Offline — syncing devices and creating recovery keys require an internet connection."
                : "Device session not initialized yet. Connect to the internet and retry loading first."}
            </span>
          </div>
        )}

        <div className="mb-6 flex gap-2 rounded-xl border border-white/10 bg-white/[0.04] p-1">
          <button
            type="button"
            onClick={() => {
              setTab("generate");
              setStatus("idle");
              setErrorMsg("");
              setCodeBlurError(null);
              setConfirmOverwrite(false);
            }}
            className={`btn-press inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg px-3 py-2 text-center text-sm leading-5 font-semibold transition-colors ${
              tab === "generate" ? "bg-white/15 text-white" : "text-white/75 hover:text-white"
            }`}
          >
            Primary device
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("enter");
              setStatus("idle");
              setErrorMsg("");
              setCodeBlurError(null);
              setConfirmOverwrite(false);
            }}
            className={`btn-press inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg px-3 py-2 text-center text-sm leading-5 font-semibold transition-colors ${
              tab === "enter" ? "bg-white/15 text-white" : "text-white/75 hover:text-white"
            }`}
          >
            I have a code
          </button>
        </div>

        {tab === "generate" && (
          <div>
            <p className="mb-4 max-w-[65ch] text-base leading-6 text-white/75">
              Generate a code, then enter it on your other device within 10 minutes.
            </p>
            {code ? (
              <div
                className="mb-4 rounded-xl border border-dashed p-4 text-center"
                style={{ borderColor: "rgba(147,197,253,0.5)", background: "rgba(147,197,253,0.08)" }}
              >
                <span
                  className="block select-all font-mono text-2xl leading-8 font-bold tracking-[0.28em] text-white tabular-nums sm:text-[32px] sm:leading-10"
                  style={{ textShadow: `0 0 16px ${GLOW}` }}
                >
                  {code}
                </span>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                  <span className="font-mono text-xs leading-4 text-white/75 tabular-nums">
                    {countdown > 0 ? `Expires in ${formatCountdown(countdown)}` : "Code expired"}
                  </span>
                  <button
                    type="button"
                    onClick={countdown > 0 ? handleCopySyncCode : handleGenerate}
                    className="btn-press inline-flex min-h-[44px] select-none items-center justify-center rounded-lg bg-white/15 px-4 py-2 font-mono text-xs leading-4 font-semibold text-white transition-colors hover:bg-white/25"
                  >
                    {countdown > 0 ? (codeCopied ? "Copied ✓" : "Copy") : "New code"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleGenerate}
                disabled={status === "loading"}
                className="btn-press mb-4 inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-xl px-6 py-2 text-sm leading-5 font-bold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                style={{ background: ACCENT, color: "#0A0E1A", boxShadow: `0 0 16px ${GLOW}` }}
              >
                {status === "loading" ? "Generating…" : "Generate code"}
              </button>
            )}
            {status === "error" && (
              <p role="alert" className="mb-4 flex items-center gap-2 text-sm leading-5 text-rose-300">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{errorMsg}</span>
              </p>
            )}

            {/* Backup Recovery Key section */}
            <div className="mt-6 border-t border-white/10 pt-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm leading-5 font-semibold text-white">Backup Recovery Key</p>
                  <p className="mt-1 text-xs leading-4 text-white/75">
                    {hasRecoveryKey
                      ? "Saved privately — rotate anytime"
                      : "Save a key to restore if you lose this phone"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleGenerateRecoveryKey}
                  disabled={keyStatus === "loading"}
                  className="btn-press inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-xl border border-white/20 bg-white/[0.04] px-4 py-2 font-mono text-xs leading-4 font-semibold text-white/90 transition-colors hover:bg-white/10 disabled:opacity-40"
                >
                  {keyStatus === "loading" ? "…" : hasRecoveryKey ? "Rotate key" : "Create key"}
                </button>
              </div>
              {recoveryKey && (
                <div className="mt-4 rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-4">
                  <p className="mb-2 text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-emerald-300">
                    Save this now (shown once)
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <code className="min-w-0 select-all break-all font-mono text-sm leading-5 font-bold text-white">
                      {recoveryKey}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyKey}
                      className="btn-press inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-lg bg-white/15 px-4 py-2 font-mono text-xs leading-4 font-semibold text-white transition-colors hover:bg-white/25"
                    >
                      {keyStatus === "copied" ? "Copied ✓" : "Copy"}
                    </button>
                  </div>
                  {keyStatus === "copy_failed" && (
                    <p className="mt-2 text-xs leading-4 text-amber-200">
                      Clipboard blocked — select and copy the key manually.
                    </p>
                  )}
                </div>
              )}
              {keyStatus === "error" && (
                <p role="alert" className="mt-2 flex items-center gap-2 text-xs leading-4 text-rose-300">
                  <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                  </svg>
                  <span>{keyError}</span>
                </p>
              )}
            </div>
          </div>
        )}

        {tab === "enter" && (
          <form onSubmit={handleRedeem} className="space-y-4">
            <p className="max-w-[65ch] text-base leading-6 text-white/75">
              Enter the 6-digit code shown on your primary device to link this device to that dataset.
            </p>
            <div>
              <label className="block">
                <span className="mb-2 block text-xs leading-4 font-semibold text-white/85">
                  6-Digit Sync Code
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  aria-invalid={Boolean(codeBlurError)}
                  value={entered}
                  onChange={(e) => {
                    setEntered(e.target.value.replace(/\D/g, ""));
                    setConfirmOverwrite(false);
                    setCodeBlurError(null);
                    if (status === "error") {
                      setStatus("idle");
                      setErrorMsg("");
                    }
                  }}
                  onBlur={() => {
                    if (entered.length > 0) setCodeBlurError(validateSyncCode(entered));
                  }}
                  placeholder="000000"
                  className={`glass-input py-3 text-2xl leading-8 tracking-[0.35em]${
                    codeBlurError ? " glass-input--error" : ""
                  }`}
                  style={{ ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
                />
              </label>
              {codeBlurError && (
                <p role="alert" className="mt-1 flex items-center gap-1 text-xs leading-4 text-rose-300">
                  <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                  </svg>
                  <span>{codeBlurError}</span>
                </p>
              )}
            </div>

            {confirmOverwrite && hasPendingEdits && (
              <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-4 text-sm leading-5 text-amber-100">
                <p className="mb-3">
                  This device has unsynced local mark edits. Linking will switch to the other profile and discard unsaved local edits.
                </p>
                <div className="flex flex-wrap gap-2">
                  {onFlushPending && !offlineNow && (
                    <button
                      type="button"
                      onClick={() => {
                        onFlushPending();
                        setConfirmOverwrite(false);
                      }}
                      className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-lg border border-sky-400/35 bg-sky-500/20 px-4 py-2 font-mono text-xs leading-4 font-semibold text-sky-200 hover:bg-sky-500/30"
                    >
                      Sync local edits first
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmOverwrite(false)}
                    className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-lg border border-white/20 px-4 py-2 font-mono text-xs leading-4 text-white/85 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={entered.length !== 6 || status === "loading" || status === "success"}
              className="btn-press inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-xl px-6 py-2 text-sm leading-5 font-bold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              style={{ background: ACCENT, color: "#0A0E1A", boxShadow: `0 0 16px ${GLOW}` }}
            >
              {status === "loading"
                ? "Syncing…"
                : status === "success"
                ? "Synced ✓"
                : confirmOverwrite
                ? "Confirm & link device"
                : "Sync this device"}
            </button>
            {status === "error" && (
              <p role="alert" className="flex items-center gap-2 text-sm leading-5 text-rose-300">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{errorMsg}</span>
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
