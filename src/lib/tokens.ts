/**
 * "Ledger & Timetable" design tokens. Mirrors the CSS custom properties in
 * src/app/globals.css; use these only where a value must live in JS (SVG fills,
 * computed inline styles). Everything else should use the CSS variables.
 */
export const color = {
  paper: "#F4EFE6",
  paper2: "#EBE4D6",
  paper3: "#FAF7F1",
  ink: "#1A1916",
  ink2: "#4A463F",
  ink3: "#6B655A",
  rule: "#CFC6B4",
  ruleStrong: "#8A8170",
  red: "#C41230",
  redDeep: "#8E0E24",
  mini1: "#1F5F5B",
  mini1Tint: "#D8E4DF",
  mini2: "#B7791F",
  mini2Ink: "#7D5110",
  mini2Tint: "#F0E1C4",
  full: "#5B3A6B",
  fullTint: "#E5DAE5",
  success: "#3F6B3A",
  warning: "#A86A12",
  warningInk: "#7F4F0A",
  danger: "#C41230",
  dangerTint: "#F6E1DD",
  info: "#2E4A6B",
  infoTint: "#DFE4EA",
  ruleSoft: "#E2DACB",
} as const;

export const font = {
  display: "var(--font-display)",
  sans: "var(--font-sans)",
  mono: "var(--font-mono)",
} as const;

export const radius = { max: 2, table: 0 } as const;

export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32, 10: 40 } as const;

/** Pixels per 15-minute slot in timetable textures and grids. */
export const timetable = { slotPx: 12, hourPx: 48, dayStart: 8, dayEnd: 21 } as const;

export type MiniKind = "full" | "mini1" | "mini2";

export const miniStyle: Record<MiniKind, { label: string; short: string; color: string; tint: string; text: string; pattern: string }> = {
  full: { label: "Full semester", short: "Full", color: color.full, tint: color.fullTint, text: color.full, pattern: "dotted" },
  mini1: { label: "Mini 1", short: "M1", color: color.mini1, tint: color.mini1Tint, text: color.mini1, pattern: "solid" },
  mini2: { label: "Mini 2", short: "M2", color: color.mini2, tint: color.mini2Tint, text: color.mini2Ink, pattern: "hatch" },
};
