import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ThemeMode } from "@/lib/theme";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { everyTheme } from "@/test/colors";

import { DesignSystemPage } from "./DesignSystemPage";

import "@/styles/global.css";

afterEach(() => {
  document.documentElement.classList.remove("dark", "light", "black");
});

describe("the design system page", () => {
  it.each(everyTheme)("has no accessibility violations in the %s theme", async (theme) => {
    const { container } = render(
      <DesignSystemPage theme={theme} zoom={1} onThemeChange={() => {}} onZoomChange={() => {}} />,
    );

    await expectNoAccessibilityViolations(container);
  });

  it("offers every theme, Black too (#406)", async () => {
    const user = userEvent.setup();
    const chosen: ThemeMode[] = [];
    render(
      <DesignSystemPage
        theme="system"
        zoom={1}
        onThemeChange={(theme) => chosen.push(theme)}
        onZoomChange={() => {}}
      />,
    );
    const themes = within(screen.getByRole("group", { name: "Theme" }));

    for (const button of themes.getAllByRole("button")) {
      // oxlint-disable-next-line no-await-in-loop -- one press after another, as a person does it
      await user.click(button);
    }

    expect(chosen).toEqual(["system", "light", "dark", "black"]);
  });

  it("shows every control in every state: switches on, off and disabled, a choice, a slider and keys", async () => {
    render(
      <DesignSystemPage theme="light" zoom={1} onThemeChange={() => {}} onZoomChange={() => {}} />,
    );

    expect(screen.getByRole("switch", { name: "On" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Off" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Disabled" })).toBeDisabled();
    expect(screen.getByRole("radiogroup", { name: "A choice" })).toBeVisible();
    expect(await screen.findByRole("slider")).toBeVisible();
    expect(screen.getByText("Ctrl+K", { selector: "kbd" })).toBeVisible();
  });

  it("shows a swatch for each color the theme defines, and the translucent ones over the background (F-465)", () => {
    render(
      <DesignSystemPage theme="dark" zoom={1} onThemeChange={() => {}} onZoomChange={() => {}} />,
    );
    const colors = screen.getByRole("region", { name: "Colors" });
    const swatch = (token: string) => {
      const name = within(colors).getByText(`--${token}`, { selector: "code" });
      const item = name.closest("li");
      if (!item) throw new Error(`--${token} has no swatch`);
      return item;
    };

    for (const token of ["background", "brand", "line-added", "line-removed"]) {
      expect(swatch(token)).toBeVisible();
    }
    expect(within(swatch("border")).getByText("over --background")).toBeVisible();
    expect(within(swatch("card")).queryByText("over --background")).toBeNull();
    const [sample] = swatch("border").children;
    expect(sample && getComputedStyle(sample).backgroundImage).toContain("gradient");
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
