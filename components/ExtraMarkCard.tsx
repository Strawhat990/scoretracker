"use client";

import { CSSProperties, memo } from "react";
import MarkInput from "./MarkInput";

interface ExtraMarkCardProps {
  extraKey?: string;
  label: string;
  shortLabel: string;
  maxMarks: number;
  value: number | null;
  accent: string;
  glow: string;
  onChange: (value: number | null, extraKey?: string) => void;
}

function ExtraMarkCard({
  extraKey,
  label,
  shortLabel,
  maxMarks,
  value,
  accent,
  glow,
  onChange,
}: ExtraMarkCardProps) {
  const pct = value != null ? (value / maxMarks) * 100 : 0;
  const cardStyle = { "--accent": accent, "--glow": glow } as CSSProperties;

  return (
    <div className="glass-card rounded-card" style={cardStyle}>
      <div className="flex w-full items-center gap-4 p-4 sm:p-6">
        {/* Mini percentage circle */}
        <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
          <svg className="h-12 w-12 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2.5" />
            <circle
              cx="18" cy="18" r="15" fill="none"
              stroke={accent} strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={`${(pct / 100) * 94.25} 94.25`}
              style={{ filter: `drop-shadow(0 0 4px ${glow})`, transition: "stroke-dasharray 0.4s ease" }}
            />
          </svg>
          <span className="absolute font-mono text-xs leading-4 font-bold text-white tabular-nums">
            {value != null ? Math.round(pct) : "—"}
          </span>
        </div>

        {/* Label */}
        <div className="min-w-0 flex-1">
          <span className="font-mono text-xs leading-4 font-semibold tracking-[0.05em]" style={{ color: accent }}>
            {shortLabel}
          </span>
          <h3
            title={label}
            className="mt-1 line-clamp-2 font-sans text-xl leading-7 font-bold text-white sm:truncate"
          >
            {label}
          </h3>
        </div>

        {/* Input */}
        <div className="flex shrink-0 items-center gap-2">
          <MarkInput
            ariaLabel={label}
            className="glass-input w-20 text-center"
            style={cardStyle}
            value={value}
            max={maxMarks}
            step={0.5}
            onChange={(val) => onChange(val, extraKey)}
          />
          <span className="font-mono text-sm leading-5 font-medium text-white/70 tabular-nums">/{maxMarks}</span>
        </div>
      </div>
    </div>
  );
}

export default memo(ExtraMarkCard);
