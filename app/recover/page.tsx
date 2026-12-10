"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DEVICE_ID_KEY,
  RECOVERY_DONE_KEY,
  formatUserError,
  loadDashboard,
  recoverAccount,
} from "@/lib/device";
import { validateRecoveryFields } from "@/lib/uiValidation";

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
  const [fieldErrors, setFieldErrors] = useState<{
    regNo?: string;
    pin?: string;
    recoveryKey?: string;
  }>({});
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
    (async () => {
      const isForced = new URLSearchParams(window.location.search).get("force") === "true";
      setForceShow(isForced);
      if (isForced) {
        setStep("form");
        return;
      }

      if (localStorage.getItem(RECOVERY_DONE_KEY) === "true") {
        router.replace("/");
        return;
      }

      const hasLocalDevice = Boolean(localStorage.getItem(DEVICE_ID_KEY));
      if (hasLocalDevice) {
        try {
          const data = await loadDashboard();
          if (Array.isArray(data.marks) && data.marks.length > 0) {
            localStorage.setItem(RECOVERY_DONE_KEY, "true");
            router.replace("/");
            return;
          }
        } catch {
          // Stay on recovery form if check fails
        }
      }

      setStep("form");
    })();
  }, [router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errs = validateRecoveryFields(mode, { regNo, pin, recoveryKey });
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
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
      <main className="mx-auto flex min-h-[100dvh] max-w-lg flex-col items-center justify-center px-4 py-8">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/25 border-t-sky-400" />
          <p className="font-mono text-xs leading-4 text-white/75">Checking device…</p>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-[100dvh] max-w-lg flex-col items-center justify-center px-4 py-8 sm:px-6">
      <div className="mb-8 w-full text-left">
        <p className="mb-2 font-mono text-xs leading-4 uppercase tracking-[0.08em] text-white/70">
          MBA · Grade Tracker
        </p>
        <h1 className="font-sans text-[32px] leading-10 font-bold tracking-[-0.02em] text-white">
          Recover Your Data
        </h1>
        <p className="mt-2 max-w-[65ch] text-base leading-6 text-white/75">
          Verify ownership with your Registration No. + Recovery PIN or your Backup Recovery Key.
        </p>
        {forceShow && (
          <p className="mt-2 font-mono text-xs leading-4 uppercase tracking-[0.06em] text-amber-300">
            ⚠ Force mode active
          </p>
        )}
      </div>

      <div className="w-full rounded-2xl border border-white/15 bg-white/[0.04] p-6 shadow-2xl backdrop-blur-xl">
        {step === "form" && (
          <>
            {isOffline && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs leading-4 text-amber-200">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>Offline — connect to the internet to verify and restore your account.</span>
              </div>
            )}

            <div className="mb-6 flex gap-2 rounded-xl border border-white/10 bg-white/[0.04] p-1">
              <button
                type="button"
                onClick={() => {
                  setMode("pin");
                  setError(null);
                  setFieldErrors({});
                }}
                className={`btn-press inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg px-3 py-2 text-sm leading-5 font-semibold transition-colors ${
                  mode === "pin" ? "bg-white/15 text-white" : "text-white/75 hover:text-white"
                }`}
              >
                Reg No + PIN
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("key");
                  setError(null);
                  setFieldErrors({});
                }}
                className={`btn-press inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg px-3 py-2 text-sm leading-5 font-semibold transition-colors ${
                  mode === "key" ? "bg-white/15 text-white" : "text-white/75 hover:text-white"
                }`}
              >
                Recovery Key
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              {mode === "pin" ? (
                <>
                  <div>
                    <label className="block">
                      <span className="mb-2 block font-mono text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                        Registration No
                      </span>
                      <input
                        type="text"
                        aria-invalid={Boolean(fieldErrors.regNo)}
                        value={regNo}
                        onChange={(e) => {
                          setRegNo(e.target.value);
                          setError(null);
                          setFieldErrors((prev) => ({ ...prev, regNo: undefined }));
                        }}
                        onBlur={() => {
                          const errs = validateRecoveryFields("pin", { regNo, pin, recoveryKey });
                          setFieldErrors((prev) => ({ ...prev, regNo: errs.regNo }));
                        }}
                        placeholder="e.g. 2410506"
                        className={`glass-input px-4 text-left${
                          fieldErrors.regNo ? " glass-input--error" : ""
                        }`}
                        style={{ textAlign: "left" }}
                        autoFocus
                      />
                    </label>
                    {fieldErrors.regNo && (
                      <p role="alert" className="mt-1 flex items-center gap-1 text-xs leading-4 text-rose-300">
                        <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                        </svg>
                        <span>{fieldErrors.regNo}</span>
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block">
                      <span className="mb-2 block font-mono text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                        Recovery PIN
                      </span>
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        aria-invalid={Boolean(fieldErrors.pin)}
                        value={pin}
                        onChange={(e) => {
                          setPin(e.target.value.replace(/\D/g, ""));
                          setError(null);
                          setFieldErrors((prev) => ({ ...prev, pin: undefined }));
                        }}
                        onBlur={() => {
                          const errs = validateRecoveryFields("pin", { regNo, pin, recoveryKey });
                          setFieldErrors((prev) => ({ ...prev, pin: errs.pin }));
                        }}
                        placeholder="4–6 digit PIN"
                        className={`glass-input px-4 text-left tracking-widest${
                          fieldErrors.pin ? " glass-input--error" : ""
                        }`}
                        style={{ textAlign: "left" }}
                      />
                    </label>
                    {fieldErrors.pin && (
                      <p role="alert" className="mt-1 flex items-center gap-1 text-xs leading-4 text-rose-300">
                        <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                        </svg>
                        <span>{fieldErrors.pin}</span>
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <div>
                  <label className="block">
                    <span className="mb-2 block font-mono text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                      Backup Recovery Key
                    </span>
                    <input
                      type="text"
                      aria-invalid={Boolean(fieldErrors.recoveryKey)}
                      value={recoveryKey}
                      onChange={(e) => {
                        setRecoveryKey(e.target.value);
                        setError(null);
                        setFieldErrors((prev) => ({ ...prev, recoveryKey: undefined }));
                      }}
                      onBlur={() => {
                        const errs = validateRecoveryFields("key", { regNo, pin, recoveryKey });
                        setFieldErrors((prev) => ({ ...prev, recoveryKey: errs.recoveryKey }));
                      }}
                      placeholder="MBA-XXXX-XXXX-XXXX-XXXX"
                      className={`glass-input px-4 text-left font-mono uppercase${
                        fieldErrors.recoveryKey ? " glass-input--error" : ""
                      }`}
                      style={{ textAlign: "left" }}
                      autoFocus
                    />
                  </label>
                  {fieldErrors.recoveryKey && (
                    <p role="alert" className="mt-1 flex items-center gap-1 text-xs leading-4 text-rose-300">
                      <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                      </svg>
                      <span>{fieldErrors.recoveryKey}</span>
                    </p>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={
                  loading ||
                  (mode === "key"
                    ? recoveryKey.trim().length < 10
                    : !regNo.trim() || !/^\d{4,6}$/.test(pin))
                }
                className="btn-press mt-2 inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {loading ? "Verifying…" : "Restore my data"}
              </button>
            </form>

            {error && (
              <p role="alert" className="mt-4 flex items-center gap-2 text-sm leading-5 text-rose-300">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{error}</span>
              </p>
            )}
          </>
        )}

        {step === "success" && (
          <div className="flex flex-col items-center gap-4 py-4 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-emerald-400/35 bg-emerald-500/15">
              <svg className="h-7 w-7 text-emerald-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <div>
              <p className="font-sans text-xl leading-7 font-bold text-white">Data Restored!</p>
              <p className="mt-2 max-w-[65ch] text-base leading-6 text-white/75">
                Device linked{restoredName ? <> to <span className="font-semibold text-white">{restoredName}</span></> : ""}. Your marks are back.
              </p>
            </div>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] transition-opacity hover:opacity-90"
            >
              Go to Grade Tracker →
            </button>
          </div>
        )}
      </div>

      <div className="mt-6 flex flex-col items-center gap-2 text-center">
        <a
          href="/"
          className="btn-press inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 py-2 font-mono text-xs leading-4 font-semibold text-white/75 transition-colors hover:bg-white/10 hover:text-white"
        >
          ← Back to Grade Tracker
        </a>
        <p className="font-mono text-xs leading-4 text-white/70">
          No Recovery PIN or Key set? Contact Philip Samuel Rajan A Y
        </p>
      </div>
    </main>
  );
}
