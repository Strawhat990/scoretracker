"use client";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-[100dvh] max-w-2xl flex-col items-center justify-center px-4 py-8 text-center sm:px-6">
      <p className="font-mono text-5xl leading-[56px] font-bold text-rose-400/70">!</p>
      <h1 className="mt-4 font-sans text-2xl leading-8 font-bold tracking-[-0.02em] text-white">
        Something went wrong
      </h1>
      <p className="mt-2 max-w-[65ch] text-base leading-6 text-white/75">
        {process.env.NODE_ENV === "production"
          ? "An unexpected error occurred. Please try again."
          : error.message}
      </p>
      <button
        type="button"
        onClick={reset}
        className="btn-press mt-6 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] transition-opacity hover:opacity-90"
      >
        Try again
      </button>
    </main>
  );
}
