export interface SubjectColor {
  accent: string; // solid hex, used for text/ring/border
  glow: string; // rgba, used for box-shadow / drop-shadow blur
  soft: string; // rgba, low-opacity tint for backgrounds
}

export interface SubjectColorPreset {
  name: string;
  hex: string;
}

// One distinct colour per subject aligned to the matte graphite + violet/cobalt/cyan palette.
export const SUBJECT_COLORS: Record<string, SubjectColor> = {
  // Trimester 1
  MBA131: { accent: "#9B6BFF", glow: "rgba(155,107,255,0.42)", soft: "rgba(155,107,255,0.14)" }, // violet
  MBA132: { accent: "#3B48F6", glow: "rgba(59,72,246,0.42)",   soft: "rgba(59,72,246,0.14)"   }, // electric cobalt
  MBA133: { accent: "#00C8FF", glow: "rgba(0,200,255,0.40)",   soft: "rgba(0,200,255,0.14)"   }, // cyan
  MBA134: { accent: "#2DD4A3", glow: "rgba(45,212,163,0.40)",  soft: "rgba(45,212,163,0.14)"  }, // mint emerald
  MBA135: { accent: "#FBBF24", glow: "rgba(251,191,36,0.38)",  soft: "rgba(251,191,36,0.14)"  }, // warm amber
  MBA136: { accent: "#8E8E99", glow: "rgba(142,142,153,0.36)", soft: "rgba(142,142,153,0.14)" }, // cool slate
  // Trimester 2
  MBA231: { accent: "#6366F1", glow: "rgba(99,102,241,0.42)",  soft: "rgba(99,102,241,0.14)"  }, // indigo
  MBA232: { accent: "#C084FC", glow: "rgba(192,132,252,0.42)", soft: "rgba(192,132,252,0.14)" }, // lavender
  MBA234: { accent: "#38BDF8", glow: "rgba(56,189,248,0.40)",  soft: "rgba(56,189,248,0.14)"  }, // sky
  MBA235: { accent: "#14B8A6", glow: "rgba(20,184,166,0.40)",  soft: "rgba(20,184,166,0.14)"  }, // teal
  MBA236: { accent: "#818CF8", glow: "rgba(129,140,248,0.40)", soft: "rgba(129,140,248,0.14)" }, // periwinkle
  MBA238: { accent: "#E879F9", glow: "rgba(232,121,249,0.40)", soft: "rgba(232,121,249,0.14)" }, // orchid
};

export const SUBJECT_COLOR_PRESETS: readonly SubjectColorPreset[] = [
  { name: "Violet", hex: "#9B6BFF" },
  { name: "Cobalt", hex: "#3B48F6" },
  { name: "Indigo", hex: "#6366F1" },
  { name: "Periwinkle", hex: "#818CF8" },
  { name: "Lavender", hex: "#C084FC" },
  { name: "Orchid", hex: "#E879F9" },
  { name: "Cyan", hex: "#00C8FF" },
  { name: "Sky", hex: "#38BDF8" },
  { name: "Mint", hex: "#2DD4A3" },
  { name: "Teal", hex: "#14B8A6" },
  { name: "Amber", hex: "#FBBF24" },
  { name: "Slate", hex: "#8E8E99" },
] as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const FALLBACK: SubjectColor = {
  accent: "#9B6BFF",
  glow: "rgba(155,107,255,0.42)",
  soft: "rgba(155,107,255,0.14)",
};

export function isValidHexColor(hex: string | null | undefined): boolean {
  return typeof hex === "string" && HEX_COLOR_RE.test(hex.trim());
}

export function colorFromHex(hex: string): SubjectColor | null {
  const trimmed = hex.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return null;
  const r = parseInt(trimmed.slice(1, 3), 16);
  const g = parseInt(trimmed.slice(3, 5), 16);
  const b = parseInt(trimmed.slice(5, 7), 16);
  return {
    accent: trimmed.toUpperCase(),
    glow: `rgba(${r},${g},${b},0.55)`,
    soft: `rgba(${r},${g},${b},0.12)`,
  };
}

export function getSubjectColor(code: string, customHex?: string | null): SubjectColor {
  if (customHex) {
    const derived = colorFromHex(customHex);
    if (derived) return derived;
  }
  return Object.prototype.hasOwnProperty.call(SUBJECT_COLORS, code)
    ? SUBJECT_COLORS[code]
    : FALLBACK;
}
