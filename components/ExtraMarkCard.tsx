"use client";

import { CSSProperties, memo } from "react";
import SpotlightCard from "@/components/reactbits/SpotlightCard";
import MarkInput from "./MarkInput";

const CARD_STYLE = { "--accent": "#C81E32", "--glow": "rgba(200,30,50,0.38)" } as CSSProperties;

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

  return (
    <SpotlightCard
      className="glass-card rounded-card p-0"
      style={CARD_STYLE}
      spotlightColor="#C81E32"
      intensity={0.25}
      spotlightSize={240}
      borderGlow={0.5}
      theme="dark"
    >
      <div className="flex w-full items-center gap-2.5 px-3.5 py-3.5 sm:gap-4 sm:px-5 sm:py-4">
        {/* Mini percentage circle */}
        <div className="relative flex h-10 w-10 shrink-0 items-center justify-center">
          <svg className="h-10 w-10 -rotate-90" viewBox="0 0 36 36">
            <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="2.5" />
            <circle
              cx="18" cy="18" r="15" fill="none"
              stroke={accent} strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={`${(pct / 100) * 94.25} 94.25`}
              style={{ filter: `drop-shadow(0 0 4px ${glow})`, transition: "stroke-dasharray 0.4s ease" }}
            />
          </svg>
          <span className="absolute text-[10px] font-mono font-bold text-white/90">
            {value != null ? Math.round(pct) : "—"}
          </span>
        </div>

        {/* Label */}
        <div className="min-w-0 flex-1">
          <span className="font-mono text-xs text-white/70">{shortLabel}</span>
          <h3
            title={label}
            className="line-clamp-2 font-serif text-[15px] font-semibold leading-tight text-white sm:truncate sm:text-[17px]"
          >
            {label}
          </h3>
        </div>

        {/* Input */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <MarkInput
            ariaLabel={label}
            className="glass-input w-16 text-center sm:w-20"
            value={value}
            max={maxMarks}
            step={0.5}
            onChange={(val) => onChange(val, extraKey)}
          />
          <span className="font-mono text-xs text-white/45 sm:text-sm">/{maxMarks}</span>
        </div>
      </div>
    </SpotlightCard>
  );
}

export default memo(ExtraMarkCard);
