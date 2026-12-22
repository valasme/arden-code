import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

type User = ReturnType<typeof userEvent.setup>;

async function openCheatSheet(user: User): Promise<HTMLElement> {
  await user.keyboard("{Control>}/{/Control}");
  const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  await animationsDone(sheet);
  return sheet;
}

async function start() {
  startSessionsRust();
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
  await screen.findByRole("textbox", { name: "Message" });
  return { user, sheet: await openCheatSheet(user) };
}

/** The commands listed, in order. */
const listed = (sheet: HTMLElement) =>
  within(sheet)
    .queryAllByRole("rowheader")
    .map((header) => header.textContent);

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("The cheat sheet's search (#410)", () => {
  it("has the focus, and finds a shortcut by its command's name", async () => {
    const { user, sheet } = await start();
    expect(within(sheet).getByRole("searchbox", { name: "Search shortcuts" })).toHaveFocus();

    await user.keyboard("zoom");

    expect(listed(sheet)).toEqual(["Zoom in", "Zoom out", "Reset zoom"]);
    expect(
      within(sheet)
        .getAllByRole("table")
        .map((table) => table.querySelector("caption")?.textContent),
    ).toEqual(["View"]);
  });

  it.each([
    ["ctrl+b", ["Toggle sidebar"]],
    ["ctrl+shift+n", ["New linked session"]],
    ["alt+←", ["Back"]],
    ["alt left", ["Back"]],
    ["f11", ["Full screen"]],
    ["esc", ["Stop the reply"]],
  ])("finds a shortcut by its keys: %s", async (typed, commands) => {
    const { user, sheet } = await start();

    await user.type(within(sheet).getByRole("searchbox"), typed);

    expect(listed(sheet)).toEqual(commands);
  });

  it("says how many it found, and when there is none", async () => {
    const { user, sheet } = await start();
    const status = within(sheet).getByRole("status");
    expect(status).toHaveTextContent("");

    await user.keyboard("zoom");
    expect(status).toHaveTextContent("3 results, first Zoom in");

    await user.keyboard("bie");
    expect(listed(sheet)).toEqual([]);
    expect(status).toHaveTextContent("No shortcut matches.");
    expect(status).toBeVisible();
  });

  it("starts empty each time the cheat sheet opens", async () => {
    const { user, sheet } = await start();
    await user.keyboard("zoom");
    // The first Esc clears a search field in the browser; the dialog closes with it.
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(sheet).not.toBeInTheDocument();
    });

    const again = await openCheatSheet(user);

    expect(within(again).getByRole("searchbox")).toHaveValue("");
    expect(listed(again)).toContain("New session");
  });

  it("stays in view, at one place, while the list scrolls or gets shorter", async () => {
    await page.viewport(500, 560);
    const { user, sheet } = await start();
    const search = within(sheet).getByRole("searchbox");
    const { top } = search.getBoundingClientRect();
    const list = within(sheet).getByRole("region", { name: "Shortcuts" });
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);

    list.scrollTop = list.scrollHeight;
    await waitFor(() => {
      expect(list.scrollTop).toBeGreaterThan(0);
    });
    expect(search.getBoundingClientRect().top).toBe(top);

    await user.keyboard("zoom");
    expect(search.getBoundingClientRect().top).toBe(top);
    expect(sheet.scrollWidth).toBeLessThanOrEqual(sheet.clientWidth);
  });
});

describe("What the cheat sheet lists (#410)", () => {
  it("is only commands that have a shortcut", async () => {
    startSessionsRust({ shortcuts: { "sidebar.toggle": [], "plugins.open": ["Alt+P"] } });
    const user = userEvent.setup();
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    await screen.findByRole("textbox", { name: "Message" });
    const sheet = await openCheatSheet(user);

    // Without a shortcut: one that has no default, and one whose shortcut the person removed.
    expect(listed(sheet)).not.toContain("Toggle status bar");
    expect(listed(sheet)).not.toContain("Toggle sidebar");
    expect(listed(sheet)).toContain("Plugins");
    const rows = [...sheet.querySelectorAll("tbody tr")];
    expect(rows.filter((row) => row.querySelector("kbd") === null)).toEqual([]);
    await expectNoAccessibilityViolations(sheet);
  });

  it("leads to Keyboard settings, where a command can be given one", async () => {
    const { user, sheet } = await start();

    await user.click(within(sheet).getByRole("link", { name: "Keyboard settings" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Keyboard" })).toBeVisible();
    await waitFor(() => {
      expect(sheet).not.toBeInTheDocument();
    });
    expect(screen.getByRole("rowheader", { name: "Toggle status bar" })).toBeInTheDocument();
  });
});
