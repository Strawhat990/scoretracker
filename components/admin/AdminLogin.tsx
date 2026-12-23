"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { fetchWithTimeout, formatUserError } from "@/lib/device";
import RotatingBrandHeader from "@/components/RotatingBrandHeader";

export interface AdminLoginProps {
  configured?: boolean;
}

export default function AdminLogin({ configured = true }: AdminLoginProps) {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const payload: { username: string; password: string; totp?: string } = {
        username,
        password,
      };
      if (totp.trim()) {
        payload.totp = totp.trim();
      }
      const res = await fetchWithTimeout("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error ?? "Sign-in failed");
        return;
      }
      router.refresh();
    } catch (err: unknown) {
      setError(formatUserError(err, "Network error. Please try again."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4">
      <div className="mb-7 text-center">
        <RotatingBrandHeader as="div" size="sm" showSubtitle={false} centered className="mb-3" />
        <p className="mb-1.5 font-mono text-[11px] uppercase tracking-widest text-[#B794FF]">
          MBA · Score Tracker
        </p>
        <h1 className="font-display text-2xl font-extrabold tracking-[-0.025em] text-white">Admin Console</h1>
        <p className="mt-1.5 text-sm text-white/45">
          Sign in with administrator credentials to inspect and manage records.
        </p>
      </div>

      <div className="glass-card--static w-full rounded-2xl p-6">
        {!configured && (
          <div
            role="status"
            className="mb-4 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
          >
            Admin console authentication is unavailable on this deployment.
          </div>
        )}
        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-white/45">
              Username
            </span>
            <input
              name="username"
              type="text"
              autoComplete="username"
              spellCheck={false}
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                setError(null);
              }}
              placeholder="Admin username"
              className="glass-input px-4 text-left"
              style={{ textAlign: "left" }}
              autoFocus
              required
            />
          </label>

          <label className="block">
            <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-white/45">
              Password
            </span>
            <div className="relative">
              <input
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                placeholder="••••••••••••"
                className="glass-input px-4 pr-16 text-left"
                style={{ textAlign: "left" }}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 inline-flex h-7 -translate-y-1/2 items-center justify-center rounded-md px-2 font-mono text-[10px] uppercase text-white/50 hover:bg-white/10 hover:text-white"
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </label>

          <label className="block">
            <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-white/45">
              Authenticator Code <span className="text-white/30">(if 2FA enabled)</span>
            </span>
            <input
              name="totp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              spellCheck={false}
              maxLength={6}
              value={totp}
              onChange={(e) => {
                setTotp(e.target.value.replace(/\D/g, "").slice(0, 6));
                setError(null);
              }}
              placeholder="6-digit TOTP"
              className="glass-input px-4 text-left tracking-widest"
              style={{ textAlign: "left" }}
            />
          </label>

          {error && (
            <div role="alert" className="rounded-xl border border-rose-400/25 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !configured || !username.trim() || !password}
            className="btn-press inline-flex h-10 w-full items-center justify-center rounded-xl bg-[#3B48F6] text-sm font-semibold text-white transition-colors hover:bg-[#303CE0] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>

      <Link
        href="/"
        className="mt-6 font-mono text-xs text-white/40 transition-colors hover:text-white/75"
      >
        ← Back to Grade Tracker
      </Link>
    </main>
  );
}
