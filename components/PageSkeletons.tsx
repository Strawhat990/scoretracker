import { Subject } from "@/types";

function SegmentSkeleton({
  slots = 2,
  widthClass = "w-56",
}: {
  slots?: number;
  widthClass?: string;
}) {
  return (
    <div
      className={`inline-flex h-[42px] items-center gap-1 rounded-full border border-white/10 bg-[#27272a]/85 p-1 ${widthClass}`}
    >
      <div className="skeleton h-[34px] flex-1 rounded-full" />
      {Array.from({ length: Math.max(1, slots - 1) }).map((_, i) => (
        <div key={i} className="h-[34px] flex-1 rounded-full bg-white/[0.04]" />
      ))}
    </div>
  );
}

export function DashboardSkeleton({
  initialSubjects = [],
}: {
  initialSubjects?: Subject[];
}) {
  const ssrPreviewSubjects = initialSubjects.filter((s) => s.trimester === 1);

  return (
    <main
      aria-busy="true"
      aria-label="Loading dashboard"
      className="mx-auto min-h-screen max-w-2xl px-4 pb-28 pt-6 sm:px-6 lg:max-w-6xl lg:px-8"
    >
      {/* Top Author Badge */}
      <div className="mb-6 flex justify-center lg:justify-start">
        <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-2xl border border-white/15 bg-white/[0.05] px-3.5 py-1.5 shadow-lg backdrop-blur-md sm:rounded-full sm:px-4">
          <span className="inline-flex items-center gap-2">
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
            </span>
            <span className="text-[11px] font-medium uppercase tracking-wider text-white/50">
              Developed by
            </span>
            <span className="font-mono text-xs font-bold tracking-tight text-white">
              Philip Samuel Rajan A Y
            </span>
          </span>
          <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
            1MBA J
          </span>
        </div>
      </div>

      <div className="lg:grid lg:grid-cols-[1fr_300px] lg:gap-8 xl:grid-cols-[1fr_320px]">
        <div className="min-w-0">
          <header className="mb-6">
            <p className="mb-1.5 font-mono text-xs uppercase tracking-widest text-white/40">
              MBA · Trimester 1
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1
                className="whitespace-nowrap font-serif text-[26px] font-bold leading-none text-white sm:text-3xl"
                style={{ textShadow: "0 0 30px rgba(147,197,253,0.25)" }}
              >
                Grade Tracker
              </h1>
              <div className="skeleton h-7 w-28 rounded-full" />
            </div>
            <p className="mt-2.5 text-sm text-white/50">
              Track CIA, class participation, and end semester marks with live grade analytics.
            </p>

            {/* Toolbar matching RubberSegment (full-pill md) + Analytics / Sync / Edit / Sound */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3.5">
              <SegmentSkeleton slots={2} widthClass="w-60" />
              <div className="flex flex-wrap items-center gap-2">
                <div className="skeleton h-9 w-24 rounded-[10px]" />
                <div className="skeleton h-9 w-28 rounded-[10px]" />
                <div className="skeleton h-9 w-24 rounded-[10px]" />
                <div className="skeleton h-9 w-20 rounded-full" />
              </div>
            </div>
          </header>

          <div className="ledger-rule mb-6" />

          {/* Subject Card Skeletons */}
          <div className="space-y-3">
            {ssrPreviewSubjects.length > 0
              ? ssrPreviewSubjects.map((s) => (
                  <div
                    key={s.code}
                    className="glass-card--static flex items-center gap-3.5 px-4 py-4 sm:px-5"
                  >
                    <div className="skeleton h-[52px] w-[52px] shrink-0 rounded-full" />
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-[11px] font-semibold uppercase tracking-widest text-white/45">
                        {s.code} · {s.short_name}
                      </p>
                      <p className="mt-1 truncate font-serif text-[15px] font-semibold text-white/85">
                        {s.full_name}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <div className="skeleton h-6 w-14 rounded-lg" />
                      <div className="skeleton h-4 w-4 rounded" />
                    </div>
                  </div>
                ))
              : [1, 2, 3, 4, 5].map((i) => (
                  <div
                    key={i}
                    className="glass-card--static flex items-center gap-3.5 px-4 py-4 sm:px-5"
                  >
                    <div className="skeleton h-[52px] w-[52px] shrink-0 rounded-full" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="skeleton h-3 w-28 rounded" />
                      <div className="skeleton h-5 w-3/4 rounded-md" />
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <div className="skeleton h-6 w-14 rounded-lg" />
                      <div className="skeleton h-4 w-4 rounded" />
                    </div>
                  </div>
                ))}
          </div>
        </div>

        {/* Right Sidebar Skeleton */}
        <aside className="hidden lg:block">
          <div className="space-y-4">
            {/* BorderGlow Overall Card */}
            <div className="glass-card--static rounded-[20px] border-sky-400/20 p-5">
              <div className="skeleton mb-2 h-2.5 w-28 rounded" />
              <div className="skeleton mb-3 h-4 w-32 rounded" />
              <div className="mb-3 flex items-end gap-2">
                <div className="skeleton h-10 w-24 rounded-xl" />
                <div className="skeleton mb-1 h-5 w-10 rounded" />
              </div>
              <div className="skeleton mb-2.5 h-1.5 w-full rounded-full" />
              <div className="skeleton h-2.5 w-28 rounded" />
            </div>

            {/* Subject Scores Card */}
            <div className="glass-card--static rounded-2xl p-4">
              <div className="skeleton mb-3.5 h-2.5 w-24 rounded" />
              <div className="space-y-3">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="skeleton h-3 w-36 rounded" />
                      <div className="skeleton h-3.5 w-9 rounded" />
                    </div>
                    <div className="skeleton h-1 w-full rounded-full" />
                  </div>
                ))}
              </div>
            </div>

            {/* Quick Actions Card */}
            <div className="glass-card--static rounded-2xl p-4">
              <div className="skeleton mb-3 h-2.5 w-24 rounded" />
              <div className="space-y-2">
                <div className="skeleton h-10 w-full rounded-xl" />
                <div className="skeleton h-10 w-full rounded-xl" />
                <div className="skeleton h-10 w-full rounded-xl" />
              </div>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}

