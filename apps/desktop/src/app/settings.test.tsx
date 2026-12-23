import { createMemoryHistory } from "@tanstack/react-router";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { cdp, page } from "vitest/browser";
import { z } from "zod";

import { noSessions } from "@/ipc/queries";
import type { AppError, Settings, SystemPreferences } from "@/ipc/bindings";
import { animationsDone } from "@/test/animations";
import { motionByTheFrame } from "@/test/motionByTheFrame";
import { mouse } from "@/test/mouse";
import { settingsWith } from "@/test/settings";
import { boxOf, mark, markUntilOn } from "@/test/slidingMark";
import { sizeWindow } from "@/test/windowSize";

import { App } from "./App";

import { expectNoAccessibilityViolations } from "@/test/axe";

import "@/styles/global.css";

const settingsForTheme = (theme: Settings["appearance"]["theme"]) =>
  settingsWith({ appearance: { theme } });

const invalidNotice: AppError = {
  code: "ARD-SET-002",
  messageKey: "errors.ARD-SET-002",
  details: "the file is not valid JSON",
};

function startApp({
  theme = "system",
  notice = null,
  settings = settingsForTheme(theme),
  savedAs = settings,
  save = () => savedAs,
  system = { textScalePercent: 100, locale: "en-US", numberLocale: "en-US" },
}: {
  theme?: Settings["appearance"]["theme"];
  notice?: AppError | null;
  settings?: Settings;
  /** What saving a change answers with. */
  savedAs?: Settings;
  /** What saving a change answers with, when that depends on what is saved. */
  save?: (payload: unknown) => Settings;
  /** What Windows says about the text size and the regional format. */
  system?: SystemPreferences;
} = {}) {
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  mockIPC(
    (command, payload) => {
      if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
      if (command === "list_sessions") return noSessions;
      if (command === "get_settings") return settings;
      if (command === "change_setting") return save(payload);
      if (command === "take_settings_notice") return notice;
      if (command === "get_system_preferences") return system;
      return null;
    },
    { shouldMockEvents: true },
  );
}

const root = document.documentElement;

afterEach(() => {
  // Toasts live in a global store, so one test's notice would otherwise show up in the next.
  toast.dismiss();
  Reflect.deleteProperty(globalThis, "isTauri");
  root.classList.remove("dark", "light", "black");
  root.removeAttribute("style");
  root.removeAttribute("data-motion");
  root.removeAttribute("data-corner-radius");
});

function renderApp(path = "/") {
  return render(<App history={createMemoryHistory({ initialEntries: [path] })} />);
}

describe("the theme setting", () => {
  it("is applied to the whole app", async () => {
    startApp({ theme: "dark" });

    renderApp();

    await waitFor(() => {
      expect(root).toHaveClass("dark");
    });
  });

  it("is black all over in Black (#406)", async () => {
    startApp({ theme: "black" });

    renderApp();

    await waitFor(() => {
      expect(root).toHaveClass("dark", "black");
    });
    expect(getComputedStyle(root).backgroundColor).toBe("oklch(0 0 0)");
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
    expect(getComputedStyle(sidebar).backgroundColor).toBe("oklch(0 0 0)");
  });

  it("changes the theme as soon as the setting changes, without a restart", async () => {
    startApp({ theme: "light" });
    renderApp();
    await waitFor(() => {
      expect(root).toHaveClass("light");
    });

    await emit("settings-changed", { settings: settingsForTheme("dark"), notice: null });

    await waitFor(() => {
      expect(root).toHaveClass("dark");
    });
    expect(root).not.toHaveClass("light");
  });

  it("comes back when the design system's preview theme is left", async () => {
    startApp({ theme: "light" });
    const user = userEvent.setup();
    render(
      <App
        history={createMemoryHistory({
          initialEntries: ["/dev/design-system?theme=dark", "/"],
          initialIndex: 1,
        })}
      />,
    );
    await screen.findByRole("heading", { name: "What should the Demo agent work on?" });
    await waitFor(() => {
      expect(root).toHaveClass("light");
    });
    await user.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("heading", { name: "Design system" });
    expect(root).toHaveClass("dark");

    await user.click(screen.getByRole("button", { name: "Forward" }));

    await screen.findByRole("heading", { name: "What should the Demo agent work on?" });
    expect(root).toHaveClass("light");
    expect(root).not.toHaveClass("dark");
  });
});

