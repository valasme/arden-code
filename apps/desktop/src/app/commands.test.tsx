import { createMemoryHistory } from "@tanstack/react-router";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";
import { z } from "zod";

import { noSessions } from "@/ipc/queries";
import { commandDefinitions } from "@/features/commands/registry";
import { formatShortcut } from "@/features/commands/shortcuts";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone, expectFadesOutWithItsWords } from "@/test/animations";
import { openPalette } from "@/test/palette";
import { sessionNamed, startSessionsRust } from "@/test/sessions";
import { settingsWith } from "@/test/settings";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { followFocusSource } from "@/test/outline";
import { betweenPixelsAt } from "@/test/wholePixels";

import { App } from "./App";

import "@/styles/global.css";

/** The settings the app starts with; a test sets it before drawing the app. */
let startingSettings = settingsWith();

function renderApp(entries = ["/"], initialIndex = entries.length - 1) {
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  const calls: { command: string; payload: unknown }[] = [];
  mockIPC(
    (command, payload) => {
      calls.push({ command, payload });
      if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
      if (command === "list_sessions") return noSessions;
      if (command === "get_settings") return startingSettings;
      if (command === "change_setting") {
        const { change } = z
          .object({
            change: z.union([
              z.object({ appearanceZoom: z.number() }),
              z.object({ appearanceShowStatusBar: z.boolean() }),
            ]),
          })
          .parse(payload);
        return "appearanceZoom" in change
          ? settingsWith({ appearance: { zoom: change.appearanceZoom } })
          : settingsWith({ appearance: { showStatusBar: change.appearanceShowStatusBar } });
      }
      if (command === "plugin:window|is_fullscreen") return false;
      return null;
    },
    { shouldMockEvents: true },
  );
  render(<App history={createMemoryHistory({ initialEntries: entries, initialIndex })} />);
  return calls;
}

/** The app with a session open, for the commands that need one. */
async function openSession(options: Parameters<typeof startSessionsRust>[0] = {}) {
  startSessionsRust({ sessions: [sessionNamed("session-1", "Fix the build")], ...options });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("main");
}