export function SubjectCardListSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading subjects">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="glass-card--static p-4 sm:p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1 space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="skeleton h-2.5 w-2.5 rounded-full" />
                <div className="skeleton h-3.5 w-16 rounded" />
                <div className="skeleton h-3.5 w-12 rounded" />
              </div>
              <div className="skeleton h-5 w-2/3 rounded-md" />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {[1, 2, 3, 4].map((chip) => (
                  <div key={chip} className="skeleton h-6 w-20 rounded-lg" />
                ))}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <div className="skeleton h-8 w-16 rounded-xl" />
              <div className="skeleton h-8 w-20 rounded-xl" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function SubjectsSkeleton() {
  return (
    <main
      aria-busy="true"
      aria-label="Loading subjects editor"
      className="mx-auto min-h-screen max-w-4xl px-4 pb-28 pt-6 sm:px-6"
    >
      <header className="mb-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="skeleton h-8 w-32 rounded-full" />
          <div className="flex items-center gap-2">
            <div className="skeleton h-8 w-24 rounded-full" />
            <div className="skeleton h-8 w-44 rounded-full" />
          </div>
        </div>
        <p className="mb-1.5 font-mono text-xs uppercase tracking-widest text-white/40">
          MBA · Curriculum &amp; Split-up Editor
        </p>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1
              className="font-serif text-[26px] font-bold leading-none text-white sm:text-3xl"
              style={{ textShadow: "0 0 30px rgba(147,197,253,0.25)" }}
            >
              Subjects &amp; Split-ups
            </h1>
            <div className="skeleton mt-2.5 h-4 w-72 max-w-full rounded" />
          </div>
          <div className="skeleton h-10 w-32 rounded-xl" />
        </div>
      </header>

      <div className="ledger-rule mb-5" />

      <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <SegmentSkeleton slots={2} widthClass="w-64" />
        <div className="skeleton h-9 w-36 rounded-xl" />
      </div>

      <div className="mb-3 flex items-center justify-between">
        <div className="skeleton h-3.5 w-36 rounded" />
        <div className="skeleton h-3.5 w-24 rounded" />
      </div>

      <SubjectCardListSkeleton count={4} />
    </main>
  );
}

export function SupportSkeleton() {
  return (
    <main
      aria-busy="true"
      aria-label="Loading support page"
      className="mx-auto min-h-screen max-w-3xl px-4 pb-28 pt-6 sm:px-6"
    >
      <header className="mb-6">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="skeleton h-8 w-32 rounded-full" />
          <div className="skeleton h-8 w-24 rounded-full" />
        </div>
        <p className="mb-1.5 font-mono text-xs uppercase tracking-widest text-white/40">
          MBA · Help &amp; Queries
        </p>
        <h1
          className="font-serif text-[26px] font-bold leading-none text-white sm:text-3xl"
          style={{ textShadow: "0 0 30px rgba(147,197,253,0.25)" }}
        >
          Support
        </h1>
        <div className="skeleton mt-2.5 h-4 w-80 max-w-full rounded" />
      </header>

      <div className="ledger-rule mb-6" />

      <div className="glass-card--static mb-6 rounded-[22px] p-5 sm:p-7">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1.5">
            <div className="skeleton h-5 w-44 rounded" />
            <div className="skeleton h-3 w-56 rounded" />
          </div>
          <div className="skeleton h-8 w-32 rounded-full" />
        </div>

        <div className="mb-6 space-y-3">
          <div className="skeleton h-3 w-20 rounded" />
          <SegmentSkeleton slots={5} widthClass="w-full max-w-[460px]" />
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="skeleton h-11 w-full rounded-[10px]" />
          <div className="skeleton h-11 w-full rounded-[10px]" />
        </div>
        <div className="skeleton mt-5 h-11 w-full rounded-[10px]" />
        <div className="skeleton mt-5 h-11 w-full rounded-[10px]" />
        <div className="skeleton mt-5 h-32 w-full rounded-[10px]" />
        <div className="skeleton mt-6 h-11 w-44 rounded-xl" />
      </div>

      <div className="glass-card--static flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
        <div className="space-y-2">
          <div className="skeleton h-4 w-36 rounded" />
          <div className="skeleton h-3.5 w-52 rounded" />
        </div>
        <div className="skeleton h-9 w-28 rounded-xl" />
      </div>
    </main>
  );
}

