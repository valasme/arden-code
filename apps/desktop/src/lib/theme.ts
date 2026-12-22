import type { Theme } from "@/ipc/bindings";

import { atOnce } from "./atOnce";

/** What the theme setting can be, in the order it is offered. */
export const themeModes = ["system", "light", "dark", "black"] as const satisfies readonly Theme[];
export type ThemeMode = (typeof themeModes)[number];
/** A theme the page can be painted in. */
export type ResolvedTheme = Exclude<ThemeMode, "system">;

const darkQuery = "(prefers-color-scheme: dark)";

export function resolveTheme(mode: ThemeMode, systemIsDark: boolean): ResolvedTheme {
  if (mode === "system") return systemIsDark ? "dark" : "light";
  return mode;
}

/** Black is a layer over Dark (`tokens.css`), so it has Dark's class too. */
function paint(theme: ResolvedTheme) {
  const classes = document.documentElement.classList;
  atOnce(() => {
    classes.toggle("light", theme === "light");
    classes.toggle("dark", theme === "dark" || theme === "black");
    classes.toggle("black", theme === "black");
  });
}

/**
 * Puts the theme on the page once, as the system is now in system mode, and follows nothing: for
 * the first frame, before the settings take over, and to put a theme back.
 */
export function paintTheme(mode: ThemeMode) {
  paint(resolveTheme(mode, window.matchMedia(darkQuery).matches));
}

/**
 * Puts the theme on the page, now and (in system mode) whenever the system's setting changes.
 * Returns a function that stops following the system. The app has one owner of it, which follows
 * the setting (`AppearanceFromSettings`), so a theme chosen later is never undone by a listener
 * left behind.
 */
export function applyTheme(mode: ThemeMode = "system"): () => void {
  const system = window.matchMedia(darkQuery);
  paint(resolveTheme(mode, system.matches));

  if (mode !== "system") return () => {};

  const onChange = () => {
    paint(resolveTheme(mode, system.matches));
  };
  system.addEventListener("change", onChange);
  return () => {
    system.removeEventListener("change", onChange);
  };
}
