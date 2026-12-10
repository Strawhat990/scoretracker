"use client";

import { CSSProperties, useEffect, useState } from "react";
import { clampInput, parseMarkDraft } from "@/lib/grading";
import { validateMarkString } from "@/lib/uiValidation";

interface MarkInputProps {
  value: number | null | undefined;
  max: number;
  step?: number;
  onChange: (value: number | null) => void;
  className?: string;
  style?: CSSProperties;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}

/**
 * Decimal-safe mark input that preserves in-progress typing (".5", "12."),
 * validates on blur, supports ArrowUp/Down stepping, and displays an
 * accessible clamping badge when exceeding max.
 */
export default function MarkInput({
  value,
  max,
  step = 0.5,
  onChange,
  className = "glass-input",
  style,
  placeholder = "—",
  disabled = false,
  ariaLabel,
}: MarkInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState("");
  const [clampedHigh, setClampedHigh] = useState(false);
  const [blurError, setBlurError] = useState<string | null>(null);

  useEffect(() => {
    if (disabled && focused) {
      setFocused(false);
      setClampedHigh(false);
      setBlurError(null);
    }
  }, [disabled, focused]);

  const externalDisplay = value != null ? String(value) : "";
  const displayValue = focused ? draft : externalDisplay;

  return (
    <div className="relative">
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={Boolean(blurError)}
        className={`${className}${blurError ? " glass-input--error" : ""}`}
        style={style}
        placeholder={placeholder}
        value={displayValue}
        onFocus={(e) => {
          setFocused(true);
          setDraft(externalDisplay);
          setClampedHigh(false);
          setBlurError(null);
          e.currentTarget.select();
        }}
        onChange={(e) => {
          const parsed = parseMarkDraft(e.target.value, max);
          if (!parsed.accept) return;
          setDraft(parsed.display);
          setClampedHigh(parsed.clampedHigh);
          setBlurError(null);
          onChange(parsed.numeric);
        }}
        onBlur={() => {
          setFocused(false);
          const err = validateMarkString(draft, max);
          setClampedHigh(false);
          const normalized = clampInput(draft, max);
          if (normalized !== (value ?? null)) {
            onChange(normalized);
          }
          setBlurError(err);
          if (err) {
            setTimeout(() => setBlurError(null), 2400);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const base =
              draft && draft !== "."
                ? clampInput(draft, max) ?? 0
                : value ?? 0;
            const delta = e.key === "ArrowUp" ? step : -step;
            const next = Math.max(0, Math.min(Number((base + delta).toFixed(2)), max));
            setDraft(String(next));
            setClampedHigh(false);
            setBlurError(null);
            onChange(next);
          } else if (e.key === "Enter") {
            e.currentTarget.blur();
          }
        }}
      />
      {clampedHigh && focused && (
        <span
          role="status"
          className="pointer-events-none absolute -top-6 right-0 z-20 rounded border border-amber-400/40 bg-[#1a1625]/95 px-2 py-0 font-mono text-xs leading-4 font-semibold text-amber-200 shadow-md"
        >
          Max {max}
        </span>
      )}
      {blurError && (
        <p
          role="alert"
          className="mt-1 flex items-center gap-1 font-mono text-xs leading-4 text-rose-300"
        >
          <svg className="h-3 w-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
          <span>{blurError}</span>
        </p>
      )}
    </div>
  );
}
