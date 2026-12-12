"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DEVICE_ID_KEY,
  RECOVERY_DONE_KEY,
  formatUserError,
  isAuthRejectionError,
  loadDashboard,
  recoverAccount,
} from "@/lib/device";

type Step = "checking" | "form" | "success";
type Mode = "pin" | "key";

export default function RecoverPage() {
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

  useEffect(() => {
    setIsOffline(typeof navigator !== "undefined" && navigator.onLine === false);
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
    let cancelled = false;
    (async () => {
      const isForced = new URLSearchParams(window.location.search).get("force") === "true";
      if (!cancelled) setForceShow(isForced);
      if (isForced) {
        if (!cancelled) setStep("form");
        return;
      }

      // Fast-redirect home only when this device actually has a valid active session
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
        // Stay on recovery form if session check fails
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
      <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4">
        <div className="mb-8 text-center">
          <p className="font-mono text-xs uppercase tracking-widest text-white/40 mb-2">
            MBA · Grade Tracker
          </p>
          <h1 className="font-serif text-2xl font-bold text-white">
            Recover Your Data
          </h1>
          <p className="mt-2 text-sm text-white/50 max-w-sm mx-auto">
            Verify ownership with your Registration No. + Recovery PIN or your Backup Recovery Key.
          </p>
        </div>
        <div className="w-full rounded-2xl border border-white/10 bg-white/[0.04] p-6 backdrop-blur-xl shadow-2xl">
          <div className="flex flex-col items-center gap-3 py-8">
            <div className="h-6 w-6 rounded-full border-2 border-white/20 border-t-sky-400 animate-spin" />
            <p className="font-mono text-xs text-white/40">Checking device…</p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4">
      <div className="mb-8 text-center">
        <p className="font-mono text-xs uppercase tracking-widest text-white/40 mb-2">
          MBA · Grade Tracker
        </p>
        <h1 className="font-serif text-2xl font-bold text-white">
          Recover Your Data
        </h1>
        <p className="mt-2 text-sm text-white/50 max-w-sm mx-auto">
          Verify ownership with your Registration No. + Recovery PIN or your Backup Recovery Key.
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
            <div className="mb-5 flex rounded-[10px] bg-white/5 p-1">
              <button
                type="button"
                onClick={() => { setMode("pin"); setError(null); }}
                className={`inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg px-2 py-2 text-xs font-medium transition-colors sm:text-sm ${
                  mode === "pin" ? "bg-white/15 text-white" : "text-white/50 hover:text-white/80"
                }`}
              >
                Reg No + PIN
              </button>
              <button
                type="button"
                onClick={() => { setMode("key"); setError(null); }}
                className={`inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg px-2 py-2 text-xs font-medium transition-colors sm:text-sm ${
                  mode === "key" ? "bg-white/15 text-white" : "text-white/50 hover:text-white/80"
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
                      type="text"
                      value={regNo}
                      onChange={(e) => { setRegNo(e.target.value); setError(null); }}
                      placeholder="e.g. 2410506"
                      className="glass-input text-left px-4"
                      style={{ textAlign: "left" }}
                      autoFocus
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block font-mono text-[11px] uppercase tracking-widest text-white/40">
                      Recovery PIN
                    </span>
                    <input
                      type="password"
                      inputMode="numeric"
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
                    type="text"
                    value={recoveryKey}
                    onChange={(e) => { setRecoveryKey(e.target.value); setError(null); }}
                    placeholder="MBA-XXXX-XXXX-XXXX-XXXX"
                    className="glass-input text-left px-4 font-mono uppercase"
                    style={{ textAlign: "left" }}
                    autoFocus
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
                className="btn-press mt-2 inline-flex h-10 w-full items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-500/20 px-5 text-sm font-semibold text-emerald-300 transition-all hover:bg-emerald-500/30 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {loading ? "Verifying…" : "Restore my data"}
              </button>
            </form>

            {error && (
              <p className="mt-4 text-sm text-rose-400/80 text-center">{error}</p>
            )}
          </>
        )}

        {step === "success" && (
          <div className="flex flex-col items-center gap-5 py-4 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-500/10">
              <svg className="h-7 w-7 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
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
              className="btn-press inline-flex h-10 items-center justify-center rounded-full border border-sky-400/30 bg-sky-500/20 px-6 text-sm font-semibold text-sky-300 transition-all hover:bg-sky-500/30 hover:text-sky-200"
            >
              Go to Grade Tracker →
            </button>
          </div>
        )}
      </div>

      <div className="mt-6 flex flex-col items-center gap-2 text-center">
        <a
          href="/"
          className="font-mono text-xs text-white/50 transition-colors hover:text-white/80"
        >
          ← Back to Grade Tracker
        </a>
        <p className="text-[11px] text-white/35 font-mono">
          No Recovery PIN or Key set? Contact Philip Samuel Rajan A Y
        </p>
      </div>
    </main>
  );
}
