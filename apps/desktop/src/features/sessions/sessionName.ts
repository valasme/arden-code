import type { TFunction } from "i18next";

/** The most characters a session's name can have. Rust keeps to the same number. */
export const NAME_LENGTH = 100;

/** How many characters a name has, counted as Rust counts them: an emoji is one, not two. */
export function lengthOf(name: string): number {
  return Array.from(name).length;
}

/**
 * The name of a copy of a session named `title` (ADR 0076): "{title} (copy)" in the person's
 * language. When that is longer than a name can be, the title is cut short with "…", a whole
 * character at a time, as the person sees characters: an emoji made of several is kept or left out
 * whole.
 */
export function copyName(t: TFunction, title: string): string {
  const named = (shown: string) => t("sessions.copy.name", { title: shown });
  if (lengthOf(named(title)) <= NAME_LENGTH) return named(title);
  const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title);
  let kept = "";
  for (const { segment } of characters) {
    if (lengthOf(named(`${kept}${segment}…`)) > NAME_LENGTH) break;
    kept += segment;
  }
  return named(`${kept.trimEnd()}…`);
}
