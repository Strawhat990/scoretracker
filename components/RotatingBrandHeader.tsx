"use client";

import dynamic from "next/dynamic";
import type { CSSProperties, ComponentType } from "react";

export const BRAND_ROTATING_TEXTS = ["Grades", "CIAs", "End Sems", "Progress"];

interface RotatingTextProps {
  texts: string[];
  effect?: "slide" | "flip" | "blur" | "scale" | "drop";
  direction?: "up" | "down";
  highlight?: boolean;
  highlightColor?: string;
  rotationInterval?: number;
  staggerDuration?: number;
  staggerFrom?: "first" | "last" | "center" | "random" | number;
  pauseOnHover?: boolean;
  mainClassName?: string;
  style?: CSSProperties;
}

const RotatingText = dynamic<RotatingTextProps>(
  () =>
    import("@/components/reactbits/RotatingText").then(
      (mod) => mod.default as unknown as ComponentType<RotatingTextProps>
    ),
  {
    ssr: false,
    loading: () => (
      <span className="inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-[0.3em] bg-[#9B6BFF] px-[0.34em] py-[0.1em] font-display font-extrabold leading-none tracking-[-0.02em] text-white">
        {BRAND_ROTATING_TEXTS[0]}
      </span>
    ),
  }
);

interface RotatingBrandHeaderProps {
  as?: "h1" | "div";
  size?: "md" | "sm";
  showSubtitle?: boolean;
  centered?: boolean;
  className?: string;
}

export default function RotatingBrandHeader({
  as = "h1",
  size = "md",
  showSubtitle = true,
  centered = false,
  className = "",
}: RotatingBrandHeaderProps) {
  const HeadingTag = as;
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
        <HeadingTag
          className={`flex flex-nowrap items-center font-display font-extrabold leading-none tracking-[-0.025em] text-white ${
            isSm
              ? "gap-1.5 text-[16px] sm:text-[18px]"
              : "gap-1.5 text-[19px] sm:gap-2 sm:text-[23px]"
          }`}
        >
          <span className="shrink-0">Track</span>
          <RotatingText
            texts={BRAND_ROTATING_TEXTS}
            effect="slide"
            direction="up"
            highlight
            highlightColor="#9B6BFF"
            rotationInterval={2600}
            staggerDuration={0.025}
            staggerFrom="last"
            pauseOnHover
            mainClassName="font-display font-extrabold leading-none tracking-[-0.02em] shrink-0"
            style={{ borderRadius: "0.3em", padding: "0.1em 0.34em" }}
          />
        </HeadingTag>

        {showSubtitle && (
          <p className="truncate font-mono text-[10px] leading-none tracking-wide text-white/45">
            by <span className="text-white/75">Philip Samuel Rajan A Y</span> · MBAJ · MBAL4
          </p>
        )}
      </div>
    </div>
  );
}