describe("a settings file that could not be used", () => {
  it("shows a quiet notice with the error code when the app starts", async () => {
    startApp({ notice: invalidNotice });

    renderApp();

    await waitFor(() => {
      expect(screen.getByText(/ARD-SET-002/)).toBeVisible();
    });
    expect(
      screen.getByText("The settings file was not valid, so the default settings are in use."),
    ).toBeVisible();
  });

  it("shows the same notice when the file breaks while the app runs", async () => {
    startApp();
    renderApp();
    await screen.findByRole("main");

    await emit("settings-changed", { settings: settingsForTheme("system"), notice: invalidNotice });

    await waitFor(() => {
      expect(screen.getByText(/ARD-SET-002/)).toBeVisible();
    });
  });

  it("shows nothing when the file was fine", async () => {
    startApp();
    renderApp();
    await screen.findByRole("main");

    expect(screen.queryByText(/ARD-SET-002/)).toBeNull();
  });
});

describe("the Settings page", () => {
  it("lists every tab, and marks the one that is open", async () => {
    startApp();
    renderApp("/settings/appearance");
    await screen.findByRole("heading", { level: 1, name: "Appearance" });
    const tabs = screen.getByRole("navigation", { name: "Settings sections" });

    const links = Array.from(tabs.querySelectorAll("a")).map((link) => link.textContent);
    expect(links).toEqual([
      "General",
      "Appearance",
      "Keyboard",
      "Notifications",
      "Agents",
      "Git",
      "Advanced",
      "About",
    ]);
    expect(screen.getByRole("link", { name: "Appearance" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "General" })).not.toHaveAttribute("aria-current");
  });

  it("shows the tabs in the sidebar, in place of the projects, so there is one sidebar", async () => {
    startApp();
    renderApp("/settings/general");
    await screen.findByRole("heading", { level: 1, name: "General" });
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });

    expect(within(sidebar).getByRole("navigation", { name: "Settings sections" })).toBeVisible();
    expect(within(sidebar).getByRole("searchbox", { name: "Search settings" })).toBeVisible();
    expect(within(sidebar).queryByRole("button", { name: "New session" })).toBeNull();
    expect(screen.getAllByRole("navigation", { name: "Settings sections" })).toHaveLength(1);
  });

  it("goes back to the last page outside Settings, past every tab that was opened", async () => {
    startApp();
    const user = userEvent.setup();
    renderApp("/");
    await screen.findByRole("heading", { name: "What should the Demo agent work on?" });
    await user.click(screen.getByRole("link", { name: "Settings" }));
    await screen.findByRole("heading", { level: 1, name: "General" });
    await user.click(screen.getByRole("link", { name: "Appearance" }));
    await screen.findByRole("heading", { level: 1, name: "Appearance" });

    await user.click(screen.getByRole("link", { name: "Back" }));

    expect(
      await screen.findByRole("heading", { name: "What should the Demo agent work on?" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "New session" })).toBeVisible();
  });

  it("scrolls the settings by themselves, and the tabs stay where they are", async () => {
    startApp();
    await page.viewport(1280, 400);
    renderApp("/settings/appearance");
    const title = await screen.findByRole("heading", { level: 1, name: "Appearance" });
    const tab = screen.getByRole("link", { name: "Keyboard" });
    const before = tab.getBoundingClientRect().top;
    const scroller = title.closest("main");
    if (!scroller) throw new Error("the settings page is not in a main region");

    scroller.scrollTop = 200;

    await waitFor(() => {
      expect(scroller.scrollTop).toBeGreaterThan(0);
    });
    expect(tab.getBoundingClientRect().top).toBe(before);
    await page.viewport(1280, 800);
  });

  it("keeps the room of the scrollbar on a tab too short to scroll, so the column stays put", async () => {
    startApp();
    renderApp("/settings/notifications");
    const title = await screen.findByRole("heading", { level: 1, name: "Notifications" });
    const scroller = title.closest("main");
    if (!scroller) throw new Error("the settings page is not in a main region");

    // The test browser hides its scrollbars, so the room kept for one is checked instead of measured.
    expect(scroller.scrollHeight).toBe(scroller.clientHeight);
    expect(getComputedStyle(scroller).scrollbarGutter).toBe("stable");
  });

  it.each(["appearance", "keyboard", "advanced", "about"])(
    "fits the %s tab in the smallest window at double zoom, without scrolling sideways",
    async (tab) => {
      startApp({ settings: settingsWith({ appearance: { zoom: 200, followTextSize: false } }) });
      await page.viewport(500, 560);
      renderApp(`/settings/${tab}`);
      const title = await screen.findByRole("heading", { level: 1 });
      const scroller = title.closest("main");
      if (!scroller) throw new Error("the settings page is not in a main region");

      await waitFor(() => {
        expect(root.style.getPropertyValue("--zoom")).toBe("2");
      });
      expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
      await page.viewport(1280, 800);
    },
  );

  it("moves between tabs", async () => {
    startApp();
    renderApp("/settings/general");
    await screen.findByRole("heading", { level: 1, name: "General" });

    screen.getByRole("link", { name: "Advanced" }).click();

    expect(await screen.findByRole("heading", { level: 1, name: "Advanced" })).toBeVisible();
  });

  it("has the theme control on the Appearance tab", async () => {
    startApp();
    renderApp("/settings/appearance");

    expect(await screen.findByRole("radiogroup", { name: "Theme" })).toBeVisible();
  });
});

