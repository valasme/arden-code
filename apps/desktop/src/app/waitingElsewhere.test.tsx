import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Item } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const request = (turnId: string): Extract<Item, { type: "approval" }> => ({
  type: "approval",
  id: `${turnId}-approval-1`,
  toolCallId: null,
  action: "runCommand",
  subject: "npm test",
  detail: "Run the tests",
  rule: "Bash(npm test:*)",
  folder: null,
  state: "waiting",
});

/** What the notice says when Claude waits in the session "Fix the build", not on screen. */
const notice = "Claude is waiting for your answer in “Fix the build”.";

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });

/** Two Claude sessions, with "Fix the build" on screen. */
async function twoSessions() {
  const user = userEvent.setup();
  const rust = startSessionsRust({
    sessions: [
      sessionNamed("session-1", "Fix the build", "playground", "claude"),
      sessionNamed("session-2", "Write the docs", "playground", "claude"),
    ],
  });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("heading", { level: 1, name: "Fix the build" });
  return { rust, user };
}

/** Opens "Write the docs" from the sidebar. */
async function openTheDocs(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(sidebar()).getByRole("link", { name: "Write the docs" }));
  await screen.findByRole("heading", { level: 1, name: "Write the docs" });
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

const onScreen = (name: string) => screen.findByRole("heading", { level: 1, name });

/** Four sessions, "Fix the build" on screen; `waiting` ones wait for an answer. */
async function fourSessions(...waiting: string[]) {
  const user = userEvent.setup();
  const rust = startSessionsRust({
    shortcuts: { "session.nextWaiting": ["F8"] },
    sessions: [
      sessionNamed("session-1", "Fix the build", "playground", "claude"),
      sessionNamed("session-2", "Write the docs", "playground", "claude"),
      sessionNamed("session-3", "Plan the release", "playground", "claude"),
      sessionNamed("session-4", "Try a prompt", "playground", "claude"),
    ],
  });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await onScreen("Fix the build");
  for (const id of waiting) {
    // oxlint-disable-next-line no-await-in-loop -- one session after the other
    const turnId = await rust.startTurnByItself(id, ["Found it."]);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await rust.emitByItself(id, { type: "itemAdded", turnId, item: request(turnId) });
  }
  await waitFor(() => {
    expect(sidebar().querySelectorAll("[data-reply-mark=waiting]")).toHaveLength(waiting.length);
  });
  return { rust, user };
}

describe("Go to the next waiting session (#410)", () => {
  const command = "Go to the next waiting session";

  it("opens each waiting session in the sidebar's order, then the first again", async () => {
    const { user } = await fourSessions("session-2", "session-4");
    // The session last used is first, so the two that wait are over the one on screen.
    const names = ["Fix the build", "Write the docs", "Try a prompt"];
    const rows = within(sidebar()).getAllByRole("link");
    const [first = "", second = "", third = ""] = rows.flatMap(
      (row) => names.find((name) => row.textContent.startsWith(name)) ?? [],
    );
    expect([first, second].toSorted()).toEqual(["Try a prompt", "Write the docs"]);
    expect(third).toBe("Fix the build");

    await user.keyboard("{F8}");
    expect(await onScreen(first)).toBeVisible();
    await user.keyboard("{F8}");
    expect(await onScreen(second)).toBeVisible();
    await user.keyboard("{F8}");
    expect(await onScreen(first)).toBeVisible();
  });

  it("is in the command palette while another session waits", async () => {
    const { user } = await fourSessions("session-3");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("waiting");
    await user.click(await within(palette).findByRole("option", { name: new RegExp(command) }));

    expect(await onScreen("Plan the release")).toBeVisible();
  });

  it.each([
    { waiting: [], which: "none waits" },
    { waiting: ["session-1"], which: "only the one on screen waits" },
  ])("is disabled when $which", async ({ waiting }) => {
    const { user } = await fourSessions(...waiting);

    await user.keyboard("{F8}");
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });

    expect(within(palette).queryByRole("option", { name: new RegExp(command) })).toBeNull();
    expect(
      screen.getByRole("heading", { level: 1, name: "Fix the build", hidden: true }),
    ).toBeInTheDocument();
  });

  it("is in Keyboard settings, where it can have a shortcut", async () => {
    startSessionsRust();
    render(<App history={createMemoryHistory({ initialEntries: ["/settings/keyboard"] })} />);

    expect(await screen.findByRole("rowheader", { name: command })).toBeVisible();
  });
});

describe("A request that waits in a session not on screen (#328)", () => {
  it("is told in a notice whose Show opens that session", async () => {
    const { rust, user } = await twoSessions();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Fix the build{Enter}");
    await screen.findByText("Claude is replying…");
    await openTheDocs(user);

    rust.emit({ type: "itemAdded", turnId: "turn-1", item: request("turn-1") }, "session-1");

    const told = await screen.findByText(notice);
    const toast = told.closest("li");
    if (!(toast instanceof HTMLElement)) throw new Error("no notice");
    await user.click(within(toast).getByRole("button", { name: "Show" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Fix the build" }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Allow" })).toBeVisible();
  });

  it("is told for a turn Claude Code started by itself too", async () => {
    const { rust, user } = await twoSessions();
    await openTheDocs(user);

    const turnId = await rust.startTurnByItself("session-1", ["The fork found three files."]);
    await rust.emitByItself("session-1", { type: "itemAdded", turnId, item: request(turnId) });

    expect(await screen.findByText(notice)).toBeInTheDocument();
  });

  it("is not told again for the session on screen, whose card says it", async () => {
    const { rust, user } = await twoSessions();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Fix the build{Enter}");
    await screen.findByText("Claude is replying…");

    rust.emit({ type: "itemAdded", turnId: "turn-1", item: request("turn-1") }, "session-1");

    expect(await screen.findByRole("button", { name: "Allow" })).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByText(notice)).toBeNull();
    });
  });
});
