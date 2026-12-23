"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DEVICE_ID_KEY,
  PENDING_EXTRA_KEY,
  PENDING_MARKS_KEY,
  RECOVERY_DONE_KEY,
  formatUserError,
  isAuthRejectionError,
  loadDashboard,
  recoverAccount,
  safeJsonParse,
} from "@/lib/device";
import { RecoverCardSkeleton } from "@/components/PageSkeletons";
import GoogleIcon from "@/components/GoogleIcon";
import RotatingBrandHeader from "@/components/RotatingBrandHeader";
import { IS_DEV_UI_PREVIEW } from "@/lib/previewData";

type Step = "checking" | "form" | "success";
type Mode = "pin" | "key";

interface RecoverClientProps {
  googleAuthEnabled?: boolean;
}

export default function RecoverClient({ googleAuthEnabled = false }: RecoverClientProps) {
  const router = useRouter();

  const [step, setStep] = useState<Step>("checking");
  const [forceShow, setForceShow] = useState(false);
  const [mode, setMode] = useState<Mode>("pin");
  const [regNo, setRegNo] = useState("");
  const [pin, setPin] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [restoredName, setRestoredName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [hasUnsyncedDrafts, setHasUnsyncedDrafts] = useState(false);

  useEffect(() => {
    setIsOffline(typeof navigator !== "undefined" && navigator.onLine === false);
    try {
      const pendingMarks = safeJsonParse<Record<string, unknown>>(
        localStorage.getItem(PENDING_MARKS_KEY) ?? ""
      );
      const pendingExtra = safeJsonParse<Record<string, unknown>>(
        localStorage.getItem(PENDING_EXTRA_KEY) ?? ""
      );
      const marksCount =
        pendingMarks && typeof pendingMarks === "object" && !Array.isArray(pendingMarks)
          ? Object.keys(pendingMarks).length
          : 0;
      const extraCount =
        pendingExtra && typeof pendingExtra === "object" && !Array.isArray(pendingExtra)
          ? Object.keys(pendingExtra).length
          : 0;
      setHasUnsyncedDrafts(marksCount > 0 || extraCount > 0);
    } catch {
      setHasUnsyncedDrafts(false);
    }
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    if (IS_DEV_UI_PREVIEW) {
      setStep("form");
      return;
    }

    let cancelled = false;
    (async () => {
      const isForced = new URLSearchParams(window.location.search).get("force") === "true";
      if (!cancelled) setForceShow(isForced);
      if (isForced) {
        if (!cancelled) setStep("form");
        return;
      }

      const hasLocalDevice = Boolean(localStorage.getItem(DEVICE_ID_KEY));
      if (!hasLocalDevice) {
        localStorage.removeItem(RECOVERY_DONE_KEY);
        if (!cancelled) setStep("form");
        return;
      }

      const wasRecovered = localStorage.getItem(RECOVERY_DONE_KEY) === "true";
      try {
        const data = await loadDashboard();
        if (cancelled) return;
        if (wasRecovered || (Array.isArray(data.marks) && data.marks.length > 0)) {
          localStorage.setItem(RECOVERY_DONE_KEY, "true");
          router.replace("/");
          return;
        }
      } catch (err: unknown) {
        if (isAuthRejectionError(err)) {
          localStorage.removeItem(RECOVERY_DONE_KEY);
        }
      }

      if (!cancelled) setStep("form");
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setError("No internet connection. Account recovery requires internet access.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const result =
        mode === "key"
          ? await recoverAccount({ mode: "key", recoveryKey })
          : await recoverAccount({ mode: "pin", regNo, pin });

      setRestoredName(result.profileName);
      setStep("success");
    } catch (err: unknown) {
      setError(formatUserError(err, "Invalid recovery credentials."));
    } finally {
      setLoading(false);
    }
  }

  if (step === "checking") {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        aria-busy="true"
        aria-label="Checking device session"
        className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4 pb-28"
      >
        <div className="mb-8 text-center">
          <RotatingBrandHeader as="div" size="sm" showSubtitle={false} centered className="mb-3" />
          <h1 className="font-display text-2xl font-extrabold tracking-[-0.025em] text-white sm:text-[26px]">
            Recover Your Data
          </h1>
          <p className="mt-2 text-sm text-white/50 max-w-sm mx-auto">
            Sign in with Google, or verify ownership with your Registration No. + Recovery PIN or Backup Recovery Key.
          </p>
        </div>
        <RecoverCardSkeleton />
      </main>
    );
  }

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4 pb-28">
      <div className="mb-8 text-center">
        <RotatingBrandHeader as="div" size="sm" showSubtitle={false} centered className="mb-3" />
        <h1 className="font-display text-2xl font-extrabold tracking-[-0.025em] text-white sm:text-[26px]">
          Recover Your Data
        </h1>
        <p className="mt-2 text-sm text-white/50 max-w-sm mx-auto">
          Sign in with Google, or verify ownership with your Registration No. + Recovery PIN or Backup Recovery Key.
        </p>
        {forceShow && (
          <p className="mt-2 font-mono text-[10px] text-amber-400/60 uppercase tracking-widest">
            ⚠ Force mode active
          </p>
        )}
      </div>

      <div className="w-full rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-xl shadow-2xl sm:p-6">
        {step === "form" && (
          <>
            {isOffline && (
              <div className="mb-4 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Offline — connect to the internet to verify and restore your account.
              </div>
            )}
            {hasUnsyncedDrafts && (
              <div className="mb-4 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
                This device has unsynced local mark edits. Restoring another account discards unsaved local edits on this browser.{" "}
                <Link href="/" className="underline decoration-[#9B6BFF] underline-offset-2 text-white hover:text-[#B794FF]">
                  Return to dashboard
                </Link>
              </div>
            )}

            {googleAuthEnabled && (
              <div className="mb-5 border-b border-white/10 pb-5">
                <button
                  type="button"
                  disabled={isOffline || loading}
                  onClick={() => {
                    window.location.assign("/?startGoogle=1");
                  }}
                  className="btn-press inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-white/[0.08] px-4 text-sm font-medium text-white transition-colors hover:border-white/35 hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <GoogleIcon className="h-4 w-4 shrink-0" />
                  <span>Sign in with Google</span>
                </button>
                <p className="mt-2 text-center font-mono text-[10px] text-white/40">
                  Linked Google before? Instant restore — no PIN needed.
                </p>
              </div>
            )}

            <div className="mb-5 flex rounded-[10px] bg-white/5 p-1">
              <button
                type="button"
                onClick={() => { setMode("pin"); setError(null); }}
                className={`inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg px-2 py-2 text-xs font-medium transition-colors sm:text-sm ${
                  mode === "pin" ? "bg-[#3B48F6] text-white" : "text-white/60 hover:text-white"
                }`}
              >
                Reg No + PIN
              </button>
              <button
                type="button"
                onClick={() => { setMode("key"); setError(null); }}
                className={`inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg px-2 py-2 text-xs font-medium transition-colors sm:text-sm ${
                  mode === "key" ? "bg-[#3B48F6] text-white" : "text-white/60 hover:text-white"
                }`}
              >
                Recovery Key
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col gap-3">
              {mode === "pin" ? (
                <>
                  <label className="block">
                    <span className="mb-1 block font-mono text-[11px] uppercase tracking-widest text-white/40">
                      Registration No
                    </span>
                    <input
                      name="regNo"
                      type="text"
                      autoComplete="username"
                      spellCheck={false}
                      value={regNo}
                      onChange={(e) => { setRegNo(e.target.value); setError(null); }}
                      placeholder="e.g. 2410506"
                      className="glass-input text-left px-4"
                      style={{ textAlign: "left" }}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block font-mono text-[11px] uppercase tracking-widest text-white/40">
                      Recovery PIN
                    </span>
                    <input
                      name="pin"
                      type="password"
                      inputMode="numeric"
                      autoComplete="current-password"
                      maxLength={6}
                      value={pin}
                      onChange={(e) => { setPin(e.target.value.replace(/\D/g, "")); setError(null); }}
                      placeholder="4–6 digit PIN"
                      className="glass-input text-left px-4 tracking-widest"
                      style={{ textAlign: "left" }}
                    />
                  </label>
                </>
              ) : (
                <label className="block">
                  <span className="mb-1 block font-mono text-[11px] uppercase tracking-widest text-white/40">
                    Backup Recovery Key
                  </span>
                  <input
                    name="recoveryKey"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={recoveryKey}
                    onChange={(e) => { setRecoveryKey(e.target.value); setError(null); }}
                    placeholder="MBA-XXXX-XXXX-XXXX-XXXX"
                    className="glass-input text-left px-4 font-mono uppercase"
                    style={{ textAlign: "left" }}
                  />
                </label>
              )}

              <button
                type="submit"
                disabled={
                  loading ||
                  (mode === "key"
                    ? recoveryKey.trim().length < 10
                    : !regNo.trim() || !/^\d{4,6}$/.test(pin))
                }
                className="btn-press mt-2 inline-flex h-10 w-full items-center justify-center rounded-full border border-[#3B48F6]/60 bg-[#3B48F6] px-5 text-sm font-semibold text-white transition-[background-color,border-color,color,transform,opacity] hover:bg-[#303CE0] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {loading ? "Verifying…" : "Restore my data"}
              </button>
            </form>

            {error && (
              <p role="alert" className="mt-4 text-sm text-rose-400/80 text-center">{error}</p>
            )}
          </>
        )}

        {step === "success" && (
          <div className="flex flex-col items-center gap-5 py-4 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-500/10">
              <svg aria-hidden="true" className="h-7 w-7 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <div>
              <p className="font-serif text-lg font-bold text-white">Data Restored!</p>
              <p className="mt-1 text-sm text-white/50">
                Device linked{restoredName ? <> to <span className="text-white font-medium">{restoredName}</span></> : ""}. Your marks are back.
              </p>
            </div>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="btn-press inline-flex h-10 items-center justify-center rounded-full border border-[#3B48F6]/60 bg-[#3B48F6] px-6 text-sm font-semibold text-white transition-[background-color,border-color,color,transform,opacity] hover:bg-[#303CE0]"
            >
              Go to Grade Tracker →
            </button>
          </div>
        )}
      </div>

      <div className="mt-6 flex flex-col items-center gap-2 text-center">
        <Link
          href="/"
          className="font-mono text-xs text-white/50 transition-colors hover:text-white/80"
        >
          ← Back to Grade Tracker
        </Link>
        <p className="text-[11px] text-white/35 font-mono">
          No Recovery PIN or Key set? Contact Philip Samuel Rajan A Y
        </p>
        <p className="text-[10px] text-white/30">
          Never share your PIN or Recovery Key over email or chat. Check you are on the official app URL before entering credentials.
        </p>
      </div>
    </main>
  );
}