beforeEach(async () => {
  startingSettings = settingsWith();
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

/** Types a key on a keyboard whose layout produced `key` from the physical key `code`. */
function pressOnLayout(
  key: string,
  code: string,
  modifiers: { ctrlKey?: boolean; altKey?: boolean },
) {
  const event = new KeyboardEvent("keydown", {
    key,
    code,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  window.dispatchEvent(event);
  return event;
}

const sidebar = () => screen.queryByRole("complementary", { name: "Sidebar" });

/** The palette's row that its search line says it is on, which is the one Enter runs. */
const currentRow = (search: HTMLElement) => {
  // oxlint-disable-next-line unicorn/prefer-query-selector -- an id made by a library, not a selector
  return document.getElementById(search.getAttribute("aria-activedescendant") ?? "");
};

describe("the command palette", () => {
  it.each(["{Control>}k{/Control}", "{Control>}{Shift>}p{/Shift}{/Control}"])(
    "opens with %s",
    async (keys) => {
      const user = userEvent.setup();
      renderApp();
      await screen.findByRole("main");

      await user.keyboard(keys);

      const dialog = await screen.findByRole("dialog", { name: "Command palette" });
      await animationsDone(dialog);
      expect(dialog).toBeVisible();
      expect(screen.getByRole("combobox")).toHaveFocus();
    },
  );

  it("opens from the search field in the title bar", async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByRole("button", { name: /^Search or run a command/ }));

    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await animationsDone(dialog);
    expect(dialog).toBeVisible();
  });

  it("lists the commands in their groups, with their shortcuts drawn as keys", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });

    await animationsDone(palette);

    const session = within(palette).getByRole("group", { name: "Session" });
    expect(within(session).getByRole("option", { name: /New session/ })).toBeVisible();
    const goTo = within(palette).getByRole("group", { name: "Go to" });
    expect(within(goTo).getByRole("option", { name: /Settings/ })).toBeVisible();
    const view = within(palette).getByRole("group", { name: "View" });
    const toggle = within(view).getByRole("option", { name: /Toggle sidebar/ });
    expect(toggle.querySelector("kbd")).toHaveTextContent("Ctrl+B");
  });

  it("says along the bottom which keys move, run and close", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });

    await animationsDone(palette);

    expect(within(palette).getByText("to move")).toBeVisible();
    expect(within(palette).getByText("to run")).toBeVisible();
    expect(within(palette).getByText("to close")).toBeVisible();
  });

  it("is wide, and sits high on the screen", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await animationsDone(palette);

    const box = palette.getBoundingClientRect();
    // The test window is 1280 × 800: 40rem wide, a fifth of the way down.
    expect(box.width).toBe(640);
    expect(box.top).toBe(160);
    expect(within(palette).getByRole("combobox").getBoundingClientRect().height).toBeGreaterThan(
      40,
    );
  });

  it("lists every command with its shortcut", async () => {
    const user = userEvent.setup();
    await openSession();
    await screen.findByRole("textbox", { name: "Message" });

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });

    for (const [label, shortcut] of [
      ["Command palette", "Ctrl+K"],
      ["New session", "Ctrl+N"],
      ["Settings", "Ctrl+,"],
      ["Toggle sidebar", "Ctrl+B"],
      ["Toggle inspector", "Ctrl+J"],
      ["Full screen", "F11"],
      ["Keyboard shortcuts", "Ctrl+/"],
      ["Focus the message box", "Ctrl+L"],
    ] as const) {
      const option = within(palette).getByRole("option", { name: new RegExp(label) });
      expect(option, label).toHaveTextContent(shortcut);
    }
  });

  it("leaves out a command that cannot run where it opened, such as focusing a message box on a page with none (#327)", async () => {
    const user = userEvent.setup();
    renderApp(["/settings/general"]);
    await screen.findByRole("heading", { level: 1, name: "General" });

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });

    expect(within(palette).getByRole("option", { name: /Toggle sidebar/ })).toBeInTheDocument();
    expect(within(palette).queryByRole("option", { name: /Focus the message box/ })).toBeNull();
  });

  it("filters as the person types, and runs the chosen command with Enter", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    expect(sidebar()).toBeVisible();

    await openPalette(user);
    await user.keyboard("side");
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Toggle sidebar");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(sidebar()).toBeNull();
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    });
  });

  it("rests on whole pixels, a fifth down the window, at any zoom and in any window (#437)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    const palette = await openPalette(user);
    const box = palette.getBoundingClientRect();
    expect(box.left).toBeCloseTo(innerWidth - box.right, 0);
    expect(box.top).toBeCloseTo(innerHeight * 0.2, 0);

    expect(await betweenPixelsAt(() => palette)).toEqual([]);
  });

  it("opens empty again after a command ran from it (#327)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await openPalette(user);
    await user.keyboard("side");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    });
    await user.keyboard("{Control>}k{/Control}");

    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    expect(within(palette).getByRole("combobox")).toHaveValue("");
    expect(within(palette).getByRole("option", { name: /New session/ })).toBeInTheDocument();
  });

  it("outlines its search line while the keyboard has the focus in it (#327)", async () => {
    followFocusSource();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await animationsDone(palette);

    const search = within(palette).getByRole("combobox");
    expect(search).toHaveFocus();
    const line = search.closest("[data-slot=command-input-wrapper]");
    expect(line).not.toBeNull();
    expect(getComputedStyle(line!).outlineStyle).toBe("solid");
  });

  it("fits the smallest window at the largest zoom, and the keyboard reaches its last row (#327)", async () => {
    startingSettings = settingsWith({ appearance: { zoom: 200 } });
    onTestFinished(() => {
      document.documentElement.style.removeProperty("--zoom");
    });
    await page.viewport(500, 560);
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue("--zoom")).not.toBe("");
    });

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await animationsDone(palette);

    const box = palette.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(500);
    expect(box.bottom).toBeLessThanOrEqual(560);
    expect(palette.scrollWidth).toBeLessThanOrEqual(palette.clientWidth);
    const list = within(palette).getByRole("listbox");
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);

    await user.keyboard("{End}");
    const options = within(palette).getAllByRole("option");
    const last = options.at(-1)!;
    expect(last).toHaveAttribute("aria-selected", "true");
    await waitFor(() => {
      const row = last.getBoundingClientRect();
      const shown = list.getBoundingClientRect();
      expect(row.top).toBeGreaterThanOrEqual(shown.top - 0.5);
      expect(row.bottom).toBeLessThanOrEqual(shown.bottom + 0.5);
    });
    await expectNoAccessibilityViolations(palette);
  });

  it("says so when nothing matches", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await openPalette(user);
    await user.keyboard("zzzzzz");

    expect(await screen.findByText("Nothing matches.")).toBeVisible();
  });

  it("tells a screen reader how many results there are, and which one Enter runs (#404)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    const palette = await openPalette(user);
    const search = within(palette).getByRole("combobox", {
      name: "Type a command or a session's name",
    });
    const results = within(palette).getByRole("status");
    expect(results).toHaveTextContent("");

    await user.keyboard("zoom");

    await waitFor(() => {
      expect(results).toHaveTextContent("3 results, first Zoom in");
    });
    expect(currentRow(search)).toHaveTextContent("Zoom in");
    expect(currentRow(search)).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowDown}");
    expect(currentRow(search)).toHaveTextContent("Zoom out");

    await user.keyboard(" in");
    await waitFor(() => {
      expect(results).toHaveTextContent("1 result: Zoom in");
    });
    expect(currentRow(search)).toHaveTextContent("Zoom in");
  });

  it("moves with the arrow keys, Home and End, and by group with Alt, and stops at the ends (#404)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    const palette = await openPalette(user);
    const search = within(palette).getByRole("combobox");
    const rows = within(palette).getAllByRole("option");
    const inGroup = (name: string) =>
      within(within(palette).getByRole("group", { name })).getAllByRole("option");
    await waitFor(() => {
      expect(currentRow(search)).toBe(rows[0]);
    });

    await user.keyboard("{ArrowUp}");
    expect(currentRow(search)).toBe(rows[0]);
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(currentRow(search)).toBe(inGroup("Go to")[0]);
    await user.keyboard("{ArrowDown}");
    expect(currentRow(search)).toBe(inGroup("Go to")[1]);
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(currentRow(search)).toBe(inGroup("Session")[0]);
    await user.keyboard("{End}");
    expect(currentRow(search)).toBe(rows.at(-1));
    await user.keyboard("{ArrowDown}");
    expect(currentRow(search)).toBe(rows.at(-1));
    await user.keyboard("{Home}");
    expect(currentRow(search)).toBe(rows[0]);
  });

  it("puts the best match first, whichever group it is in (#404)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    const palette = await openPalette(user);

    await user.keyboard("set");

    await waitFor(() => {
      expect(
        within(palette)
          .getAllByRole("option")
          .slice(0, 2)
          .map((row) => row.textContent),
      ).toEqual(["SettingsCtrl+,", "Reset zoomCtrl+0"]);
    });
  });

  it("fades out with what was found still in it (#404)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    const palette = await openPalette(user);
    await user.keyboard("zoom");
    await waitFor(() => {
      expect(within(palette).getAllByRole("option")).toHaveLength(3);
    });

    await expectFadesOutWithItsWords(user, palette);
  });

  it("runs nothing on the Enter that ends a word typed with an input method (#404)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    const palette = await openPalette(user);
    const search = within(palette).getByRole("combobox");
    await user.keyboard("side");
    await waitFor(() => {
      expect(within(palette).getAllByRole("option")).toHaveLength(1);
    });

    search.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(useLayoutStore.getState().sidebarOpen).toBe(true);
    expect(useOverlayStore.getState().paletteOpen).toBe(true);
  });

  it("closes with Escape", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    });
  });

  it("has no accessibility violations", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await animationsDone(palette);

    await expectNoAccessibilityViolations(palette);
  });
});