export function RecoverCardSkeleton() {
  return (
    <div className="w-full rounded-2xl border border-white/10 bg-white/[0.04] p-5 shadow-2xl backdrop-blur-xl sm:p-6">
      <div className="mb-5 flex gap-1 rounded-[10px] bg-white/5 p-1">
        <div className="skeleton h-9 flex-1 rounded-lg" />
        <div className="h-9 flex-1 rounded-lg bg-white/[0.03]" />
      </div>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className="skeleton h-3 w-28 rounded" />
          <div className="skeleton h-11 w-full rounded-[10px]" />
        </div>
        <div className="space-y-1.5">
          <div className="skeleton h-3 w-24 rounded" />
          <div className="skeleton h-11 w-full rounded-[10px]" />
        </div>
        <div className="skeleton h-11 w-full rounded-xl" />
      </div>
    </div>
  );
}

export function RecoverSkeleton() {
  return (
    <main
      aria-busy="true"
      aria-label="Loading account recovery"
      className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4 pb-28"
    >
      <div className="mb-8 text-center">
        <p className="mb-2 font-mono text-xs uppercase tracking-widest text-white/40">
          MBA · Grade Tracker
        </p>
        <h1 className="font-serif text-2xl font-bold text-white">Recover Your Data</h1>
        <p className="mx-auto mt-2 max-w-sm text-sm text-white/50">
          Verify ownership with your Registration No. + Recovery PIN or your Backup Recovery Key.
        </p>
      </div>
      <RecoverCardSkeleton />
    </main>
  );
}

export function AdminSkeleton() {
  return (
    <main
      aria-busy="true"
      aria-label="Loading admin console"
      className="mx-auto min-h-screen max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8"
    >
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="skeleton h-3 w-48 rounded" />
          <div className="skeleton h-8 w-72 max-w-full rounded-lg" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="skeleton h-8 w-20 rounded-xl" />
          <div className="skeleton h-8 w-24 rounded-xl" />
          <div className="skeleton h-8 w-28 rounded-xl" />
          <div className="skeleton h-8 w-20 rounded-xl" />
        </div>
      </header>

      <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[1, 2, 3, 4, 5].map((i) => (
          <div
            key={i}
            className={`glass-card--static rounded-2xl p-4 ${i === 5 ? "col-span-2 sm:col-span-1" : ""}`}
          >
            <div className="skeleton h-2.5 w-20 rounded" />
            <div className="skeleton mt-2.5 h-7 w-14 rounded-md" />
            <div className="skeleton mt-2 h-2.5 w-24 rounded" />
          </div>
        ))}
      </section>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-xl border border-white/10 bg-white/[0.04] p-1">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton h-8 w-24 rounded-lg" />
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="skeleton h-8 w-24 rounded-full" />
          <div className="skeleton h-8 w-24 rounded-full" />
        </div>
      </div>

      <div className="glass-card--static space-y-3 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap gap-3">
          <div className="skeleton h-10 flex-1 min-w-[220px] rounded-xl" />
          <div className="skeleton h-10 w-36 rounded-xl" />
        </div>
        <div className="space-y-2.5 pt-2">
          {[1, 2, 3, 4, 5].map((row) => (
            <div
              key={row}
              className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3.5"
            >
              <div className="space-y-1.5">
                <div className="skeleton h-4 w-40 rounded" />
                <div className="skeleton h-3 w-28 rounded" />
              </div>
              <div className="flex items-center gap-3">
                <div className="skeleton h-6 w-16 rounded-full" />
                <div className="skeleton h-8 w-20 rounded-lg" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

export function AnalyticsModalSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading analytics"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-md sm:p-6"
    >
      <div className="glass-panel w-full max-w-5xl rounded-3xl p-5 shadow-2xl sm:p-6">
        <div className="mb-5 flex items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="skeleton h-3 w-28 rounded" />
            <div className="skeleton h-6 w-48 rounded-md" />
          </div>
          <div className="skeleton h-9 w-9 rounded-full" />
        </div>

        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="skeleton h-8 w-16 rounded-full" />
            ))}
          </div>
          <SegmentSkeleton slots={3} widthClass="w-64" />
        </div>

        <div className="mb-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className={`glass-card--static rounded-xl p-3.5 ${i === 3 ? "col-span-2 sm:col-span-1" : ""}`}
            >
              <div className="skeleton h-3 w-20 rounded" />
              <div className="skeleton mt-2 h-7 w-16 rounded" />
              <div className="skeleton mt-1.5 h-3 w-28 rounded" />
            </div>
          ))}
        </div>

        <div className="skeleton h-64 w-full rounded-2xl" />
      </div>
    </div>
  );
}
