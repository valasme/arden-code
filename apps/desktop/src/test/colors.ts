import { contrastRatio, type Rgb } from "@/lib/contrast";
import { paintTheme, themeModes, type ResolvedTheme } from "@/lib/theme";

/** Red, green, blue from 0 to 1, and how opaque, as the browser draws a CSS color. */
type Rgba = readonly [number, number, number, number];

/**
 * A color as the browser draws it, whatever its notation (oklch, color-mix, a system color): read
 * back from a pixel painted with it, so the test measures what is on screen, not what was written.
 */
export function drawn(css: string): Rgba {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { colorSpace: "srgb" });
  if (!context) throw new Error("no 2D canvas");
  context.fillStyle = css;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
  return [red / 255, green / 255, blue / 255, alpha / 255];
}

/** `color` drawn over the opaque `below`. */
export function over(color: Rgba, below: Rgb): Rgb {
  const [red, green, blue, alpha] = color;
  return [
    red * alpha + below[0] * (1 - alpha),
    green * alpha + below[1] * (1 - alpha),
    blue * alpha + below[2] * (1 - alpha),
  ];
}

/** What a theme token draws as, on the page as it is now. */
export function tokenColor(token: string): Rgba {
  const probe = document.createElement("span");
  probe.style.color = `var(--${token})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return drawn(color);
}

/** An opaque surface token, such as `background`. */
export function surface(token: string): Rgb {
  return over(tokenColor(token), [1, 1, 1]);
}

/** The WCAG contrast between a drawn color and the surface it sits on. */
export function contrastOn(color: string | Rgba, on: Rgb): number {
  return contrastRatio(over(typeof color === "string" ? drawn(color) : color, on), on);
}

/** Every theme the page can be painted in, for a test of the colors each one draws. */
export const everyTheme = themeModes.filter((mode) => mode !== "system");

/** Paints the page in a theme, as the app does, until the test ends. */
export function inTheme(theme: ResolvedTheme) {
  const root = document.documentElement;
  const before = root.className;
  paintTheme(theme);
  onTestFinished(() => {
    root.className = before;
  });
}