const property = (name: string) => root.style.getPropertyValue(name);

describe("the appearance settings", () => {
  it("scale the whole window with the zoom, live", async () => {
    startApp({ settings: settingsWith({ appearance: { zoom: 150 } }) });
    renderApp();

    await waitFor(() => {
      expect(property("--zoom")).toBe("1.5");
    });
    // Every size is in rem, so the root size is what the zoom changes: 16px times 1.5.
    expect(getComputedStyle(root).fontSize).toBe("24px");

    await emit("settings-changed", {
      settings: settingsWith({ appearance: { zoom: 80 } }),
      notice: null,
    });

    await waitFor(() => {
      expect(getComputedStyle(root).fontSize).toBe("12.8px");
    });
  });

  it("round the corners of the whole app as the Corner radius setting says, as it is chosen (#407)", async () => {
    const user = userEvent.setup();
    startApp({
      settings: settingsWith({ appearance: { cornerRadius: "large" } }),
      savedAs: settingsWith({ appearance: { cornerRadius: "none" } }),
    });
    renderApp("/settings/appearance");
    const list = await screen.findByRole("list", { name: "Theme" });
    const corner = () => getComputedStyle(list).borderTopLeftRadius;
    await waitFor(() => {
      expect(corner()).toBe("12px");
    });

    await user.click(
      within(screen.getByRole("radiogroup", { name: "Corner radius" })).getByRole("radio", {
        name: "None",
      }),
    );

    await waitFor(() => {
      expect(corner()).toBe("0px");
    });
  });

  it("show text at 100% zoom as the type scale says: 13px for the interface, 12px for small text", async () => {
    startApp();
    renderApp("/settings/appearance");
    await screen.findByRole("heading", { level: 1, name: "Appearance" });

    expect(getComputedStyle(root).fontSize).toBe("16px");
    expect(getComputedStyle(document.body).fontSize).toBe("13px");
    const description = screen.getByText(/Light or dark, or the same as the system/);
    expect(getComputedStyle(description).fontSize).toBe("12px");
  });

  it("size code by the code font size, in rem so the zoom applies to it too", async () => {
    startApp({ settings: settingsWith({ appearance: { codeFontSize: 16, zoom: 125 } }) });
    renderApp("/settings/appearance");
    const code = await screen.findByText(/items.filter/);

    await waitFor(() => {
      expect(property("--code-font-size")).toBe("1rem");
    });
    // 16px at 125% zoom.
    expect(getComputedStyle(code).fontSize).toBe("20px");
  });

  it("turn code ligatures on and off", async () => {
    startApp({ settings: settingsWith({ appearance: { codeLigatures: true } }) });
    renderApp("/settings/appearance");
    const code = await screen.findByText(/items.filter/);

    await waitFor(() => {
      expect(getComputedStyle(code).fontVariantLigatures).toBe("normal");
    });

    await emit("settings-changed", {
      settings: settingsWith({ appearance: { codeLigatures: false } }),
      notice: null,
    });

    await waitFor(() => {
      expect(getComputedStyle(code).fontVariantLigatures).toBe("none");
    });
  });

  it("reduce motion when the setting says so, and only then", async () => {
    startApp({ settings: settingsWith({ appearance: { reduceMotion: "on" } }) });
    renderApp();
    await waitFor(() => {
      expect(root.dataset["motion"]).toBe("reduce");
    });
    // Animations and transitions end at once.
    const style = getComputedStyle(await screen.findByRole("main"));
    expect(Number.parseFloat(style.transitionDuration)).toBeLessThan(0.001);

    await emit("settings-changed", {
      settings: settingsWith({ appearance: { reduceMotion: "off" } }),
      notice: null,
    });

    await waitFor(() => {
      expect(root.dataset["motion"]).toBe("full");
    });
  });

  it("hide and show the status bar", async () => {
    startApp({ settings: settingsWith({ appearance: { showStatusBar: false } }) });
    renderApp();
    await screen.findByRole("main");

    expect(screen.queryByRole("contentinfo")).toBeNull();

    await emit("settings-changed", { settings: settingsWith(), notice: null });

    expect(await screen.findByRole("contentinfo")).toBeVisible();
  });
});

