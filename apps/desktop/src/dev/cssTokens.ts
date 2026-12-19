/**
 * Reading the color tokens out of the app's own CSS, so the design system page shows what the app
 * uses rather than a list kept by hand (F-465).
 */

/** The colors a theme block makes Tailwind utilities of (`--color-<name>`), in its order. */
export function colorsOf(themeCss: string): string[] {
  return [...themeCss.matchAll(/^\s*--color-([\w-]+):/gmu)].flatMap(([, name]) =>
    name === undefined ? [] : [name],
  );
}

/** The custom properties a rule declares, by name, given the selector it starts with. */
function declaredIn(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return new Map();
  const block = css.slice(start, css.indexOf("\n}", start));
  return new Map(
    [...block.matchAll(/(--[\w-]+):\s*([^;]+);/gu)].map(([, name = "", value = ""]) => [
      name.slice(2),
      value.trim(),
    ]),
  );
}

/** Whether a color value has an alpha below one: a slash and a figure, as `oklch(… / 10%)`. */
const seesThrough = (value: string | undefined) =>
  value !== undefined && /\/\s*(?:0?\.\d+|\d{1,2}(?:\.\d+)?%)\s*\)/u.test(value);

/** Of `tokens`, the ones whose color lets what is under it show through in the light or dark theme. */
export function translucentIn(tokensCss: string, tokens: readonly string[]): string[] {
  const themes = [declaredIn(tokensCss, ":root"), declaredIn(tokensCss, ".dark")];
  return tokens.filter((token) => themes.some((theme) => seesThrough(theme.get(token))));
}
