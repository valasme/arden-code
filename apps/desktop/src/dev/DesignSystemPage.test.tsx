import { render, screen } from "@testing-library/react";

import { expectNoAccessibilityViolations } from "@/test/axe";

import { DesignSystemPage } from "./DesignSystemPage";

import "@/styles/global.css";

afterEach(() => {
  document.documentElement.classList.remove("dark", "light");
});

describe("the design system page", () => {
  it.each(["light", "dark"] as const)(
    "has no accessibility violations in the %s theme",
    async (theme) => {
      const { container } = render(
        <DesignSystemPage
          theme={theme}
          zoom={1}
          onThemeChange={() => {}}
          onZoomChange={() => {}}
        />,
      );

      await expectNoAccessibilityViolations(container);
    },
  );

  it("shows every control in every state: switches on, off and disabled, a choice, a slider and keys", () => {
    render(
      <DesignSystemPage theme="light" zoom={1} onThemeChange={() => {}} onZoomChange={() => {}} />,
    );

    expect(screen.getByRole("switch", { name: "On" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Off" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Disabled" })).toBeDisabled();
    expect(screen.getByRole("radiogroup", { name: "A choice" })).toBeVisible();
    expect(screen.getByRole("slider")).toBeVisible();
    expect(screen.getByText("Ctrl+K", { selector: "kbd" })).toBeVisible();
  });

  it("applies the requested theme to the page", () => {
    render(
      <DesignSystemPage theme="dark" zoom={1} onThemeChange={() => {}} onZoomChange={() => {}} />,
    );

    expect(document.documentElement).toHaveClass("dark");
  });

  it("shows the regions of the window layout", () => {
    render(
      <DesignSystemPage theme="light" zoom={1} onThemeChange={() => {}} onZoomChange={() => {}} />,
    );
    const layout = screen.getByRole("region", { name: "Layout" });

    for (const region of [
      "Title bar",
      "Sidebar",
      "Session view",
      "Inspector (hidden by default)",
      "Status bar",
    ]) {
      expect(layout).toHaveTextContent(region);
    }
  });

  it("reports theme and zoom choices", () => {
    const themes: string[] = [];
    const zooms: number[] = [];
    render(
      <DesignSystemPage
        theme="light"
        zoom={1}
        onThemeChange={(theme) => themes.push(theme)}
        onZoomChange={(zoom) => zooms.push(zoom)}
      />,
    );

    screen.getByRole("button", { name: "dark" }).click();
    screen.getByRole("button", { name: "200%" }).click();

    expect(themes).toEqual(["dark"]);
    expect(zooms).toEqual([2]);
  });

  it("puts the app's own theme back when it is left, so the preview stays on the page", () => {
    const { unmount } = render(
      <DesignSystemPage
        theme="dark"
        appTheme="light"
        zoom={1}
        onThemeChange={() => {}}
        onZoomChange={() => {}}
      />,
    );
    expect(document.documentElement).toHaveClass("dark");

    unmount();

    expect(document.documentElement).toHaveClass("light");
    expect(document.documentElement).not.toHaveClass("dark");
  });
});