const emulateSystemMotion = (value: "reduce" | "no-preference") =>
  cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });

/** Makes the system ask for less motion, or for none less, until the test ends. */
async function systemAsksForLessMotion(less: boolean) {
  // Every test starts with "no-preference", from Playwright. Taking this one's away instead of giving
  // that back would leave the machine's own to the files after it, and GitHub's Windows asks for less.
  // Registered first, so a test that runs into its limit waiting for the browser gives it back too.
  onTestFinished(async () => {
    await emulateSystemMotion("no-preference");
  });
  await emulateSystemMotion(less ? "reduce" : "no-preference");
}

type ReduceMotion = Settings["appearance"]["reduceMotion"];
const motionChange = z.object({
  change: z.object({
    appearanceReduceMotion: z.enum(["system", "on", "off"]).optional(),
    appearanceCornerRadius: z.enum(["none", "small", "default", "large"]).optional(),
  }),
});

/** Appearance with Reduce motion as it was set before, saving a choice as Rust does. */
async function openMotion(reduceMotion: ReduceMotion) {
  let settings = settingsWith({ appearance: { reduceMotion } });
  startApp({
    settings,
    save: (payload) => {
      const { change } = motionChange.parse(payload);
      settings = settingsWith({
        appearance: {
          reduceMotion: change.appearanceReduceMotion ?? settings.appearance.reduceMotion,
          cornerRadius: change.appearanceCornerRadius ?? settings.appearance.cornerRadius,
        },
      });
      return settings;
    },
  });
  renderApp("/settings/appearance");
  await screen.findByRole("radiogroup", { name: "Reduce motion" });
  await waitFor(() => {
    expect(root.dataset["motion"]).toBe(
      reduceMotion === "on" || (reduceMotion === "system" && systemReduces()) ? "reduce" : "full",
    );
  });
  await animationsDone(document.body);
  motionByTheFrame();
}

