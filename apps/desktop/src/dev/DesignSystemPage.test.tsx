import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";

import { Input } from "@/components/ui/input";
import type { CornerRadius } from "@/ipc/bindings";
import type { ThemeMode } from "@/lib/theme";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { everyTheme } from "@/test/colors";

import { DesignSystemPage } from "./DesignSystemPage";

import "@/styles/global.css";

afterEach(() => {
  document.documentElement.classList.remove("dark", "light", "black");
  delete document.documentElement.dataset.cornerRadius;
});

/** The page as it opens, or as `props` say. */
function renderPage(props: Partial<ComponentProps<typeof DesignSystemPage>> = {}) {
  return render(
    <DesignSystemPage
      theme="light"
      cornerRadius="default"
      zoom={1}
      onThemeChange={() => {}}
      onCornerRadiusChange={() => {}}
      onZoomChange={() => {}}
      {...props}
    />,
  );
}

describe("the design system page", () => {
  it.each(everyTheme)("has no accessibility violations in the %s theme", async (theme) => {
    const { container } = renderPage({ theme });

    await expectNoAccessibilityViolations(container);
  });

  it("offers every theme, Black too (#406)", async () => {
    const user = userEvent.setup();
    const chosen: ThemeMode[] = [];
    renderPage({ theme: "system", onThemeChange: (theme) => chosen.push(theme) });
    const themes = within(screen.getByRole("group", { name: "Theme" }));

    for (const button of themes.getAllByRole("button")) {
      // oxlint-disable-next-line no-await-in-loop -- one press after another, as a person does it
      await user.click(button);
    }

    expect(chosen).toEqual(["system", "light", "dark", "black"]);
  });

  it("shows every control in every state: switches on, off and disabled, a choice, a slider and keys", async () => {
    renderPage();

    expect(screen.getByRole("switch", { name: "On" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Off" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Disabled" })).toBeDisabled();
    expect(screen.getByRole("radiogroup", { name: "A choice" })).toBeVisible();
    expect(await screen.findByRole("slider")).toBeVisible();
    expect(screen.getByText("Ctrl+K", { selector: "kbd" })).toBeVisible();
  });

  it("shows a swatch for each color the theme defines, and the translucent ones over the background (F-465)", () => {
    renderPage({ theme: "dark" });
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
    renderPage({ theme: "dark" });

    expect(document.documentElement).toHaveClass("dark");
  });

  it("shows the regions of the window layout", () => {
    renderPage();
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
    renderPage({
      theme: "light",
      onThemeChange: (theme) => themes.push(theme),
      onZoomChange: (zoom) => zooms.push(zoom),
    });

    screen.getByRole("button", { name: "dark" }).click();
    screen.getByRole("button", { name: "200%" }).click();

    expect(themes).toEqual(["dark"]);
    expect(zooms).toEqual([2]);
  });

  it("puts the app's own theme back when it is left, so the preview stays on the page", () => {
    const { unmount } = renderPage({ theme: "dark", appTheme: "light" });
    expect(document.documentElement).toHaveClass("dark");

    unmount();

    expect(document.documentElement).toHaveClass("light");
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("draws its corners as asked, and puts the app's own back when it is left (#407)", () => {
    const { unmount } = renderPage({ cornerRadius: "none", appCornerRadius: "large" });
    expect(screen.getByRole("textbox", { name: "A text field" })).toHaveStyle({
      borderTopLeftRadius: "0px",
    });

    unmount();

    render(<Input aria-label="In the app" />);
    expect(screen.getByRole("textbox", { name: "In the app" })).toHaveStyle({
      borderTopLeftRadius: "8.66667px",
    });
  });

  it("offers every corner radius (#407)", async () => {
    const user = userEvent.setup();
    const chosen: CornerRadius[] = [];
    renderPage({ onCornerRadiusChange: (cornerRadius) => chosen.push(cornerRadius) });
    const choices = within(screen.getByRole("group", { name: "Corner radius" }));

    for (const button of choices.getAllByRole("button")) {
      // oxlint-disable-next-line no-await-in-loop -- one press after another, as a person does it
      await user.click(button);
    }

    expect(chosen).toEqual(["none", "small", "default", "large"]);
    expect(choices.getByRole("button", { name: "default" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