describe("the default shortcuts", () => {
  it("open the settings with Ctrl+,", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>},{/Control}");

    expect(await screen.findByRole("heading", { level: 1, name: "General" })).toBeVisible();
  });

  it("toggle the sidebar with Ctrl+B and the inspector with Ctrl+J", async () => {
    const user = userEvent.setup();
    await openSession();

    await user.keyboard("{Control>}b{/Control}");
    await waitFor(() => {
      expect(sidebar()).toBeNull();
    });
    await user.keyboard("{Control>}b{/Control}");
    await waitFor(() => {
      expect(sidebar()).toBeVisible();
    });

    await user.keyboard("{Control>}j{/Control}");
    expect(await screen.findByRole("complementary", { name: "Inspector" })).toBeVisible();
  });

  it("toggle full screen with F11", async () => {
    const user = userEvent.setup();
    const calls = renderApp();
    await screen.findByRole("main");

    await user.keyboard("{F11}");

    await waitFor(() => {
      expect(
        calls.find((call) => call.command === "plugin:window|set_fullscreen")?.payload,
      ).toMatchObject({
        value: true,
      });
    });
  });

  it("focus the message box with Ctrl+L, when there is one", async () => {
    const user = userEvent.setup();
    renderApp();
    await startWithNoFocus();

    await user.keyboard("{Control>}l{/Control}");

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  });

  it("go back and forward with Alt+Left and Alt+Right", async () => {
    const user = userEvent.setup();
    renderApp(["/", "/settings/general"]);
    await screen.findByRole("heading", { level: 1, name: "General" });

    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(
      await screen.findByRole("heading", { name: "What should the Demo agent work on?" }),
    ).toBeVisible();

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(await screen.findByRole("heading", { level: 1, name: "General" })).toBeVisible();
  });

  it("open a cheat sheet with Ctrl+/ that lists every shortcut", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}/{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    await animationsDone(sheet);

    for (const command of commandDefinitions) {
      for (const shortcut of command.shortcuts) {
        expect(sheet, `${command.id}: ${shortcut}`).toHaveTextContent(formatShortcut(shortcut));
      }
    }
    await expectNoAccessibilityViolations(sheet);
  });

  it("open a cheat sheet that rests on whole pixels, at any zoom and in any window (#437)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");
    await user.keyboard("{Control>}/{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    await animationsDone(sheet);

    expect(await betweenPixelsAt(() => sheet)).toEqual([]);
  });

  it("list the shortcuts in the command palette's groups", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}/{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });

    await animationsDone(sheet);

    const view = within(sheet).getByRole("table", { name: "View" });
    expect(within(view).getByRole("row", { name: /Toggle sidebar/ })).toHaveTextContent("Ctrl+B");
    const session = within(sheet).getByRole("table", { name: "Session" });
    expect(within(session).getByRole("row", { name: /New session/ })).toHaveTextContent("Ctrl+N");
    expect(within(sheet).getByRole("table", { name: "Go to" })).toBeVisible();
  });
});

