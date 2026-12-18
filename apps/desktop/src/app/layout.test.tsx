import { createMemoryHistory } from "@tanstack/react-router";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";
import { z } from "zod";

import { type SettingsTab, settingsTabs } from "@/features/settings/tabs";
import type { Settings } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { settingsWith } from "@/test/settings";

import { App } from "./App";

import "@/styles/global.css";

function renderApp(entries = ["/"], initialIndex = entries.length - 1, settings?: Settings) {
  mockIPC((command, payload) => {
    if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
    if (command === "change_setting") {
      const { change } = z
        .object({ change: z.object({ appearanceShowStatusBar: z.boolean() }) })
        .parse(payload);
      return settingsWith({ appearance: { showStatusBar: change.appearanceShowStatusBar } });
    }
    throw new Error(`unexpected command: ${command}`);
  });
  return render(
    <App
      history={createMemoryHistory({ initialEntries: entries, initialIndex })}
      {...(settings ? { initialSettings: settings } : {})}
    />,
  );
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
});

const width = (element: HTMLElement) => element.getBoundingClientRect().width;
const openSessionView = () =>
  screen.findByRole("heading", { name: "What should the Demo agent work on?" });
const openGeneralSettings = () => screen.findByRole("heading", { level: 1, name: "General" });

/** Presses and releases a mouse button on the page, and returns the event so its handling can be checked. */
function press(button: number) {
  const event = new MouseEvent("mouseup", { button, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

describe("the window's regions", () => {
  it("shows the title bar, sidebar, session view and status bar, with the inspector hidden", async () => {
    renderApp();

    expect(await screen.findByRole("banner")).toBeVisible();
    expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    expect(screen.getByRole("main")).toBeVisible();
    expect(screen.getByRole("contentinfo")).toBeVisible();
    expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
  });

  it("has no accessibility violations", async () => {
    const { container } = renderApp();
    await screen.findByRole("main");

    await expectNoAccessibilityViolations(container);
  });

  it("opens the sidebar with New session and closes it with Settings, each showing its shortcut", async () => {
    renderApp();
    const sidebar = await screen.findByRole("complementary", { name: "Sidebar" });
    const controls = [...sidebar.querySelectorAll<HTMLElement>("button, a[href]")];

    const first = controls[0];
    const last = controls.at(-1);
    expect(first).toHaveAccessibleName("New session");
    expect(first).toHaveTextContent("Ctrl+N");
    expect(last).toHaveAccessibleName("Settings");
    expect(last).toHaveTextContent("Ctrl+,");
    // A row, not an outlined button.
    expect(getComputedStyle(first ?? sidebar).borderTopWidth).toBe("0px");
  });

  it("resizes the sidebar with the keyboard", async () => {
    const user = userEvent.setup();
    renderApp();
    const sidebar = await screen.findByRole("complementary", { name: "Sidebar" });
    const separator = screen.getByRole("separator", { name: "Resize the sidebar" });
    const before = width(sidebar);

    separator.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");

    await waitFor(() => {
      expect(width(sidebar)).toBeGreaterThan(before);
    });
  });

  it("names each resize handle after the pane it resizes (#324)", async () => {
    renderApp();
    await screen.findByRole("complementary", { name: "Sidebar" });

    expect(
      screen.getAllByRole("separator").map((handle) => handle.getAttribute("aria-label")),
    ).toEqual(["Resize the sidebar", "Resize the inspector"]);
  });

  it("keeps the sidebar collapsed state in sync when it is dragged shut", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("complementary", { name: "Sidebar" });
    const separator = screen.getByRole("separator", { name: "Resize the sidebar" });

    separator.focus();
    // Far more than the sidebar's width, so it shrinks past its minimum and collapses.
    await user.keyboard("{ArrowLeft>30/}");

    await waitFor(() => {
      expect(useLayoutStore.getState().sidebarOpen).toBe(false);
    });
    expect(screen.getByRole("button", { name: "Sidebar", pressed: false })).toBeVisible();
  });
});

describe("the smallest window, 500 x 560 (#128)", () => {
  it("keeps the sidebar's rows on one line", async () => {
    await page.viewport(500, 560);
    renderApp();
    await openSessionView();

    const newSession = screen.getByRole("button", { name: "New session" });
    // A row is one line: nothing spills out of its 28px.
    expect(newSession.scrollHeight).toBeLessThanOrEqual(newSession.clientHeight);
  });

  it("lets nothing in the sidebar's rows or the search strip spill over, at any width", async () => {
    // A narrow strip showed a lone "S…" before its shortcut; now its words show whole or not at all.
    await page.viewport(500, 560);
    renderApp();
    await openSessionView();
    const rows = [
      screen.getByRole("button", { name: "New session" }),
      screen.getByRole("link", { name: "Settings" }),
    ];
    const strip = screen.getByRole("button", { name: /Search or run a command/ });
    const words = screen.getByText("Search or run a command");
    /** Whether the words are drawn: hidden, they are a 1px box kept for assistive technology. */
    const drawn = () => getComputedStyle(words).position !== "absolute";

    for (let windowWidth = 500; windowWidth <= 1000; windowWidth += 10) {
      // oxlint-disable-next-line no-await-in-loop -- one window size at a time
      await page.viewport(windowWidth, 560);
      for (const element of [...rows, strip]) {
        expect
          .soft(element.scrollWidth, `${element.textContent} at ${windowWidth}px`)
          .toBeLessThanOrEqual(element.clientWidth);
      }
      // How far drawn words spill out of their box; hidden words draw nothing.
      const spill = drawn() ? words.scrollWidth - words.clientWidth : 0;
      expect.soft(spill, `the words at ${windowWidth}px`).toBeLessThanOrEqual(0);
    }
  });
});

describe("the layout controls in the title bar", () => {
  const withoutStatusBar = settingsWith({ appearance: { showStatusBar: false } });

  it("hide and show the sidebar, with the status bar hidden", async () => {
    const user = userEvent.setup();
    renderApp(["/"], 0, withoutStatusBar);
    await screen.findByRole("main");
    expect(screen.queryByRole("contentinfo")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Sidebar", pressed: true }));
    expect(screen.queryByRole("complementary", { name: "Sidebar" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Sidebar", pressed: false }));
    expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
  });

  it("show and hide the inspector, with the status bar hidden", async () => {
    const user = userEvent.setup();
    renderApp(["/"], 0, withoutStatusBar);
    await screen.findByRole("main");

    await user.click(screen.getByRole("button", { name: "Inspector", pressed: false }));
    expect(screen.getByRole("complementary", { name: "Inspector" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Inspector", pressed: true }));
    expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
  });

  it("bring a hidden status bar back, and hide it again", async () => {
    const user = userEvent.setup();
    renderApp(["/"], 0, withoutStatusBar);
    await screen.findByRole("main");

    await user.click(screen.getByRole("button", { name: "Status bar", pressed: false }));
    expect(await screen.findByRole("contentinfo")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Status bar", pressed: true }));
    await waitFor(() => {
      expect(screen.queryByRole("contentinfo")).toBeNull();
    });
  });

  describe("in the smallest window", () => {
    beforeEach(async () => {
      await page.viewport(500, 560);
    });
    afterEach(() => {
      document.documentElement.removeAttribute("style");
    });

    it("leave the window buttons on screen at 200% zoom", async () => {
      renderApp(["/"], 0, settingsWith({ appearance: { zoom: 200 } }));
      await screen.findByRole("main");
      await waitFor(() => {
        expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("2");
      });

      for (const name of ["Minimize", "Maximize", "Close"]) {
        const button = screen.getByRole("button", { name });
        expect(button.getBoundingClientRect().right, name).toBeLessThanOrEqual(innerWidth);
      }
    });

    it("leave the search strip as an icon with its name, and the bar unspilled, at 200% zoom (#327)", async () => {
      renderApp(["/"], 0, settingsWith({ appearance: { zoom: 200 } }));
      await screen.findByRole("main");
      await waitFor(() => {
        expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("2");
      });

      const bar = screen.getByRole("banner");
      expect(pastEdge(bar)).toEqual([]);
      expect(bar.scrollWidth - bar.clientWidth, ROUNDING).toBeLessThanOrEqual(1);
      const strip = screen.getByRole("button", { name: /Search or run a command/ });
      expect(strip.getBoundingClientRect().width).toBeGreaterThanOrEqual(24);
      expect(getComputedStyle(screen.getByText("Search or run a command")).position).toBe(
        "absolute",
      );
      expect(screen.queryByRole("button", { name: "Sidebar" })).toBeNull();
      // The sidebar stays beside the page, which keeps its own width and does not scroll sideways.
      const main = screen.getByRole("main");
      expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
      expect(pastEdge(main)).toEqual([]);
      expect(main.scrollWidth - main.clientWidth, ROUNDING).toBeLessThanOrEqual(1);
    });

    it("still show the layout controls at 100% zoom", async () => {
      renderApp();
      await screen.findByRole("main");

      expect(screen.getByRole("button", { name: "Sidebar" })).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Close" }).getBoundingClientRect().right,
      ).toBeLessThanOrEqual(innerWidth);
    });
  });
});

describe("the routes", () => {
  // Every tab Settings lists, each with the title its page must have: a tab added without one
  // does not compile.
  const titles: Record<SettingsTab, string> = {
    general: "General",
    appearance: "Appearance",
    keyboard: "Keyboard",
    notifications: "Notifications",
    agents: "Agents",
    git: "Git",
    advanced: "Advanced",
    about: "About",
  };
  it.each(settingsTabs.map((tab) => [tab, titles[tab]]))(
    "has a page for the %s settings tab",
    async (tab, title) => {
      renderApp([`/settings/${tab}`]);

      expect(await screen.findByRole("heading", { level: 1, name: title })).toBeVisible();
    },
  );

  it("opens the first settings tab for /settings", async () => {
    renderApp(["/settings"]);

    expect(await screen.findByRole("heading", { level: 1, name: "General" })).toBeVisible();
  });

  it("says so when a page does not exist, under a heading that takes the focus (#324)", async () => {
    renderApp(["/settings/nonsense"]);

    const heading = await screen.findByRole("heading", { level: 1, name: "Page not found" });
    expect(screen.getByText("This page does not exist.")).toBeVisible();
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });
    expect(screen.getByRole("link", { name: "Go to the session view" })).toBeVisible();
  });

  it("has the design system page", async () => {
    renderApp(["/dev/design-system"]);

    expect(await screen.findByRole("heading", { level: 1, name: "Design system" })).toBeVisible();
  });

  it("has every place the sidebar leads to in its navigation landmark (F-305)", async () => {
    renderApp();

    const navigation = await screen.findByRole("navigation", { name: "Main navigation" });

    for (const name of [/New session/, /Plugins/, /Claude Code/, /Settings/]) {
      expect(
        within(navigation).getByRole(name.source === "New session" ? "button" : "link", { name }),
      ).toBeVisible();
    }
  });

  it("links from the sidebar to the settings", async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByRole("link", { name: "Settings" }));

    expect(await screen.findByRole("heading", { level: 1, name: "General" })).toBeVisible();
  });
});

describe("going back and forward", () => {
  it("goes back and forward with Alt+Left and Alt+Right", async () => {
    const user = userEvent.setup();
    renderApp(["/", "/settings/general"]);
    await openGeneralSettings();

    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(await openSessionView()).toBeVisible();

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(await openGeneralSettings()).toBeVisible();
  });

  it("goes back and forward with the mouse side buttons, and keeps the browser from doing it too", async () => {
    renderApp(["/", "/settings/general"]);
    await openGeneralSettings();

    expect(press(3).defaultPrevented).toBe(true);
    expect(await openSessionView()).toBeVisible();

    expect(press(4).defaultPrevented).toBe(true);
    expect(await openGeneralSettings()).toBeVisible();
  });

  it("leaves other mouse buttons alone", () => {
    renderApp();
    const event = new MouseEvent("mouseup", { button: 0, bubbles: true, cancelable: true });

    document.body.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });
});

/**
 * Why a test allows a pixel between an element's scrolling width and its width: at a zoom the layout
 * comes out in fractions of a pixel, and the browser rounds one down and the other up. On Windows
 * the page at 200% is 318.72px wide, which reads as 319 and scrolls as 320 with nothing past it.
 */
const ROUNDING = "a pixel of rounding at most; what spills is named by pastEdge";

/**
 * What reaches past an element's right edge, and by how much. What an SVG draws inside itself is
 * left out, as the SVG clips it to its own box.
 */
function pastEdge(element: HTMLElement): string[] {
  const edge = element.getBoundingClientRect().right;
  return [...element.querySelectorAll("*")]
    .filter((child) => !child.parentElement?.closest("svg"))
    .map((child) => ({ child, right: child.getBoundingClientRect().right }))
    .filter(({ right }) => right > edge)
    .map(({ child, right }) => {
      const name = child.getAttribute("aria-label") ?? child.textContent?.slice(0, 40) ?? "";
      return `<${child.tagName.toLowerCase()}> "${name}" ${(right - edge).toFixed(2)}px past`;
    });
}
