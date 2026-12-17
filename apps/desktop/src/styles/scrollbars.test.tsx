import { render, screen } from "@testing-library/react";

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
});