describe("keyboard layouts", () => {
  it("run a shortcut by the key's position when the layout types a non-Latin letter", async () => {
    renderApp();
    await screen.findByRole("main");

    // On a Russian layout the key at the Latin B position types "и".
    const event = pressOnLayout("и", "KeyB", { ctrlKey: true });

    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(sidebar()).toBeNull();
    });
  });

  it("go by the typed letter on other Latin layouts", async () => {
    renderApp();
    await screen.findByRole("main");

    // On a Dvorak layout the key at the Latin V position types "b", which is Ctrl+B.
    pressOnLayout("b", "KeyV", { ctrlKey: true });
    await waitFor(() => {
      expect(sidebar()).toBeNull();
    });
  });

  it("leave AltGr alone, since it types characters", async () => {
    renderApp();
    await screen.findByRole("main");

    // Windows reports AltGr as Ctrl and Alt together.
    const event = pressOnLayout("b", "KeyB", { ctrlKey: true, altKey: true });

    expect(event.defaultPrevented).toBe(false);
    expect(sidebar()).toBeVisible();
  });
});

describe("tooltips", () => {
  it("show a command's shortcut", async () => {
    const user = userEvent.setup();
    renderApp(["/", "/settings/general"]);
    await screen.findByRole("heading", { level: 1, name: "General" });

    await user.hover(screen.getByRole("button", { name: "Back" }));

    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("Back");
    expect(tooltip).toHaveTextContent("Alt+←");
  });

  it("show the shortcut of the sidebar button", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.hover(screen.getByRole("button", { name: "Sidebar" }));

    expect(await screen.findByRole("tooltip")).toHaveTextContent("Ctrl+B");
  });
});

const zoomChanges = (calls: { command: string; payload: unknown }[]) =>
  calls.filter((call) => call.command === "change_setting").map((call) => call.payload);

