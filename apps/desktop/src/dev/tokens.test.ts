import { colorsOf, translucentIn } from "./cssTokens";

describe("The design system page's colors come from the active CSS (F-465)", () => {
  it("reads each color the theme makes a utility of, in the theme's order", () => {
    const theme = `@theme inline {
  --font-sans: "Inter Variable";
  --color-background: var(--background);
  --color-line-added: var(--line-added);
  --radius-sm: calc(var(--radius) - 4px);
}`;

    expect(colorsOf(theme)).toEqual(["background", "line-added"]);
  });

  it("finds the colors that let what is under them show through, in either theme", () => {
    const tokens = `:root {
  --card: oklch(1 0 0);
  --border: oklch(0.9 0 0);
  --line-added: oklch(0.72 0.17 150 / 16%);
}

.dark {
  --card: oklch(0.2 0 0);
  --border: oklch(1 0 0 / 10%);
  --line-added: oklch(0.72 0.17 150 / 16%);
}`;

    expect(translucentIn(tokens, ["card", "border", "line-added"])).toEqual([
      "border",
      "line-added",
    ]);
  });
});
