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