const systemReduces = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Chooses an option of a setting, and answers with where its mark was drawn between the two. */
async function markOnItsWay(setting: string, name: string) {
  const group = screen.getByRole("radiogroup", { name: setting });
  const option = within(group).getByRole("radio", { name });
  const before = mark(group);
  // Watched from before the click, whose answer can come after the first frames of the slide.
  const drawn = markUntilOn(() => option, group);
  await userEvent.click(option);
  const lefts = (await drawn).map(({ left }) => left);
  const there = boxOf(option);
  expect(mark(group).left, `the mark is on ${name}`).toBeCloseTo(there.left, 1);
  return lefts
    .filter((left) => left > Math.min(before.left, there.left) + 1)
    .filter((left) => left < Math.max(before.left, there.left) - 1);
}

describe("the mark of Reduce motion (#433)", () => {
  it.each([
    { from: "off", to: "Reduce", system: false },
    { from: "off", to: "Same as the system", system: true },
    { from: "on", to: "Do not reduce", system: false },
    { from: "system", to: "Do not reduce", system: true },
  ] as const)(
    "slides to $to, from $from, when the system asks for less motion: $system",
    async ({ from, to, system }) => {
      await systemAsksForLessMotion(system);
      await openMotion(from);

      const between = await markOnItsWay("Reduce motion", to);

      expect(between.length, "frames on its way").toBeGreaterThan(5);
      expect(root.dataset["motion"]).toBe(to === "Do not reduce" ? "full" : "reduce");
    },
  );

  it("is the last to move: the choice made next is there at once", async () => {
    await systemAsksForLessMotion(true);
    await openMotion("off");
    await markOnItsWay("Reduce motion", "Reduce");

    expect(await markOnItsWay("Corner radius", "Large")).toEqual([]);
    expect(await markOnItsWay("Reduce motion", "Same as the system")).toEqual([]);
  });

  it("is there at once when the system came to ask for less motion", async () => {
    await systemAsksForLessMotion(false);
    await openMotion("system");

    await systemAsksForLessMotion(true);

    await waitFor(() => {
      expect(root.dataset["motion"]).toBe("reduce");
    });
    expect(await markOnItsWay("Corner radius", "Large")).toEqual([]);
  });
});

describe("a setting chosen in Settings", () => {
  // Drawn a moment apart, a slow machine or WebKitGTK shows a frame between the two (#433).
  it("shows its choice and what it changes in one step", async () => {
    await openMotion("off");
    const none = within(screen.getByRole("radiogroup", { name: "Corner radius" })).getByRole(
      "radio",
      { name: "None" },
    );
    const cornersThen = new Promise<string | undefined>((resolve) => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        resolve(root.dataset["cornerRadius"]);
      });
      observer.observe(none, { attributeFilter: ["aria-checked"] });
    });

    await userEvent.click(none);

    expect(await cornersThen).toBe("none");
  });
});

/** The zoom the Zoom slider says, and where its thumb is drawn. */
function zoomSlider() {
  const input = screen.getByRole("slider", { name: "Zoom" });
  const thumb = input.closest("[data-slot=slider-thumb]");
  if (!thumb) throw new Error("the slider has no thumb");
  return { zoom: Number(input.getAttribute("aria-valuenow")), box: thumb.getBoundingClientRect() };
}

const zoomChange = z.object({ change: z.object({ appearanceZoom: z.number() }) });

/** Appearance in a wide window at 100%, saving the zoom as Rust does: answers with what it has saved. */
async function openAppearance() {
  const saved: number[] = [];
  startApp({
    save: (payload) => {
      const zoom = zoomChange.parse(payload).change.appearanceZoom;
      saved.push(zoom);
      return settingsWith({ appearance: { zoom } });
    },
  });
  await sizeWindow(1920, 1080);
  onTestFinished(() => sizeWindow(1280, 800));
  renderApp("/settings/appearance");
  await screen.findByRole("slider", { name: "Zoom" });
  await waitFor(() => {
    expect(property("--zoom")).toBe("1");
  });
  await animationsDone(document.body);
  return saved;
}

