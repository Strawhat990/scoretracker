export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[100dvh] max-w-2xl flex-col items-center justify-center px-4 py-8 text-center sm:px-6">
      <p className="font-mono text-7xl leading-[80px] font-bold text-white/25 tabular-nums">404</p>
      <h1 className="mt-4 font-sans text-2xl leading-8 font-bold tracking-[-0.02em] text-white">
        Page not found
      </h1>
      <p className="mt-2 max-w-[65ch] text-base leading-6 text-white/75">
        The page you&apos;re looking for doesn&apos;t exist.
      </p>
      <a
        href="/"
        className="btn-press mt-6 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#93C5FD] px-6 py-2 text-sm leading-5 font-bold text-[#0A0E1A] transition-opacity hover:opacity-90"
      >
        ← Back to dashboard
      </a>
    </main>
  );
}
