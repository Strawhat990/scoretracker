"use client";

import { CSSProperties, useEffect, useState } from "react";
import { clampInput, parseMarkDraft } from "@/lib/grading";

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
 * blocks accidental wheel scroll changes, supports ArrowUp/Down stepping,
 * and shows a brief "Max X" hint when clamped.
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

  useEffect(() => {
    if (disabled && focused) {
      setFocused(false);
      setClampedHigh(false);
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
        className={className}
        style={style}
        placeholder={placeholder}
        value={displayValue}
        onFocus={(e) => {
          setFocused(true);
          setDraft(externalDisplay);
          setClampedHigh(false);
          e.currentTarget.select();
        }}
        onChange={(e) => {
          const parsed = parseMarkDraft(e.target.value, max);
          if (!parsed.accept) return;
          setDraft(parsed.display);
          setClampedHigh(parsed.clampedHigh);
          if (parsed.numeric !== (value ?? null)) {
            onChange(parsed.numeric);
          }
        }}
        onBlur={() => {
          setFocused(false);
          setClampedHigh(false);
          const normalized = clampInput(draft, max);
          if (normalized !== (value ?? null)) {
            onChange(normalized);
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
            if (next !== (value ?? null)) {
              onChange(next);
            }
          } else if (e.key === "Enter") {
            e.currentTarget.blur();
          }
        }}
      />
      {clampedHigh && focused && (
        <span
          role="status"
          className="pointer-events-none absolute -top-5 right-0 rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-200 backdrop-blur-sm"
        >
          Max {max}
        </span>
      )}
    </div>
  );
}
