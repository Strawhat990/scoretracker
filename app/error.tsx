"use client";

import Link from "next/link";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center px-4 text-center">
      <p className="font-mono text-5xl font-bold text-rose-400/40">!</p>
      <h1 className="mt-4 font-serif text-xl font-bold text-white">
        Something went wrong
      </h1>
      <p className="mt-2 max-w-sm text-sm text-white/50">
        {process.env.NODE_ENV === "production"
          ? "An unexpected error occurred. Please try again."
          : error.message}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="btn-press inline-flex h-10 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] px-5 text-sm font-medium text-white/80 transition-all hover:bg-white/10 hover:text-white"
        >
          Try again
        </button>
        <Link
          href="/"
          className="btn-press inline-flex h-10 items-center justify-center rounded-full border border-[#C81E32]/50 bg-[#C81E32] px-5 text-sm font-medium text-white transition-all hover:bg-[#B91C1C]"
        >
          ← Back to dashboard
        </Link>
      </div>
    </main>
  );
}
