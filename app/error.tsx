"use client";

import Link from "next/link";
import { useEffect } from "react";

function isChunkLoadError(err: Error | null | undefined): boolean {
  if (!err) return false;
  const msg = `${err.name} ${err.message}`.toLowerCase();
  return (
    msg.includes("chunkloaderror") ||
    msg.includes("loading chunk") ||
    msg.includes("failed to fetch dynamically imported module")
  );
}

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const chunkError = isChunkLoadError(error);

  useEffect(() => {
    if (!chunkError || typeof window === "undefined") return;
    try {
      const key = "mba-tracker:chunk-reload-attempted";
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, "1");
        window.location.reload();
      }
    } catch {
      /* ignore sessionStorage access failure */
    }
  }, [chunkError]);

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center px-4 text-center">
      <p className="font-mono text-5xl font-bold text-rose-400/40">!</p>
      <h1 className="mt-4 font-serif text-xl font-bold text-white">
        {chunkError ? "App update available" : "Something went wrong"}
      </h1>
      <p className="mt-2 max-w-sm text-sm text-white/50">
        {chunkError
          ? "A newer version was deployed. Refresh to load the updated app files."
          : process.env.NODE_ENV === "production"
          ? "An unexpected error occurred. Please try again."
          : error.message}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => (chunkError ? window.location.reload() : reset())}
          className="btn-press inline-flex h-10 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] px-5 text-sm font-medium text-white/80 transition-[background-color,border-color,color,transform] hover:bg-white/10 hover:text-white"
        >
          {chunkError ? "Refresh app" : "Try again"}
        </button>
        <Link
          href="/"
          className="btn-press inline-flex h-10 items-center justify-center rounded-full border border-[#3B48F6]/60 bg-[#3B48F6] px-5 text-sm font-medium text-white transition-[background-color,border-color,color,transform] hover:bg-[#303CE0]"
        >
          ← Back to dashboard
        </Link>
      </div>
    </main>
  );
}
