"use client";

import { useEffect, useState } from "react";

export interface UndoToastProps {
  id: number;
  label: string;
  detail: string;
  onUndo: () => void;
  onDismiss: () => void;
}

/**
 * 5-second non-blocking toast positioned cleanly above BottomPillNav.
 * Countdown bar uses GPU scaleX and pauses on hover/focus.
 */
export default function UndoToast({
  id,
  label,
  detail,
  onUndo,
  onDismiss,
}: UndoToastProps) {
  const [paused, setPaused] = useState(false);

  // Sync timer with pause-on-hover/focus via animationend on the countdown bar
  useEffect(() => {
    setPaused(false);
  }, [id]);

  // Fallback dismiss in case reduced-motion skips animation or animationend doesn't fire
  useEffect(() => {
    if (paused) return;
    const t = window.setTimeout(onDismiss, 5200);
    return () => window.clearTimeout(t);
  }, [id, paused, onDismiss]);

  return (
    <div
      key={id}
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="undo-toast glass-panel fixed bottom-[calc(max(0.85rem,env(safe-area-inset-bottom))+64px)] left-1/2 z-50 w-[calc(100%-1.5rem)] max-w-[420px] overflow-hidden rounded-2xl border border-white/[0.12] px-3.5 py-2.5 shadow-[0_18px_44px_rgba(0,0,0,0.58)]"
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className="h-2 w-2 shrink-0 rounded-full bg-[#9B6BFF]"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[11px] font-semibold text-white/95">
            {label}
          </p>
          <p className="truncate font-mono text-[10px] text-white/55">
            {detail}
          </p>
        </div>
        <button
          type="button"
          onClick={onUndo}
          className="btn-press inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-[#3B48F6]/55 bg-[#3B48F6]/25 px-2.5 font-mono text-[11px] font-semibold text-white transition-colors hover:bg-[#3B48F6]/45 sm:h-7"
        >
          Undo
        </button>
        <button
          type="button"
          aria-label="Dismiss undo notice"
          onClick={onDismiss}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white/45 transition-colors hover:bg-white/10 hover:text-white"
        >
          <svg
            aria-hidden="true"
            className="h-3.5 w-3.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div
        aria-hidden="true"
        className="undo-toast-bar absolute bottom-0 left-0 h-[2px] w-full bg-[#9B6BFF]"
        style={{ animationPlayState: paused ? "paused" : "running" }}
        onAnimationEnd={onDismiss}
      />
    </div>
  );
}
