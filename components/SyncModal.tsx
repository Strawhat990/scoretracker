"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  createSyncCode,
  formatUserError,
  generateBackupRecoveryKey,
  redeemSyncCode,
} from "@/lib/device";
import { OriginRect, useOriginTransition } from "@/components/useOriginTransition";

interface SyncModalProps {
  hasRecoveryKey?: boolean;
  hasSession?: boolean;
  isOffline?: boolean;
  hasPendingEdits?: boolean;
  originRect?: OriginRect | null;
  embedded?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onFlushPending?: () => Promise<{ ok: boolean; error?: string } | void>;
  onLinked?: () => void;
  onClose: () => void;
  onSynced: () => void; // called after a successful redeem, to reload data
  onRecoveryKeyGenerated?: () => void;
}

const ACCENT = "#9B6BFF";
const GLOW = "rgba(155,107,255,0.38)";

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
  originRect = null,
  embedded = false,
  onBusyChange,
  onFlushPending,
  onLinked,
  onClose,
  onSynced,
  onRecoveryKeyGenerated,
}: SyncModalProps) {
  const [tab, setTab] = useState<"generate" | "enter">("generate");
  const [code, setCode] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [entered, setEntered] = useState("");
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [flushingEdits, setFlushingEdits] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "success">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<"idle" | "loading" | "copied" | "copy_failed" | "error">("idle");
  const [keyError, setKeyError] = useState("");
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const offlineNow =
    isOffline || (typeof navigator !== "undefined" && navigator.onLine === false);
  const actionsBlocked = offlineNow || !hasSession;

  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    onBusyChange?.(status === "success");
  }, [status, onBusyChange]);

  const { panelRef, contentRef, backdropRef, requestClose } = useOriginTransition({
    originRect,
    onClose,
    sheetOnMobile: true,
    lockBodyScroll: !embedded,
    handleEscape: !embedded,
    canClose: () => statusRef.current !== "success",
  });

  useEffect(() => {
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, []);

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
    if (!hasSession) {
      setErrorMsg("Device session not initialized yet. Retry loading first.");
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
    if (entered.length !== 6 || status === "loading" || status === "success" || flushingEdits) {
      return;
    }
    if (hasPendingEdits && !confirmOverwrite) {
      setConfirmOverwrite(true);
      return;
    }
    if (offlineNow) {
      setErrorMsg("No internet connection. Connect to the internet to link this device.");
      setStatus("error");
      return;
    }
    if (!hasSession) {
      setErrorMsg("Device session not initialized yet. Retry loading first.");
      setStatus("error");
      return;
    }
    setStatus("loading");
    setErrorMsg("");
    try {
      await redeemSyncCode(entered);
      onLinked?.();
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
    if (!hasSession) {
      setKeyError("Device session not initialized yet. Retry loading first.");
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

  const modalBody = (
    <>
        {!embedded && (
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 id="sync-modal-title" className="font-serif text-lg font-semibold text-white">
              Sync device
            </h2>
            <button
              type="button"
              aria-label="Close"
              disabled={status === "success"}
              onClick={() => requestClose()}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/55 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-30"
            >
              <svg aria-hidden="true" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {actionsBlocked && (
          <div role="status" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            {offlineNow
              ? "Offline — sync code generation, device linking, and recovery key creation are disabled until connected."
              : "Device session not initialized yet — sync actions are disabled until your session loads."}
          </div>
        )}

        <div className="mb-4 flex rounded-[10px] bg-white/5 p-1">
          <button
            type="button"
            onClick={() => {
              setTab("generate");
              setStatus("idle");
              setErrorMsg("");
              setConfirmOverwrite(false);
            }}
            className={`inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg px-2 py-2 text-center text-xs font-medium leading-tight transition-colors sm:text-sm ${
              tab === "generate" ? "bg-white/15 text-white" : "text-white/50 hover:text-white/80"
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
              setConfirmOverwrite(false);
            }}
            className={`inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg px-2 py-2 text-center text-xs font-medium leading-tight transition-colors sm:text-sm ${
              tab === "enter" ? "bg-white/15 text-white" : "text-white/50 hover:text-white/80"
            }`}
          >
            I have a code
          </button>
        </div>

        {tab === "generate" && (
          <div className="text-center">
            <p className="mb-4 text-sm text-white/55">
              Generate a code, then enter it on your other device within 10 minutes.
            </p>
            {code ? (
              <div
                className="mb-4 rounded-[10px] border border-dashed px-3 py-4"
                style={{ borderColor: "rgba(155,107,255,0.5)", background: "rgba(155,107,255,0.12)" }}
              >
                <span
                  className="block select-all font-mono text-2xl font-semibold tracking-[0.28em] text-white sm:text-3xl sm:tracking-[0.3em]"
                  style={undefined}
                >
                  {code}
                </span>
                <div className="mt-3 flex items-center justify-center gap-3">
                  <span className="font-mono text-[11px] text-white/55">
                    {countdown > 0 ? `Expires in ${formatCountdown(countdown)}` : "Code expired"}
                  </span>
                  <button
                    type="button"
                    disabled={countdown <= 0 && (actionsBlocked || status === "loading")}
                    onClick={countdown > 0 ? handleCopySyncCode : handleGenerate}
                    className="inline-flex h-7 items-center justify-center rounded-md bg-white/10 px-2.5 font-mono text-[11px] text-white transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {countdown > 0 ? (codeCopied ? "Copied ✓" : "Copy") : "New code"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleGenerate}
                disabled={status === "loading" || actionsBlocked}
                className="btn-press mb-4 inline-flex h-10 w-full items-center justify-center rounded-[10px] text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                style={{ background: ACCENT, color: "#FFFFFF" }}
              >
                {status === "loading" ? "Generating…" : "Generate code"}
              </button>
            )}
            {status === "error" && <p className="text-xs text-rose-400">{errorMsg}</p>}

            {/* Backup Recovery Key section */}
            <div className="mt-4 border-t border-white/10 pt-4 text-left">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-white/80">Backup Recovery Key</p>
                  <p className="text-[11px] text-white/45">
                    {hasRecoveryKey
                      ? "Saved privately — rotate anytime"
                      : "Save a key to restore if you lose this phone"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleGenerateRecoveryKey}
                  disabled={keyStatus === "loading" || actionsBlocked}
                  className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/5 px-3 font-mono text-[11px] text-white/80 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {keyStatus === "loading" ? "…" : hasRecoveryKey ? "Rotate key" : "Create key"}
                </button>
              </div>
              {recoveryKey && (
                <div className="mt-3 rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-2.5">
                  <p className="mb-1 text-[10px] uppercase tracking-wider text-emerald-300/80">
                    Save this now (shown once)
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <code className="min-w-0 select-all break-all font-mono text-xs font-semibold text-white">
                      {recoveryKey}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyKey}
                      className="inline-flex h-7 shrink-0 items-center justify-center rounded bg-white/10 px-2.5 font-mono text-[10px] text-white transition-colors hover:bg-white/20"
                    >
                      {keyStatus === "copied" ? "Copied ✓" : "Copy"}
                    </button>
                  </div>
                  {keyStatus === "copy_failed" && (
                    <p className="mt-1.5 text-[10px] text-amber-200">
                      Clipboard blocked — select and copy the key manually.
                    </p>
                  )}
                  {keyStatus === "copied" && (
                    <p className="mt-1.5 text-[10px] text-white/55">
                      Clear clipboard history afterward if using a shared computer.
                    </p>
                  )}
                </div>
              )}
              {keyStatus === "error" && <p className="mt-2 text-xs text-rose-400">{keyError}</p>}
            </div>
          </div>
        )}

        {tab === "enter" && (
          <form onSubmit={handleRedeem}>
            <p className="mb-4 text-sm text-white/55">
              Enter the 6-digit code shown on your primary device. This will link this device to
              that dataset.
            </p>
            <input
              name="syncCode"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              spellCheck={false}
              aria-label="6-digit sync code"
              maxLength={6}
              value={entered}
              onChange={(e) => {
                setEntered(e.target.value.replace(/\D/g, ""));
                setConfirmOverwrite(false);
                if (status === "error") {
                  setStatus("idle");
                  setErrorMsg("");
                }
              }}
              placeholder="000000"
              className="glass-input mb-3 py-3 text-2xl tracking-[0.35em]"
              style={{ ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
            />

            {confirmOverwrite && hasPendingEdits && (
              <div className="mb-3 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-100">
                <p className="mb-2">
                  This device has unsynced local mark edits. Linking will switch to the other profile and discard unsaved local edits.
                </p>
                <div className="flex flex-wrap gap-2">
                  {onFlushPending && !offlineNow && (
                    <button
                      type="button"
                      disabled={flushingEdits}
                      onClick={async () => {
                        if (flushingEdits) return;
                        setFlushingEdits(true);
                        setErrorMsg("");
                        try {
                          const flushRes = await onFlushPending();
                          if (flushRes && flushRes.ok === false) {
                            setErrorMsg(
                              flushRes.error ?? "Could not finish syncing local edits. Try again."
                            );
                            setStatus("error");
                            return;
                          }
                          setConfirmOverwrite(false);
                        } catch {
                          setErrorMsg("Could not finish syncing local edits. Try again.");
                          setStatus("error");
                        } finally {
                          setFlushingEdits(false);
                        }
                      }}
                      className="inline-flex h-7 items-center justify-center rounded-lg border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-2.5 font-mono text-[11px] text-white hover:bg-[#3B48F6]/35 disabled:opacity-50"
                    >
                      {flushingEdits ? "Syncing edits…" : "Sync local edits first"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmOverwrite(false)}
                    className="inline-flex h-7 items-center justify-center rounded-lg border border-white/15 px-2.5 font-mono text-[11px] text-white/70 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={
                entered.length !== 6 ||
                status === "loading" ||
                status === "success" ||
                flushingEdits ||
                actionsBlocked
              }
              className="btn-press inline-flex h-10 w-full items-center justify-center rounded-[10px] text-sm font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              style={{ background: ACCENT, color: "#FFFFFF" }}
            >
              {status === "loading"
                ? "Syncing…"
                : status === "success"
                ? "Synced ✓"
                : confirmOverwrite
                ? "Confirm & link device"
                : "Sync this device"}
            </button>
            {status === "error" && <p className="mt-2 text-xs text-rose-400">{errorMsg}</p>}
          </form>
        )}

        <div className="mt-5 border-t border-white/10 pt-3.5 text-center">
          <p className="mb-1.5 text-[11px] text-white/45">
            Lost access to your old device?
          </p>
          <Link
            href="/recover?force=true"
            onClick={onClose}
            className="inline-flex items-center justify-center gap-1 font-mono text-xs font-medium text-white underline decoration-[#00C8FF] underline-offset-4 transition-colors hover:text-[#5CE1FF]"
          >
            Restore existing account (PIN / Recovery Key) →
          </Link>
        </div>
    </>
  );

  if (embedded) return modalBody;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div
        ref={backdropRef}
        className="absolute inset-0 bg-black/70"
        onClick={() => requestClose()}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sync-modal-title"
        className="glass-panel relative max-h-[90dvh] w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-w-sm sm:rounded-card sm:pb-5"
        style={{ boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}
      >
        <div ref={contentRef} className="w-full">
          {modalBody}
        </div>
      </div>
    </div>
  );
}
