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
      className={`inline-flex h-[42px] items-center gap-1 rounded-full border border-white/10 bg-[#2C2B30]/92 p-1 ${widthClass}`}
    >
      <div className="skeleton h-[34px] flex-1 rounded-full" />
      {Array.from({ length: Math.max(1, slots - 1) }).map((_, i) => (
        <div key={i} className="h-[34px] flex-1 rounded-full bg-white/[0.04]" />
      ))}
    </div>
  );
}

function StaticBrandMark({
  size = "md",
  showSubtitle = false,
  centered = false,
  className = "",
}: {
  size?: "md" | "sm";
  showSubtitle?: boolean;
  centered?: boolean;
  className?: string;
}) {
  const isSm = size === "sm";

  return (
    <div
      className={`flex min-w-0 items-center ${isSm ? "gap-2.5" : "gap-3"} ${
        centered ? "justify-center" : ""
      } ${className}`}
    >
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center border border-white/[0.1] bg-[#2C2B30] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${
          isSm ? "h-8 w-8 rounded-lg" : "h-10 w-10 rounded-xl"
        }`}
      >
        <svg
          viewBox="0 0 256 256"
          className={isSm ? "h-[18px] w-[18px]" : "h-[22px] w-[22px]"}
          fill="#9B6BFF"
          aria-hidden="true"
        >
          <path d="M128 24 A104 104 0 1 1 24 128 H58 A70 70 0 1 0 128 58 Z" />
          <path d="M30.27 92.43 A104 104 0 0 1 92.43 30.27 L100.64 52.82 A80 80 0 0 0 52.82 100.64 Z" />
          <path d="M80 152 L88 144 L112 168 L104 176 Z" />
          <path d="M98 134 L134 98 L166.78 89.22 L158 122 L122 158 Z" />
        </svg>
      </span>

      <div
        className={`flex min-w-0 flex-col justify-center ${
          showSubtitle ? "gap-1" : ""
        } ${centered ? "items-start" : ""}`}
      >
        <div
          className={`flex flex-nowrap items-center font-display font-extrabold leading-none tracking-[-0.025em] text-white ${
            isSm
              ? "gap-1.5 text-[16px] sm:text-[18px]"
              : "gap-1.5 text-[19px] sm:gap-2 sm:text-[23px]"
          }`}
        >
          <span className="shrink-0">Track</span>
          <span className="inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-[0.3em] bg-[#9B6BFF] px-[0.34em] py-[0.1em] font-display font-extrabold leading-none tracking-[-0.02em] text-white">
            Grades
          </span>
        </div>

        {showSubtitle && (
          <p className="truncate font-mono text-[10px] leading-none tracking-wide text-white/45">
            by <span className="text-white/75">Philip Samuel Rajan A Y</span> · MBAJ · MBAL4
          </p>
        )}
      </div>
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
      className="mx-auto min-h-screen max-w-2xl px-4 pb-36 pt-6 sm:px-6 lg:max-w-6xl lg:px-8"
    >
      <div className="lg:grid lg:grid-cols-[1fr_300px] lg:gap-8 xl:grid-cols-[1fr_320px]">
        <div className="min-w-0">
          <header className="relative z-30 mb-6">
            {/* Row 1: Brand header + profile chip */}
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
              <StaticBrandMark size="md" showSubtitle />
              <div className="skeleton h-9 w-[124px] shrink-0 rounded-full sm:w-[152px]" />
            </div>

            {/* Row 2: Calm summary + trimester dropdown */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 sm:items-end">
              <div className="min-w-0">
                <div className="skeleton h-7 w-20 rounded-md lg:hidden" />
                <div className="skeleton hidden h-3.5 w-24 rounded lg:block" />
              </div>
              <div className="skeleton h-9 w-[164px] shrink-0 rounded-[10px]" />
            </div>

            {/* Row 3: Uniform h-9 action row + Google sign-in slot (2x2 on mobile, flex row on sm+) */}
            <div className="mt-4 grid grid-cols-2 gap-2 border-b border-white/[0.06] pb-5 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
              <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2">
                <div className="skeleton h-9 w-full rounded-[10px] sm:w-[98px]" />
                <div className="skeleton h-9 w-full rounded-[10px] sm:w-[82px]" />
                <div className="skeleton h-9 w-full rounded-[10px] sm:w-[124px]" />
              </div>
              <div className="skeleton h-9 w-full shrink-0 rounded-[10px] sm:w-[164px]" />
            </div>
          </header>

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
            {/* Overall Card */}
            <div className="glass-card--static rounded-[20px] bg-[#2C2B30] p-5">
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

            {/* Quick Actions Card (5 actions matching DashboardClient) */}
            <div className="glass-card--static rounded-2xl p-4">
              <div className="skeleton mb-3 h-2.5 w-24 rounded" />
              <div className="space-y-2">
                <div className="skeleton h-10 w-full rounded-xl" />
                <div className="skeleton h-10 w-full rounded-xl" />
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
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <StaticBrandMark size="sm" />
            <span className="hidden h-4 w-px bg-white/10 sm:inline-block" aria-hidden="true" />
            <div className="skeleton h-8 w-20 shrink-0 rounded-full" />
          </div>
          <div className="flex items-center gap-2">
            <div className="skeleton h-8 w-44 rounded-full" />
          </div>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-[26px] font-extrabold leading-none tracking-[-0.025em] text-white sm:text-3xl">
              Subjects &amp; Split-ups
            </h1>
            <div className="skeleton mt-2.5 h-4 w-72 max-w-full rounded" />
          </div>
          <div className="skeleton h-10 w-32 rounded-xl" />
        </div>
      </header>

      <div className="ledger-rule mb-5" />

      <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <div className="skeleton h-9 w-[164px] rounded-[10px]" />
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
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <StaticBrandMark size="sm" />
            <span className="hidden h-4 w-px bg-white/10 sm:inline-block" aria-hidden="true" />
            <div className="skeleton h-8 w-20 shrink-0 rounded-full" />
          </div>
        </div>
        <h1 className="font-display text-[26px] font-extrabold leading-none tracking-[-0.025em] text-white sm:text-3xl">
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
        <StaticBrandMark size="sm" centered className="mb-3" />
        <h1 className="font-display text-2xl font-extrabold tracking-[-0.025em] text-white sm:text-[26px]">
          Recover Your Data
        </h1>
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
        <div className="space-y-1.5">
          <StaticBrandMark size="sm" />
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
          <div className="skeleton h-8 w-[122px] rounded-[10px]" />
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
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
    >
      <div className="absolute inset-0 bg-black/70" />
      <div className="glass-card--static relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#2C2B30]/98 shadow-2xl">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-3 sm:px-5">
          <div className="min-w-0 space-y-1">
            <h2 className="font-serif text-lg font-bold tracking-tight text-white">
              Performance Analytics
            </h2>
            <div className="skeleton h-3 w-52 max-w-full rounded" />
          </div>
          <div className="skeleton h-8 w-8 shrink-0 rounded-full" />
        </div>

        <div className="space-y-3.5 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="skeleton h-8 w-14 rounded-full" />
              ))}
            </div>
            <SegmentSkeleton slots={3} widthClass="w-56" />
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className={`glass-card--static rounded-xl p-3 ${i === 3 ? "col-span-2 sm:col-span-1" : ""}`}
              >
                <div className="skeleton h-3 w-20 rounded" />
                <div className="skeleton mt-2 h-6 w-14 rounded" />
                <div className="skeleton mt-1.5 h-2.5 w-24 rounded" />
              </div>
            ))}
          </div>

          <div className="skeleton h-56 w-full rounded-xl sm:h-60" />
        </div>
      </div>
    </div>
  );
}