describe("the zoom shortcuts", () => {
  it("zoom in with Ctrl+= and Ctrl and the plus sign, and the page follows", async () => {
    const user = userEvent.setup();
    const calls = renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}={/Control}");
    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("1.1");
    });
    await user.keyboard("{Control>}{Shift>}+{/Shift}{/Control}");

    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("1.25");
    });
    expect(zoomChanges(calls)).toEqual([
      { change: { appearanceZoom: 110 } },
      { change: { appearanceZoom: 125 } },
    ]);
    // Everything is sized in rem, so the root size is what scales the whole window.
    expect(getComputedStyle(document.documentElement).fontSize).toBe("20px");
  });

  it("zoom out with Ctrl+-", async () => {
    const user = userEvent.setup();
    const calls = renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}-{/Control}");

    await waitFor(() => {
      expect(zoomChanges(calls)).toEqual([{ change: { appearanceZoom: 90 } }]);
    });
  });

  it("goes back to 100% with Ctrl+0", async () => {
    startingSettings = settingsWith({ appearance: { zoom: 150 } });
    const user = userEvent.setup();
    const calls = renderApp();
    await screen.findByRole("main");
    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("1.5");
    });

    await user.keyboard("{Control>}0{/Control}");

    await waitFor(() => {
      expect(zoomChanges(calls)).toEqual([{ change: { appearanceZoom: 100 } }]);
    });
    expect(document.documentElement.style.getPropertyValue("--zoom")).toBe("1");
  });

  it("are in the command palette with their shortcuts", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });

    expect(within(palette).getByRole("option", { name: /Zoom in/ })).toHaveTextContent("Ctrl+=");
    expect(within(palette).getByRole("option", { name: /Zoom out/ })).toHaveTextContent("Ctrl+-");
    expect(within(palette).getByRole("option", { name: /Reset zoom/ })).toHaveTextContent("Ctrl+0");
  });
});

describe("Toggle status bar", () => {
  it("hides the status bar from the command palette, and brings it back", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("contentinfo");

    await openPalette(user);
    await user.keyboard("status bar");
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Toggle status bar");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("contentinfo")).toBeNull();
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    });

    await openPalette(user);
    await user.keyboard("status bar");
    expect(await screen.findByRole("option", { name: /Toggle status bar/ })).toBeVisible();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("contentinfo")).toBeVisible();
  });
});

const custom = () =>
  settingsWith({
    keyboard: { shortcuts: { "palette.open": ["Ctrl+Shift+O"], "sidebar.toggle": [] } },
  });

describe("shortcuts a person changed", () => {
  it("work in place of the defaults", async () => {
    startingSettings = custom();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}k{/Control}");
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    await user.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");

    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await animationsDone(palette);
    expect(palette).toBeVisible();
  });

  it("leave a command without a shortcut when it was emptied", async () => {
    startingSettings = custom();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}b{/Control}");

    expect(sidebar()).toBeVisible();
  });

  it("show in the command palette, the cheat sheet and the tooltips", async () => {
    startingSettings = custom();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    expect(within(palette).getByRole("option", { name: /Command palette/ })).toHaveTextContent(
      "Ctrl+Shift+O",
    );
    expect(within(palette).getByRole("option", { name: /Toggle sidebar/ }).textContent).not.toMatch(
      /Ctrl/,
    );
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    await user.hover(await screen.findByRole("button", { name: "Sidebar" }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).not.toHaveTextContent("Ctrl+B");

    await user.keyboard("{Control>}/{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByRole("row", { name: /Command palette/ })).toHaveTextContent(
      "Ctrl+Shift+O",
    );
    expect(within(sheet).getByRole("row", { name: /Command palette/ })).not.toHaveTextContent(
      "Ctrl+K",
    );
  });
});

const areaWithFocus = () =>
  document.activeElement?.closest("[data-area]")?.getAttribute("data-area") ?? "none";

