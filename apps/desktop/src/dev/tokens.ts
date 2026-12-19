import themeCss from "../styles/theme.css?raw";
import tokensCss from "../styles/tokens.css?raw";

import { colorsOf, translucentIn } from "./cssTokens";

/** Every color token the theme makes a utility of, in the order `theme.css` declares them. */
export const colorTokens = colorsOf(themeCss);

/**
 * The color tokens that let what is under them show through, in either theme. The design system
 * page draws them over the background, as the app does, rather than over whatever is behind.
 */
export const translucentTokens = translucentIn(tokensCss, colorTokens);

/** Text colors shown on the surfaces they are meant for. */
export const textSamples = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "background"],
  ["accent-foreground", "accent"],
  ["destructive", "background"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["sidebar-accent-foreground", "sidebar-accent"],
] as const;

/** The type scale from the plan: name, Tailwind class and size. */
export const typeScale = [
  ["2xs", "text-2xs", "11 px"],
  ["xs", "text-xs", "12 px"],
  ["sm", "text-sm", "13 px, the UI default"],
  ["base", "text-base", "14 px, message text"],
  ["lg", "text-lg", "16 px"],
  ["xl", "text-xl", "20 px"],
  ["2xl", "text-2xl", "24 px"],
] as const;
