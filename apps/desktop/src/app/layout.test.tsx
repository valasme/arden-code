import { createMemoryHistory } from "@tanstack/react-router";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";
import { z } from "zod";

import { type SettingsTab, settingsTabs } from "@/features/settings/tabs";
import type { Settings } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { sessionNamed, startSessionsRust } from "@/test/sessions";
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

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

const width = (element: Element) => element.getBoundingClientRect().width;
/** Waits until the app has measured its window: which side panels fit depends on it (#398). */
const measured = () =>
  waitFor(() => {
    expect(useLayoutStore.getState().room).toBeLessThanOrEqual(window.innerWidth);
  });
const openSessionView = async () => {
  const heading = await screen.findByRole("heading", {
    name: "What should the Demo agent work on?",
  });
  await measured();
  return heading;
};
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

/** The app with a session open, and the widths it saves, as they are sent to Rust. */
async function openSession(options: Parameters<typeof startSessionsRust>[0] = {}) {
  const rust = startSessionsRust({
    sessions: [sessionNamed("session-1", "Fix the build")],
    ...options,
  });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("textbox", { name: "Message" });
  await measured();
  return { saved: () => rust.callsTo("change_setting") };
}

/** Longer than a width waits before it is saved. */
const pastTheSave = () => new Promise((resolve) => setTimeout(resolve, 700));
const sidebar = () => screen.queryByRole("complementary", { name: "Sidebar" });
const inspector = () => screen.queryByRole("complementary", { name: "Inspector" });
const toggle = (name: string) => screen.getByRole("button", { name });
const handle = (name: string) => screen.getByRole("separator", { name });
const widthOf = (region: HTMLElement | null) => (region ? Math.round(width(region)) : 0);

/** What the toggles say and what is on screen are the same. */
function expectShown(shown: { sidebar: boolean; inspector: boolean }) {
  expect(toggle("Sidebar")).toHaveAttribute("aria-pressed", String(shown.sidebar));
  expect(toggle("Inspector")).toHaveAttribute("aria-pressed", String(shown.inspector));
  expect(widthOf(sidebar()) > 0, "the sidebar").toBe(shown.sidebar);
  expect(widthOf(inspector()) > 0, "the inspector").toBe(shown.inspector);
}

/** Drags a handle by so many pixels, and says what is on screen before it is let go. */
async function drag(name: string, by: number, held?: () => Promise<void>) {
  const user = userEvent.setup();
  const target = handle(name);
  // A handle is taken where it is: one that comes along with its panel is on its way (#412).
  await animationsDone(document.body);
  const box = target.getBoundingClientRect();
  const at = (x: number) => ({ clientX: box.x + x, clientY: box.y + box.height / 2 });
  await user.pointer([
    { target, coords: at(0) },
    { keys: "[MouseLeft>]", target, coords: at(0) },
    { target, coords: at(by / 2) },
    { target, coords: at(by) },
  ]);
  await held?.();
  await user.pointer([{ keys: "[/MouseLeft]", target, coords: at(by) }]);
}

