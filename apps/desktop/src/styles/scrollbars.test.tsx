import { render, screen } from "@testing-library/react";
import { cdp } from "vitest/browser";

import { contrastOn, inTheme, surface } from "@/test/colors";

import "@/styles/global.css";

describe("scrollbars", () => {
  it("are thin, 10px whatever the zoom, and have no arrow buttons", () => {
    const root = document.documentElement;
    const zoom = root.style.getPropertyValue("--zoom");
    // Put back as it was however the test ends, so a failure here leaves no other test zoomed.
    onTestFinished(() => {
      if (zoom) root.style.setProperty("--zoom", zoom);
      else root.style.removeProperty("--zoom");
    });
    root.style.setProperty("--zoom", "2");
    render(
      <section aria-label="Long list" style={{ height: 100, overflowY: "auto" }}>
        <div style={{ height: 1000 }}>Long content</div>
      </section>,
    );
    const region = screen.getByRole("region", { name: "Long list" });

    // The test browser draws overlay scrollbars that take no room, so the style is read instead.
    expect(getComputedStyle(region, "::-webkit-scrollbar").width).toBe("10px");
    expect(getComputedStyle(region, "::-webkit-scrollbar-button").display).toBe("none");
  });

  // The surfaces a scrollbar sits on: the page, the sidebar and inspector, overlays, cards, and a
  // muted block such as a code sample.
  const surfaces = ["background", "sidebar", "popover", "card", "muted"] as const;

  it.each(["light", "dark"] as const)(
    "have a thumb that stands out 3:1 from every surface at rest, in the %s theme (#290)",
    (theme) => {
      inTheme(theme);
      render(
        <section aria-label="Long list" style={{ height: 100, overflowY: "auto" }}>
          <div style={{ height: 1000 }}>Long content</div>
        </section>,
      );
      const thumb = getComputedStyle(
        screen.getByRole("region", { name: "Long list" }),
        "::-webkit-scrollbar-thumb",
      ).backgroundColor;

      for (const name of surfaces) {
        expect(contrastOn(thumb, surface(name)), `the thumb on ${name}`).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it.each(["light", "dark"] as const)(
    "have a thumb that stands out 3:1 from every surface under the pointer, in the %s theme (#290)",
    (theme) => {
      inTheme(theme);
      // A pseudo-element's hover state cannot be read from the page, so its rule is: the color it
      // gives the thumb is drawn on a probe and measured like any other.
      const probe = document.createElement("span");
      probe.style.color = hoveredThumbColor();
      document.body.append(probe);
      const thumb = getComputedStyle(probe).color;
      probe.remove();

      for (const name of surfaces) {
        expect(contrastOn(thumb, surface(name)), `the thumb on ${name}`).toBeGreaterThanOrEqual(3);
      }
    },
  );

  describe("in a contrast theme", () => {
    beforeEach(async () => {
      await cdp().send("Emulation.setEmulatedMedia", {
        features: [{ name: "forced-colors", value: "active" }],
      });
    });
    afterEach(async () => {
      await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    });

    // Chromium, and so WebView2, forces this itself; the stylesheet says it too, and this holds it.
    it("have a thumb in the theme's text color (#290)", () => {
      render(
        <section aria-label="Long list" style={{ height: 100, overflowY: "auto" }}>
          <div style={{ height: 1000 }}>Long content</div>
        </section>,
      );
      const sample = document.createElement("span");
      sample.style.color = "CanvasText";
      document.body.append(sample);
      const text = getComputedStyle(sample).color;
      sample.remove();

      const thumb = getComputedStyle(
        screen.getByRole("region", { name: "Long list" }),
        "::-webkit-scrollbar-thumb",
      ).backgroundColor;
      expect(thumb).toBe(text);
    });
  });
});

/** The color the stylesheet gives a scrollbar thumb under the pointer. */
function hoveredThumbColor(): string {
  for (const sheet of document.styleSheets) {
    for (const rule of allRules(sheet.cssRules)) {
      if (
        rule instanceof CSSStyleRule &&
        rule.selectorText.includes("::-webkit-scrollbar-thumb:hover")
      ) {
        return rule.style.backgroundColor;
      }
    }
  }
  throw new Error("no rule for a hovered scrollbar thumb");
}

/** Every rule in a list, those nested in layers and media queries included. */
function* allRules(rules: CSSRuleList): Generator<CSSRule> {
  for (const rule of rules) {
    yield rule;
    if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList) yield* allRules(rule.cssRules);
  }
}