/** Presses the slider's thumb: answers with how to drag it, how to let it go, and what is saved. */
async function takeHoldOfTheThumb() {
  const saved = await openAppearance();
  const { box } = zoomSlider();
  const start = { x: Math.round(box.left + box.width / 2), y: box.top + box.height / 2 };
  const pointer = mouse();
  await pointer.move(start.x, start.y);
  await pointer.press();
  /** Moves the pointer `by` pixels from where it took hold, and answers with what is there then. */
  const dragTo = async (by: number) => {
    await pointer.move(start.x + by, start.y);
    return { by, x: start.x + by, ...zoomSlider() };
  };
  return { dragTo, letGo: pointer.release, saved };
}

describe("the Zoom slider (#431)", () => {
  it("follows a drag: it never turns back, and the thumb stays under the pointer", async () => {
    const { dragTo } = await takeHoldOfTheThumb();

    const steps = [];
    // oxlint-disable-next-line no-await-in-loop -- one pixel after the other
    for (let by = 1; by <= 40; by += 1) steps.push(await dragTo(by));

    const zooms = steps.map(({ zoom }) => zoom);
    expect(zooms).toEqual(zooms.toSorted((a, b) => a - b));
    expect(zooms.at(-1)).toBeGreaterThan(100);
    expect(steps.filter(({ x, box }) => x < box.left || x > box.right)).toEqual([]);
  });

  it("changes by one step at most when the pointer goes back and forth by a pixel", async () => {
    const { dragTo } = await takeHoldOfTheThumb();
    // oxlint-disable-next-line no-await-in-loop -- one pixel after the other
    for (let by = 1; by <= 6; by += 1) await dragTo(by);

    const zooms = [];
    for (const by of [7, 8, 7, 8, 7, 8, 7, 8]) {
      // oxlint-disable-next-line no-await-in-loop -- one pixel after the other
      zooms.push((await dragTo(by)).zoom);
    }

    expect(Math.max(...zooms) - Math.min(...zooms)).toBeLessThanOrEqual(5);
  });

  it("is saved, and drawn, as it is shown when the thumb is let go", async () => {
    const { dragTo, letGo, saved } = await takeHoldOfTheThumb();
    await dragTo(10);
    const { zoom } = await dragTo(30);
    expect(saved).toEqual([]);

    await letGo();

    expect(saved).toEqual([zoom]);
    expect(zoomSlider().zoom).toBe(zoom);
    expect(property("--zoom")).toBe(String(zoom / 100));
  });

  it("zooms at once at each press of a key", async () => {
    const user = userEvent.setup();
    await openAppearance();
    screen.getByRole("slider", { name: "Zoom" }).focus();

    await user.keyboard("{ArrowRight}");
    await waitFor(() => {
      expect(property("--zoom")).toBe("1.05");
    });
    await user.keyboard("{PageUp}");
    await waitFor(() => {
      expect(property("--zoom")).toBe("1.55");
    });
  });
});

async function search(text: string) {
  const user = userEvent.setup();
  renderApp("/settings/general");
  await screen.findByRole("heading", { level: 1, name: "General" });
  await user.type(screen.getByRole("searchbox", { name: "Search settings" }), text);
  return user;
}

/** The names of the settings the search found. */
const foundSettings = async () =>
  within(await screen.findByRole("list", { name: "Search results" }))
    .getAllByRole("heading", { level: 2 })
    .map((h) => h.textContent);

