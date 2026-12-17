import { render, screen } from "@testing-library/react";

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
});
