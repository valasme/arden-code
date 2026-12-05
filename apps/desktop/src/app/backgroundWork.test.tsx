import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Session } from "@/ipc/bindings";
import { useDraftsStore } from "@/state/drafts";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const summaries = ["The search found three files.", "The tests passed."];

/** A Claude session whose one message Claude answered, starting background work. */
function claudeSession(id = "session-1", title = "Fix the build"): Session {
  return {
    ...sessionNamed(id, title, "playground", "claude"),
    turns: [
      {
        id: "turn-1",
        prompt: title,
        origin: { kind: "message" },
        startedAt: "2026-10-03T09:00:00Z",
        status: "done",
        canRewind: true,
        items: [{ type: "text", id: "turn-1-text", text: "Started the search." }],
      },
    ],
  };
}

type Options = NonNullable<Parameters<typeof startSessionsRust>[0]>;

async function open(options: Options = {}, entry = "/session/session-1") {
  const rust = startSessionsRust({ sessions: [claudeSession()], ...options });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: [entry] })} />);
  await screen.findByRole("textbox", { name: "Message" });
  return { rust, user };
}

/** The turn shown last in the open session. */
async function lastTurn(): Promise<HTMLElement> {
  const feed = await screen.findByRole("feed", { name: "Messages" });
  await waitFor(() => {
    expect(within(feed).getAllByRole("article")).toHaveLength(2);
  });
  const turn = within(feed).getAllByRole("article").at(-1);
  if (!turn) throw new Error("no turn");
  return turn;
}

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useDraftsStore.setState(useDraftsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("A turn Claude Code starts by itself (ADR 0077)", () => {
  it("shows Background work finished and what finished in place of a message, and streams like a reply", async () => {
    const { rust } = await open();

    const turnId = await rust.startTurnByItself("session-1", summaries);

    const turn = await lastTurn();
    expect(
      within(turn).getByRole("heading", { level: 3, name: "Background work finished" }),
    ).toBeVisible();
    const finished = within(turn).getByRole("list", { name: "Background work finished" });
    expect(
      within(finished)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(summaries);
    expect(within(turn).queryByRole("heading", { name: "You" })).toBeNull();
    expect(within(turn).getByText("Claude is replying…")).toBeVisible();
    const statusBar = screen.getByRole("contentinfo");
    expect(within(statusBar).getByText("Claude: replying")).toBeVisible();

    await rust.emitByItself("session-1", {
      type: "textDelta",
      turnId,
      itemId: `${turnId}-text`,
      text: "The search found three files.",
    });
    await rust.emitByItself("session-1", { type: "finished", turnId });

    expect(
      await within(turn).findByText("The search found three files.", { selector: "p" }),
    ).toBeVisible();
    await waitFor(() => {
      expect(within(turn).queryByText("Claude is replying…")).toBeNull();
    });
    await expectNoAccessibilityViolations(document.body);
  });

  it("shows a reply running in the sidebar for a session that is not open", async () => {
    const { rust } = await open(
      {
        rowDetail: "status",
        sessions: [claudeSession("session-1", "Fix the build"), claudeSession("session-2", "Docs")],
      },
      "/session/session-2",
    );
    const row = await within(sidebar()).findByRole("link", { name: "Fix the build" });
    expect(row).toHaveAccessibleDescription("Claude");

    const turnId = await rust.startTurnByItself("session-1", summaries);

    await waitFor(() => {
      expect(row).toHaveAccessibleDescription("Claude · Replying");
    });
    await rust.emitByItself("session-1", { type: "finished", turnId });
    await waitFor(() => {
      expect(row).toHaveAccessibleDescription("Claude");
    });
  });

  it("is stopped by Stop", async () => {
    const { rust, user } = await open();
    const turnId = await rust.startTurnByItself("session-1", summaries);
    await lastTurn();

    await user.click(await screen.findByRole("button", { name: "Stop the reply" }));

    await waitFor(() => {
      expect(rust.stops()).toHaveLength(1);
    });
    expect(rust.stops()[0]?.payload).toMatchObject({ sessionId: "session-1" });
    await rust.emitByItself("session-1", { type: "stopped", turnId });
    expect(await screen.findByText("You stopped the reply")).toBeVisible();
    expect(screen.queryByText("Claude is replying…")).toBeNull();
  });

  it("asks before Claude acts, and hands the answer back", async () => {
    const { rust, user } = await open();
    const turnId = await rust.startTurnByItself("session-1", summaries);
    await lastTurn();
    const request = {
      type: "approval",
      id: `${turnId}-approval-1`,
      toolCallId: null,
      action: "runCommand",
      subject: "npm test",
      detail: "Run the tests",
      rule: "Bash(npm test:*)",
      state: "waiting",
    } as const;

    await rust.emitByItself("session-1", { type: "itemAdded", turnId, item: request });

    const card = await screen.findByRole("group", { name: "Claude wants to run a command" });
    const statusBar = screen.getByRole("contentinfo");
    expect(within(statusBar).getByText("Claude: waiting for your answer")).toBeVisible();
    await user.click(within(card).getByRole("button", { name: "Allow" }));
    expect(rust.callsTo("answer_approval")).toEqual([
      { sessionId: "session-1", itemId: `${turnId}-approval-1`, answer: "allow" },
    ]);
  });

  it("cannot be rewound to: it has no menu, and /rewind lists only the messages", async () => {
    const { rust, user } = await open();
    const turnId = await rust.startTurnByItself("session-1", summaries);
    await rust.emitByItself("session-1", { type: "finished", turnId });
    const turn = await lastTurn();
    await waitFor(() => {
      expect(within(turn).queryByText("Claude is replying…")).toBeNull();
    });

    expect(within(turn).queryByRole("button", { name: /^Actions for/ })).toBeNull();
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("/rewind{Escape}{Enter}");
    const list = await screen.findByRole("dialog", { name: "Rewind" });
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toMatch(/^Fix the build/);
    await animationsDone(list);
  });

  it("is named in the rewind dialog among the turns that go", async () => {
    const { rust, user } = await open();
    const turnId = await rust.startTurnByItself("session-1", summaries);
    await rust.emitByItself("session-1", { type: "finished", turnId });
    await waitFor(() => {
      expect(screen.queryByText("Claude is replying…")).toBeNull();
    });

    await user.click(await screen.findByRole("button", { name: "Actions for “Fix the build”" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rewind to here…" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Rewind to here?" });
    const going = await within(dialog).findByRole("list", { name: "2 turns go" });
    expect(
      within(going)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Fix the build", "Background work finished"]);
  });
});
