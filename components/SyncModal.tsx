"use client";

import { useState } from "react";
import { createSyncCode, generateBackupRecoveryKey, redeemSyncCode } from "@/lib/device";

interface SyncModalProps {
  hasRecoveryKey?: boolean;
  onClose: () => void;
  onSynced: () => void; // called after a successful redeem, to reload data
  onRecoveryKeyGenerated?: () => void;
}

const ACCENT = "#93C5FD";
const GLOW = "rgba(147,197,253,0.5)";

export default function SyncModal({
  hasRecoveryKey = false,
  onClose,
  onSynced,
  onRecoveryKeyGenerated,
}: SyncModalProps) {
  const [tab, setTab] = useState<"generate" | "enter">("generate");
  const [code, setCode] = useState<string | null>(null);
  const [entered, setEntered] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "success">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<"idle" | "loading" | "copied" | "error">("idle");
  const [keyError, setKeyError] = useState("");

  async function handleGenerate() {
    setStatus("loading");
    setErrorMsg("");
    try {
      const c = await createSyncCode();
      setCode(c);
      setStatus("idle");
    } catch (err: any) {
      setErrorMsg(err.message ?? "Couldn't generate a code. Try again.");
      setStatus("error");
    }
  }

  async function handleRedeem() {
    if (entered.length !== 6) return;
    setStatus("loading");
    setErrorMsg("");
    try {
      await redeemSyncCode(entered);
      setStatus("success");
      setTimeout(() => {
        onSynced();
      }, 900);
    } catch (err: any) {
      setErrorMsg(err.message ?? "That code is invalid or has expired.");
      setStatus("error");
    }
  }

  async function handleGenerateRecoveryKey() {
    setKeyStatus("loading");
    setKeyError("");
    try {
      const key = await generateBackupRecoveryKey();
      setRecoveryKey(key);
      setKeyStatus("idle");
      onRecoveryKeyGenerated?.();
    } catch (err: any) {
      setKeyError(err.message ?? "Could not generate recovery key.");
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
      // Clipboard blocked — key remains selectable on screen
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center">
      <div
        className="glass-panel w-full max-w-sm rounded-t-card p-5 sm:rounded-card"
        style={{ boxShadow: `0 0 40px 4px ${GLOW}, 0 20px 60px rgba(0,0,0,0.5)` }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-serif text-lg font-semibold text-white">Sync device</h2>
          <button onClick={onClose} className="rounded-full p-1 text-white/50 hover:bg-white/10 hover:text-white">
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="mb-4 flex rounded-[10px] bg-white/5 p-1">
          <button
            onClick={() => { setTab("generate"); setStatus("idle"); setErrorMsg(""); }}
            className={`flex-1 rounded-lg py-1.5 text-sm font-medium transition-colors ${
              tab === "generate" ? "bg-white/15 text-white" : "text-white/45"
            }`}
          >
            This is my primary device
          </button>
          <button
            onClick={() => { setTab("enter"); setStatus("idle"); setErrorMsg(""); }}
            className={`flex-1 rounded-lg py-1.5 text-sm font-medium transition-colors ${
              tab === "enter" ? "bg-white/15 text-white" : "text-white/45"
            }`}
          >
            I have a code
          </button>
        </div>

        {tab === "generate" && (
          <div className="text-center">
            <p className="mb-4 text-sm text-white/50">
              Generate a code, then enter it on your other device within 10 minutes.
            </p>
            {code ? (
              <div
                className="mb-4 rounded-[10px] border border-dashed py-4"
                style={{ borderColor: "rgba(147,197,253,0.5)", background: "rgba(147,197,253,0.08)" }}
              >
                <span
                  className="font-mono text-3xl font-semibold tracking-[0.3em] text-white"
                  style={{ textShadow: `0 0 16px ${GLOW}` }}
                >
                  {code}
                </span>
              </div>
            ) : (
              <button
                onClick={handleGenerate}
                disabled={status === "loading"}
                className="mb-4 w-full rounded-[10px] py-2.5 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{ background: ACCENT, color: "#0A0E1A", boxShadow: `0 0 16px ${GLOW}` }}
              >
                {status === "loading" ? "Generating…" : "Generate code"}
              </button>
            )}
            {status === "error" && <p className="text-xs text-rose-400">{errorMsg}</p>}

            {/* Backup Recovery Key section */}
            <div className="mt-4 border-t border-white/10 pt-4 text-left">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-medium text-white/80">Backup Recovery Key</p>
                  <p className="text-[11px] text-white/40">
                    {hasRecoveryKey ? "Saved privately — rotate anytime" : "Save a key to restore if you lose this phone"}
                  </p>
                </div>
                <button
                  onClick={handleGenerateRecoveryKey}
                  disabled={keyStatus === "loading"}
                  className="shrink-0 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 font-mono text-[11px] text-white/80 hover:bg-white/10 disabled:opacity-40"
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
                    <code className="select-all font-mono text-xs font-semibold text-white">
                      {recoveryKey}
                    </code>
                    <button
                      onClick={handleCopyKey}
                      className="rounded bg-white/10 px-2 py-1 font-mono text-[10px] text-white hover:bg-white/20"
                    >
                      {keyStatus === "copied" ? "Copied ✓" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
              {keyStatus === "error" && <p className="mt-2 text-xs text-rose-400">{keyError}</p>}
            </div>
          </div>
        )}

        {tab === "enter" && (
          <div>
            <p className="mb-4 text-sm text-white/50">
              Enter the 6-digit code shown on your primary device. This will link this device to
              that dataset.
            </p>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={entered}
              onChange={(e) => setEntered(e.target.value.replace(/\D/g, ""))}
              placeholder="000000"
              className="glass-input mb-3 py-3 text-2xl tracking-[0.4em]"
              style={{ ["--accent" as any]: ACCENT, ["--glow" as any]: GLOW }}
            />
            <button
              onClick={handleRedeem}
              disabled={entered.length !== 6 || status === "loading"}
              className="w-full rounded-[10px] py-2.5 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-40"
              style={{ background: ACCENT, color: "#0A0E1A", boxShadow: `0 0 16px ${GLOW}` }}
            >
              {status === "loading"
                ? "Syncing…"
                : status === "success"
                ? "Synced ✓"
                : "Sync this device"}
            </button>
            {status === "error" && <p className="mt-2 text-xs text-rose-400">{errorMsg}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
