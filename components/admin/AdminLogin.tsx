"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function AdminLogin() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ username?: string; password?: string }>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errs: { username?: string; password?: string } = {};
    if (!username.trim()) errs.username = "Enter administrator username.";
    if (!password) errs.password = "Enter administrator password.";
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error ?? "Sign-in failed");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-[100dvh] max-w-md flex-col items-center justify-center px-4 py-8 sm:px-6">
      <div className="mb-8 w-full text-left">
        <p className="mb-2 font-mono text-xs leading-4 uppercase tracking-[0.08em] text-sky-300">
          MBA · Score Tracker
        </p>
        <h1 className="font-sans text-[32px] leading-10 font-bold tracking-[-0.02em] text-white">
          Admin Console
        </h1>
        <p className="mt-2 max-w-[65ch] text-base leading-6 text-white/75">
          Sign in with administrator credentials to inspect and manage records.
        </p>
      </div>

      <div className="glass-card--static w-full rounded-2xl p-6">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block">
              <span className="mb-2 block font-mono text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                Username
              </span>
              <input
                type="text"
                autoComplete="username"
                aria-invalid={Boolean(fieldErrors.username)}
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  setError(null);
                  setFieldErrors((prev) => ({ ...prev, username: undefined }));
                }}
                onBlur={() => {
                  if (!username.trim()) {
                    setFieldErrors((prev) => ({ ...prev, username: "Enter administrator username." }));
                  }
                }}
                placeholder="Admin username"
                className={`glass-input px-4 text-left${
                  fieldErrors.username ? " glass-input--error" : ""
                }`}
                style={{ textAlign: "left" }}
                autoFocus
                required
              />
            </label>
            {fieldErrors.username && (
              <p role="alert" className="mt-1 flex items-center gap-1 text-xs leading-4 text-rose-300">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{fieldErrors.username}</span>
              </p>
            )}
          </div>

          <div>
            <label className="block">
              <span className="mb-2 block font-mono text-xs leading-4 font-semibold uppercase tracking-[0.06em] text-white/80">
                Password
              </span>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  aria-invalid={Boolean(fieldErrors.password)}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError(null);
                    setFieldErrors((prev) => ({ ...prev, password: undefined }));
                  }}
                  onBlur={() => {
                    if (!password) {
                      setFieldErrors((prev) => ({ ...prev, password: "Enter administrator password." }));
                    }
                  }}
                  placeholder="••••••••••••"
                  className={`glass-input px-4 pr-20 text-left${
                    fieldErrors.password ? " glass-input--error" : ""
                  }`}
                  style={{ textAlign: "left" }}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="btn-press absolute right-1 top-1/2 inline-flex min-h-[36px] min-w-[44px] -translate-y-1/2 select-none items-center justify-center rounded-lg px-3 font-mono text-xs leading-4 font-semibold uppercase text-white/80 hover:bg-white/10 hover:text-white"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </label>
            {fieldErrors.password && (
              <p role="alert" className="mt-1 flex items-center gap-1 text-xs leading-4 text-rose-300">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{fieldErrors.password}</span>
              </p>
            )}
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-sm leading-5 text-rose-300">
              <svg className="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
              </svg>
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !username.trim() || !password}
            className="btn-press inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>

      <a
        href="/"
        className="btn-press mt-6 inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 py-2 font-mono text-xs leading-4 font-semibold text-white/75 transition-colors hover:bg-white/10 hover:text-white"
      >
        ← Back to Grade Tracker
      </a>
    </main>
  );
}
