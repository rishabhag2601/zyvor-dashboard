// Dashboard colour themes the viewer picks from the sidebar swatches
// (2026-11-24). Each id has a matching html[data-theme-palette="..."] block in
// app/globals.css; "saffron" is the :root default and needs none. The choice
// is per browser, in the THEME_COOKIE cookie, read by app/layout.tsx so the
// page renders in the right colours with no flash.

export const THEME_COOKIE = "sm_theme";

export const THEMES = [
  { id: "saffron", name: "Saffron", swatch: "#e0542a" },
  { id: "ocean", name: "Ocean", swatch: "#2563eb" },
  { id: "forest", name: "Forest", swatch: "#1f8a5b" },
  { id: "plum", name: "Plum", swatch: "#7c3aed" },
  { id: "rose", name: "Rose", swatch: "#db2763" },
  { id: "graphite", name: "Graphite & brass", swatch: "#c4953f", ring: "#1c1f24" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export const DEFAULT_THEME: ThemeId = "saffron";

export function isThemeId(v: string | undefined | null): v is ThemeId {
  return !!v && THEMES.some((t) => t.id === v);
}