describe("searching the settings", () => {
  it("finds a setting by its name, on any tab", async () => {
    startApp();

    await search("zoom");

    const results = await screen.findByRole("list", { name: "Search results" });
    expect(
      within(results)
        .getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(["Zoom"]);
    expect(within(results).getByRole("slider", { name: "Zoom" })).toBeVisible();
  });

  it("keeps a heading for the page, says how many settings match, and leaves the focus in the search (#327)", async () => {
    startApp();

    await search("system");

    expect(await screen.findByRole("heading", { level: 1, name: "Search results" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("4 settings match.");
    expect(screen.getByRole("searchbox", { name: "Search settings" })).toHaveFocus();
    await expectNoAccessibilityViolations(screen.getByRole("main"));
  });

  it("says one setting matches in the singular (#327)", async () => {
    startApp();

    await search("zoom");

    expect(await screen.findByRole("status")).toHaveTextContent("1 setting matches.");
  });

  it("finds a setting by a word in its description", async () => {
    startApp();

    await search("system");

    const results = await screen.findByRole("list", { name: "Search results" });
    expect(
      within(results)
        .getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(["Theme", "Follow the system text size", "Reduce motion", "Desktop notifications"]);
  });

  it("finds Smooth scrolling by either of its words", async () => {
    startApp();
    const user = await search("scroll");

    expect(await foundSettings()).toEqual(["Smooth scrolling"]);
    await user.clear(screen.getByRole("searchbox", { name: "Search settings" }));
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "smooth");
    expect(await foundSettings()).toEqual(["Smooth scrolling"]);
  });

  it("finds Keep awake while agents work by what it is called and by what it prevents (#423)", async () => {
    startApp();
    const user = await search("awake");

    expect(await foundSettings()).toEqual(["Keep awake while agents work"]);
    await user.clear(screen.getByRole("searchbox", { name: "Search settings" }));
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "sleep");
    expect(await foundSettings()).toEqual(["Keep awake while agents work"]);
  });

  it("says when nothing matches, and goes back to the tab when the search is cleared", async () => {
    startApp();
    const user = await search("qqqq");
    expect(await screen.findByRole("status")).toHaveTextContent("No setting matches.");
    expect(screen.getByRole("heading", { level: 1, name: "Search results" })).toBeVisible();

    await user.clear(screen.getByRole("searchbox", { name: "Search settings" }));

    expect(await screen.findByRole("heading", { level: 1, name: "General" })).toBeVisible();
  });

  it("lets a found setting be changed right there", async () => {
    const user = userEvent.setup();
    startApp({ savedAs: settingsWith({ general: { onStartup: "fresh" } }) });
    renderApp("/settings/general");
    await screen.findByRole("heading", { level: 1, name: "General" });
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "startup");

    await user.click(await screen.findByRole("radio", { name: "Start fresh" }));

    expect(screen.getByRole("radio", { name: "Start fresh" })).toBeChecked();
  });
});

describe("the Windows text size", () => {
  it("scales the whole window, on top of the zoom", async () => {
    startApp({
      settings: settingsWith({ appearance: { zoom: 150 } }),
      system: { textScalePercent: 125, locale: "en-US", numberLocale: "en-US" },
    });
    renderApp();

    await waitFor(() => {
      expect(property("--zoom")).toBe("1.875");
    });
    // 16px times 1.5 times 1.25.
    expect(getComputedStyle(root).fontSize).toBe("30px");
  });

  it("is left out when the setting says not to follow it", async () => {
    startApp({
      settings: settingsWith({ appearance: { followTextSize: false } }),
      system: { textScalePercent: 225, locale: "en-US", numberLocale: "en-US" },
    });
    renderApp();

    await waitFor(() => {
      expect(property("--zoom")).toBe("1");
    });
    expect(getComputedStyle(root).fontSize).toBe("16px");
  });

  it("changes live, when the person changes it in Windows", async () => {
    startApp();
    renderApp();
    await waitFor(() => {
      expect(getComputedStyle(root).fontSize).toBe("16px");
    });

    await emit("system-preferences-changed", {
      preferences: { textScalePercent: 150, locale: "en-US", numberLocale: "en-US" },
    });

    await waitFor(() => {
      expect(getComputedStyle(root).fontSize).toBe("24px");
    });
  });

  it("follows the setting too: turning it off brings the normal size back at once", async () => {
    startApp({ system: { textScalePercent: 150, locale: "en-US", numberLocale: "en-US" } });
    renderApp();
    await waitFor(() => {
      expect(getComputedStyle(root).fontSize).toBe("24px");
    });

    await emit("settings-changed", {
      settings: settingsWith({ appearance: { followTextSize: false } }),
      notice: null,
    });

    await waitFor(() => {
      expect(getComputedStyle(root).fontSize).toBe("16px");
    });
  });
});