describe("the side panels and the room they have (#398)", () => {
  it("gives the sidebar its width back once the inspector closes, and saves neither", async () => {
    await page.viewport(760, 700);
    const user = userEvent.setup();
    const { saved } = await openSession();
    await waitFor(() => {
      expect(widthOf(sidebar())).toBe(260);
    });

    await user.click(toggle("Inspector"));
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: true });
    });
    expect(widthOf(sidebar())).toBeLessThan(260);
    await pastTheSave();

    await user.click(toggle("Inspector"));
    await waitFor(() => {
      expect(widthOf(sidebar())).toBe(260);
    });
    await pastTheSave();
    expect(saved()).toEqual([]);
  });

  it("closes the other panel when all three do not fit, and brings it back", async () => {
    await page.viewport(700, 700);
    const user = userEvent.setup();
    await openSession();

    await user.click(toggle("Inspector"));
    await waitFor(() => {
      expectShown({ sidebar: false, inspector: true });
    });
    expect(screen.getByRole("main")).toBeVisible();

    await user.click(toggle("Sidebar"));
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: false });
    });

    // The window grows, so both fit again.
    await page.viewport(1280, 800);
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: true });
    });
    expect(widthOf(sidebar())).toBe(260);
    expect(widthOf(inspector())).toBe(320);
  });

  it("covers the session view with the inspector in the smallest window", async () => {
    await page.viewport(500, 560);
    const user = userEvent.setup();
    await openSession();

    await user.click(toggle("Inspector"));
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: true });
    });
    const covering = inspector();
    if (!covering) throw new Error("the inspector is not on screen");
    await animationsDone(document.body);
    // What it covers can not be reached until it closes, and it lets nothing past the window.
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(covering.getBoundingClientRect().right).toBeLessThanOrEqual(500);
    await expectNoAccessibilityViolations(document.body);

    await user.click(within(covering).getByRole("button", { name: "Close the inspector" }));
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: false });
    });
    expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
  });

  it("takes the focus along when it covers the message box, and gives it back", async () => {
    await page.viewport(500, 560);
    const user = userEvent.setup();
    await openSession();
    await user.click(screen.getByRole("textbox", { name: "Message" }));

    await user.keyboard("{Control>}j{/Control}");
    await waitFor(() => {
      expect(inspector()?.contains(document.activeElement)).toBe(true);
    });

    await user.keyboard("{Control>}j{/Control}");
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    });
  });

  it("closes the inspector, not the session view, when the window becomes too small for both", async () => {
    const user = userEvent.setup();
    await openSession();
    await user.click(toggle("Inspector"));
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: true });
    });

    await page.viewport(500, 560);
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: false });
    });
    expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();

    await page.viewport(1280, 800);
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: true });
    });
  });

  it("saves no width when the window changes size", async () => {
    const user = userEvent.setup();
    const { saved } = await openSession();
    await user.click(toggle("Inspector"));

    await page.viewport(780, 700);
    await waitFor(() => {
      expect(widthOf(sidebar())).toBeLessThan(260);
    });
    await pastTheSave();
    await page.viewport(1280, 800);
    await waitFor(() => {
      expect([widthOf(sidebar()), widthOf(inspector())]).toEqual([260, 320]);
    });
    await pastTheSave();

    expect(saved()).toEqual([]);
  });

  it("saves the width a person gives a panel, and only that one", async () => {
    await page.viewport(780, 700);
    const user = userEvent.setup();
    const { saved } = await openSession();
    await user.click(toggle("Inspector"));
    await waitFor(() => {
      expect(widthOf(sidebar())).toBeLessThan(260);
    });

    handle("Resize the inspector").focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => {
      expect(saved()).toEqual([{ change: { layoutInspectorWidth: widthOf(inspector()) } }]);
    });
  });

  it("follows a drag that opens a closed panel, and saves where it ends", async () => {
    const { saved } = await openSession();

    await drag("Resize the inspector", -400, async () => {
      await waitFor(() => {
        expectShown({ sidebar: true, inspector: true });
      });
      expect(Math.abs(widthOf(inspector()) - 400)).toBeLessThanOrEqual(2);
    });

    await waitFor(() => {
      expect(saved()).toEqual([{ change: { layoutInspectorWidth: widthOf(inspector()) } }]);
    });
    expect(Math.abs(widthOf(inspector()) - 400)).toBeLessThanOrEqual(2);
  });

  it("brings back the panel there was no room for when a drag shuts the other", async () => {
    await page.viewport(700, 700);
    const user = userEvent.setup();
    const { saved } = await openSession();
    await user.click(toggle("Inspector"));
    await user.click(toggle("Sidebar"));
    await waitFor(() => {
      expectShown({ sidebar: true, inspector: false });
    });

    await drag("Resize the sidebar", -250);
    await waitFor(() => {
      expectShown({ sidebar: false, inspector: true });
    });
    expect(widthOf(inspector())).toBe(320);
    await pastTheSave();
    expect(saved()).toEqual([]);
  });

  it("makes the inspector as wide as half the window, and no wider", async () => {
    await page.viewport(1600, 900);
    const user = userEvent.setup();
    await openSession();
    await user.click(toggle("Inspector"));

    handle("Resize the inspector").focus();
    await user.keyboard("{ArrowLeft>12/}");

    await waitFor(() => {
      expect(Math.abs(widthOf(inspector()) - 800)).toBeLessThanOrEqual(2);
    });
  });

  it("makes the handle of a closed panel no stop for Tab", async () => {
    const user = userEvent.setup();
    await openSession();

    expect(handle("Resize the sidebar").tabIndex).toBe(0);
    expect(handle("Resize the inspector").tabIndex).toBe(-1);

    await user.click(toggle("Inspector"));
    await user.click(toggle("Sidebar"));
    await waitFor(() => {
      expect(handle("Resize the inspector").tabIndex).toBe(0);
    });
    expect(handle("Resize the sidebar").tabIndex).toBe(-1);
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
    await openSession({ showStatusBar: false });
    expect(screen.queryByRole("contentinfo")).toBeNull();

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

    it("show the inspector over the session view, with its Close button, at 200% zoom (#398)", async () => {
      const user = userEvent.setup();
      await openSession({ zoom: 200 });
      await waitFor(() => {
        expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("2");
      });

      await user.keyboard("{Control>}j{/Control}");
      const covering = await screen.findByRole("complementary", { name: "Inspector" });
      await animationsDone(document.body);
      expect(pastEdge(covering)).toEqual([]);
      expect(covering.getBoundingClientRect().right).toBeLessThanOrEqual(innerWidth);

      await user.click(within(covering).getByRole("button", { name: "Close the inspector" }));
      await waitFor(() => {
        expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
      });
      expect(screen.getByRole("main")).toBeVisible();
    });

    it.each(["/", "/settings/general", "/plugins/installed", "/claude/memory"])(
      "keep every sidebar icon its size at twice the zoom, on %s (#400)",
      async (route) => {
        renderApp([route], 0, settingsWith({ appearance: { zoom: 200 } }));
        await screen.findByRole("main");
        await waitFor(() => {
          expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("2");
        });

        const icons = [...(sidebar()?.querySelectorAll("svg") ?? [])].map((icon) => ({
          beside: icon.parentElement?.textContent,
          width: width(icon),
        }));
        expect(icons.length).toBeGreaterThan(0);
        expect(icons.filter((icon) => icon.width !== 32)).toEqual([]);
      },
    );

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
      expect(pastEdge(strip)).toEqual([]);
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

    it.each(["/", "/settings/general", "/plugins/installed", "/claude/memory"])(
      "end a sidebar row's name in an ellipsis where it does not fit, at twice the zoom, on %s (#408)",
      async (route) => {
        renderApp([route], 0, settingsWith({ appearance: { zoom: 200 } }));
        await screen.findByRole("main");
        await waitFor(() => {
          expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("2");
        });

        const rows = [...(sidebar()?.querySelectorAll<HTMLElement>("a, button") ?? [])];
        expect(rows.length).toBeGreaterThan(1);
        const spilling = rows.filter((row) => row.scrollWidth > row.clientWidth);
        expect(spilling.map((row) => row.textContent)).toEqual([]);
      },
    );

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
