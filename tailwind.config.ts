import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        base: "#232227",
        charcoal: "#232227",
        panel: "#2C2B30",
        surface: "#36353B",
        elevated: "#3F3E45",
        input: "#26252B",
        brand: {
          DEFAULT: "#9B6BFF",
          solid: "#7C4DFF",
          soft: "#B794FF",
        },
        cobalt: {
          DEFAULT: "#3B48F6",
          hover: "#303CE0",
          soft: "#6470FF",
        },
        cyan: {
          DEFAULT: "#00C8FF",
          soft: "#5CE1FF",
        },
        mint: "#2DD4A3",
        amber: "#FBBF24",
        slatebar: "#6E6E76",
      },
      fontFamily: {
        display: ["var(--font-figtree)", "var(--font-inter)", "system-ui", "sans-serif"],
        serif: ["var(--font-serif)", "Georgia", "serif"],
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      borderRadius: {
        card: "20px",
      },
    },
  },
  plugins: [],
};

export default config;
