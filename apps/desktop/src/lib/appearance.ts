import type { CornerRadius, Settings } from "@/ipc/bindings";

import { atOnce } from "./atOnce";

/** The settings that change how the page is drawn, other than the theme. */
export type Appearance = Pick<
  Settings["appearance"],
  "cornerRadius" | "zoom" | "followTextSize" | "codeFontSize" | "codeLigatures"
>;

/** Every choice of the Corner radius setting, from square to the roundest. */
export const cornerRadii = [
  "none",
  "small",
  "default",
  "large",
] as const satisfies readonly CornerRadius[];

/**
 * How much larger than normal the whole interface is: the zoom setting, times the system's text size
 * when the person follows it. Both are percentages; the result is a factor, 1 being normal.
 */
export function interfaceScale(
  { zoom, followTextSize }: Pick<Appearance, "zoom" | "followTextSize">,
  systemTextScalePercent: number,
): number {
  const factor = (zoom / 100) * (followTextSize ? systemTextScalePercent / 100 : 1);
  // Multiplying percentages leaves float noise such as 1.6500000000000001.
  return Math.round(factor * 10_000) / 10_000;
}

/** Says on the root element how round the corners are. The radius of each choice is in tokens.css. */
export function paintCornerRadius(root: HTMLElement, cornerRadius: CornerRadius) {
  root.dataset.cornerRadius = cornerRadius;
}

/**
 * Puts the appearance on the root element, where the styles read it: the corner radius; `--zoom`,
 * which sets the root's font size, so every size given in rem follows it; and `--code-font-size` and
 * `--code-ligatures`, which style code. A size given in pixels does not follow the zoom: scrollbars
 * stay as they are (ADR 0023), and a list drawn in part multiplies its pixel row heights by
 * `useInterfaceScale` (#343).
 */
export function paintAppearance(
  root: HTMLElement,
  appearance: Appearance,
  systemTextScalePercent: number,
) {
  const { cornerRadius, codeFontSize, codeLigatures } = appearance;
  atOnce(() => {
    paintCornerRadius(root, cornerRadius);
    root.style.setProperty("--zoom", String(interfaceScale(appearance, systemTextScalePercent)));
    // Code sizes are set in pixels; rem makes them follow the zoom like everything else.
    root.style.setProperty("--code-font-size", `${codeFontSize / 16}rem`);
    root.style.setProperty("--code-ligatures", codeLigatures ? "normal" : "none");
  });
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

/** Whether the system asks for fewer animations. */
export const systemReducesMotion = () => window.matchMedia(reducedMotionQuery).matches;

export function subscribeToSystemMotion(onChange: () => void) {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

/** Whether motion is reduced, given the setting and what the system asks for. */
export function motionIsReduced(
  setting: Settings["appearance"]["reduceMotion"],
  systemReduces: boolean,
): boolean {
  return setting === "on" || (setting === "system" && systemReduces);
}

/** Switches animations off (or on) for the whole page; motion.css does the rest. */
export function paintMotion(root: HTMLElement, reduce: boolean) {
  root.dataset.motion = reduce ? "reduce" : "full";
}
