import { readFileSync } from "node:fs";

import { compositeOver, contrastRatio, parseColor, type Rgb } from "@/lib/contrast";

/** Custom properties declared in the first rule that starts with `selector`. */
function readTokens(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`tokens.css has no ${selector} rule`);
  const end = css.indexOf("\n}", start);
  const block = css.slice(start, end);
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    tokens[match[1] ?? ""] = (match[2] ?? "").trim();
  }
  return tokens;
}

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
const dark = readTokens(css, ".dark");
const black = readTokens(css, ".black");
// Black is a layer over Dark: the page has both classes.
const themes = { light: readTokens(css, ":root"), dark, black: { ...dark, ...black } } as const;

/** A token as an opaque color: translucent tokens are drawn over `background`. */
function color(theme: keyof typeof themes, token: string, background: Rgb): Rgb {
  const value = themes[theme][`--${token}`];
  if (!value) throw new Error(`${theme} theme has no --${token}`);
  return compositeOver(parseColor(value), background);
}

const opaque = (theme: keyof typeof themes, token: string): Rgb => color(theme, token, [0, 0, 0]);

/** Text and its background. WCAG AA asks for 4.5:1. */
const textPairs = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "background"],
  ["accent-foreground", "accent"],
  ["destructive", "background"],
  // The destructive button fills with --destructive on hover and switches its text to --background.
  ["background", "destructive"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["sidebar-accent-foreground", "sidebar-accent"],
  ["sidebar-foreground", "sidebar-selected"],
  ["sidebar-selected-muted", "sidebar-selected"],
] as const;

/** Control borders and focus outlines against the surface they sit on. WCAG AA asks for 3:1. */
const controlPairs = [
  ["input", "background"],
  ["input", "card"],
  ["ring", "background"],
  ["ring", "card"],
  ["ring", "popover"],
  ["sidebar-ring", "sidebar"],
] as const;

describe.each(["light", "dark", "black"] as const)("the %s theme", (theme) => {
  it.each(textPairs)("keeps %s readable on %s (4.5:1)", (foreground, background) => {
    const surface = opaque(theme, background);
    const ratio = contrastRatio(color(theme, foreground, surface), surface);

    expect(ratio, `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
  });

  // Changes tints its added and removed lines over the inspector's sidebar color, and writes them,
  // markers too, in the sidebar's text color (ADR 0070).
  it.each(["line-added", "line-removed"])("keeps text readable on %s (4.5:1)", (tint) => {
    const sidebar = opaque(theme, "sidebar");
    const surface = color(theme, tint, sidebar);
    const ratio = contrastRatio(color(theme, "sidebar-foreground", surface), surface);
    expect(ratio, `sidebar-foreground on ${tint}`).toBeGreaterThanOrEqual(4.5);
  });

  it("fills the selected row of the sidebar so that it can be seen (1.2:1, #409)", () => {
    const ratio = contrastRatio(opaque(theme, "sidebar-selected"), opaque(theme, "sidebar"));

    expect(ratio).toBeGreaterThanOrEqual(1.2);
  });

  it.each(controlPairs)("keeps %s visible on %s (3:1)", (control, surface) => {
    const background = opaque(theme, surface);
    const ratio = contrastRatio(color(theme, control, background), background);

    expect(ratio, `${control} on ${surface}`).toBeGreaterThanOrEqual(3);
  });
});

/** How a token's color stands out from black, from 1 (black itself) to 21 (white). */
const onBlack = (theme: "dark" | "black", token: string) =>
  contrastRatio(opaque(theme, token), [0, 0, 0]);

describe("the Black theme (#406)", () => {
  it.each(["background", "card", "popover", "sidebar"])("has pure black as its %s", (surface) => {
    expect(opaque("black", surface)).toEqual([0, 0, 0]);
  });

  it.each(["accent", "muted", "secondary", "sidebar-accent", "sidebar-selected"])(
    "fills a hovered or selected row (%s) with a grey darker than Dark's that is not black",
    (fill) => {
      expect(onBlack("black", fill)).toBeGreaterThan(1.1);
      expect(onBlack("black", fill)).toBeLessThan(onBlack("dark", fill));
    },
  );

  it.each(["border", "sidebar-border"])("draws %s a little stronger than Dark's", (border) => {
    expect(onBlack("black", border)).toBeGreaterThan(onBlack("dark", border));
    expect(onBlack("black", border)).toBeLessThan(onBlack("black", "input"));
  });

  it("changes surfaces, fills and edges only: the rest is Dark's", () => {
    expect(Object.keys(black).toSorted()).toEqual([
      "--accent",
      "--background",
      "--border",
      "--card",
      "--input",
      "--muted",
      "--popover",
      "--secondary",
      "--sidebar",
      "--sidebar-accent",
      "--sidebar-border",
      "--sidebar-selected",
    ]);
  });
});

describe("the maintainer's theme, with the accessibility corrections (ADR 0067)", () => {
  it("keeps the dark sidebar neutral instead of the supplied blue (the councils, Q2)", () => {
    expect(themes.dark).toMatchObject({
      "--sidebar-primary": "oklch(0.922 0 0)",
      "--sidebar-primary-foreground": "oklch(0.205 0 0)",
    });
  });

  it("rounds corners from a radius of 0.45rem", () => {
    expect(themes.light["--radius"]).toBe("0.45rem");
  });

  it("follows a Windows contrast theme's colors", () => {
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toMatch(/--ring: Highlight;/);
  });
});

describe("the brand tokens", () => {
  it("has the logo colors from the plan", () => {
    expect(themes.light["--brand"]).toBe("oklch(0.737 0.126 47.7)");
    expect(themes.light["--brand-wordmark"]).toBe("oklch(0.375 0.051 42.9)");
    expect(themes.dark["--brand-wordmark"]).toBe("oklch(0.937 0.014 57.6)");
  });
});