/** The welcome state puts the focus in its message box; these tests start with it nowhere. */
async function startWithNoFocus() {
  await screen.findByRole("textbox", { name: "Message" });
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

describe("F6 and Shift+F6", () => {
  it("move the focus through the title bar, sidebar, session view and status bar, and around again", async () => {
    const user = userEvent.setup();
    renderApp();
    await startWithNoFocus();
    expect(areaWithFocus()).toBe("none");

    const seen: string[] = [];
    for (let press = 0; press < 5; press += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each press depends on the one before
      await user.keyboard("{F6}");
      seen.push(areaWithFocus());
    }

    expect(seen).toEqual(["titlebar", "sidebar", "session", "statusbar", "titlebar"]);
  });

  it("go the other way with Shift", async () => {
    const user = userEvent.setup();
    renderApp();
    await startWithNoFocus();

    await user.keyboard("{Shift>}{F6}{/Shift}");
    expect(areaWithFocus()).toBe("statusbar");
    await user.keyboard("{Shift>}{F6}{/Shift}");
    expect(areaWithFocus()).toBe("session");
    await user.keyboard("{Shift>}{F6}{/Shift}");
    expect(areaWithFocus()).toBe("sidebar");
  });

  it("include the inspector once it is open, and leave out a sidebar that is hidden", async () => {
    useLayoutStore.getState().show("inspector", true);
    useLayoutStore.getState().show("sidebar", false);
    const user = userEvent.setup();
    await openSession();
    expect(screen.getByRole("complementary", { name: "Inspector" })).toBeVisible();
    await startWithNoFocus();

    const seen: string[] = [];
    for (let press = 0; press < 5; press += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each press depends on the one before
      await user.keyboard("{F6}");
      seen.push(areaWithFocus());
    }

    expect(seen).toEqual(["titlebar", "session", "messagebox", "inspector", "statusbar"]);
  });

  it("put the focus on an area that has nothing to press, so the keyboard can still start there", async () => {
    const user = userEvent.setup();
    useLayoutStore.getState().show("inspector", true);
    // Until its project is known, Changes can not be read again.
    await openSession({ holding: ["get_session"] });
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    expect(document.activeElement).toBe(document.body);

    // Shift+F6 goes to the status bar, then to the inspector, which has no control in it.
    await user.keyboard("{Shift>}{F6}{F6}{/Shift}");

    expect(areaWithFocus()).toBe("inspector");
    expect(document.activeElement).toBe(inspector);
    expect(document.activeElement).toBeVisible();
  });
});

describe("matching a key press to a command (#307)", () => {
  it("runs the command bound to exactly Ctrl, Shift and =, not the zoom in the plus also means", async () => {
    startingSettings = settingsWith({
      keyboard: { shortcuts: { "palette.open": ["Ctrl+Shift+="] } },
    });
    const calls = renderApp();
    await screen.findByRole("main");

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "+",
        code: "Equal",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
    expect(zoomChanges(calls)).toEqual([]);
  });

  it("leaves out a hand-edited shortcut that is not one, logs it, and keeps the rest working", async () => {
    startingSettings = settingsWith({
      keyboard: { shortcuts: { "palette.open": ["Ctrl+shift", "Ctrl+Shift+O"] } },
    });
    const user = userEvent.setup();
    const calls = renderApp();
    await screen.findByRole("main");

    await user.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");

    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    expect(within(palette).getByRole("option", { name: /Command palette/ })).toHaveTextContent(
      "Ctrl+Shift+O",
    );
    await waitFor(() => {
      expect(
        calls.some(
          (call) =>
            call.command === "log_from_ui" && JSON.stringify(call.payload).includes("Ctrl+shift"),
        ),
      ).toBe(true);
    });
  });

  it("runs a shortcut pressed in the palette's search, even one the search could also use", async () => {
    // The palette's list moves with the arrow keys only, so Ctrl+J, Ctrl+K, Ctrl+N and Ctrl+P stay
    // the app's (#307, F-126).
    const user = userEvent.setup();
    await openSession();
    const palette = await openPalette(user);
    expect(within(palette).getByRole("combobox")).toHaveFocus();

    await user.keyboard("{Control>}j{/Control}");

    expect(useLayoutStore.getState().inspectorOpen).toBe(true);
  });

  it("leaves a key alone when the control it was pressed in already handled it", async () => {
    renderApp();
    const main = await screen.findByRole("main");
    main.addEventListener("keydown", (event) => {
      event.preventDefault();
    });

    main.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        code: "KeyB",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(useLayoutStore.getState().sidebarOpen).toBe(true);
  });
});
