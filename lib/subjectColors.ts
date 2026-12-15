export interface SubjectColor {
  accent: string; // solid hex, used for text/ring/border
  glow: string; // rgba, used for box-shadow / drop-shadow blur
  soft: string; // rgba, low-opacity tint for backgrounds
}

export interface SubjectColorPreset {
  name: string;
  hex: string;
}

// One distinct muted, non-neon colour per subject for ProgressSeal rings
// and analytics comparison, while all card boxes/glows stay unified in crimson.
export const SUBJECT_COLORS: Record<string, SubjectColor> = {
  // Trimester 1
  MBA131: { accent: "#C81E32", glow: "rgba(200,30,50,0.45)",   soft: "rgba(200,30,50,0.12)"   }, // crimson
  MBA132: { accent: "#D4A373", glow: "rgba(212,163,115,0.45)", soft: "rgba(212,163,115,0.12)" }, // sandstone
  MBA133: { accent: "#E05A6D", glow: "rgba(224,90,109,0.45)",  soft: "rgba(224,90,109,0.12)"  }, // dusty rose
  MBA134: { accent: "#6B9E8A", glow: "rgba(107,158,138,0.45)", soft: "rgba(107,158,138,0.12)" }, // muted sage
  MBA135: { accent: "#D49A3A", glow: "rgba(212,154,58,0.45)",  soft: "rgba(212,154,58,0.12)"  }, // antique gold
  MBA136: { accent: "#94A3B8", glow: "rgba(148,163,184,0.45)", soft: "rgba(148,163,184,0.12)" }, // pewter slate
  // Trimester 2
  MBA231: { accent: "#C96A4B", glow: "rgba(201,106,75,0.45)",  soft: "rgba(201,106,75,0.12)"  }, // terracotta
  MBA232: { accent: "#B8869B", glow: "rgba(184,134,155,0.45)", soft: "rgba(184,134,155,0.12)" }, // mauve ash
  MBA234: { accent: "#E03E52", glow: "rgba(224,62,82,0.45)",   soft: "rgba(224,62,82,0.12)"   }, // ruby
  MBA235: { accent: "#88A37E", glow: "rgba(136,163,126,0.45)", soft: "rgba(136,163,126,0.12)" }, // olive moss
  MBA236: { accent: "#B0A695", glow: "rgba(176,166,149,0.45)", soft: "rgba(176,166,149,0.12)" }, // warm taupe
  MBA238: { accent: "#A84458", glow: "rgba(168,68,88,0.45)",   soft: "rgba(168,68,88,0.12)"   }, // burgundy
};

export const SUBJECT_COLOR_PRESETS: readonly SubjectColorPreset[] = [
  { name: "Crimson", hex: "#C81E32" },
  { name: "Ruby", hex: "#E03E52" },
  { name: "Burgundy", hex: "#A84458" },
  { name: "Dusty Rose", hex: "#E05A6D" },
  { name: "Terracotta", hex: "#C96A4B" },
  { name: "Sandstone", hex: "#D4A373" },
  { name: "Antique Gold", hex: "#D49A3A" },
  { name: "Warm Taupe", hex: "#B0A695" },
  { name: "Muted Sage", hex: "#6B9E8A" },
  { name: "Olive Moss", hex: "#88A37E" },
  { name: "Pewter", hex: "#94A3B8" },
  { name: "Mauve Ash", hex: "#B8869B" },
] as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const FALLBACK: SubjectColor = {
  accent: "#C81E32",
  glow: "rgba(200,30,50,0.45)",
  soft: "rgba(200,30,50,0.12)",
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
