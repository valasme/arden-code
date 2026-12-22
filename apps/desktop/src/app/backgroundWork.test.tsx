import { createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { BackgroundWork, FinishedTask, Session } from "@/ipc/bindings";
import { useDraftsStore } from "@/state/drafts";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { STOP_WAIT_MS } from "@/features/sessions/BackgroundWork";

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
    expect(await within(statusBar).findByText("Claude: replying")).toBeVisible();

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
    expect(await within(statusBar).findByText("Claude: waiting for your answer")).toBeVisible();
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

/** When something started, `minutes` ago. */
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const server = {
  id: "t-server",
  description: "npm run dev",
  kind: "command",
  startedAt: minutesAgo(2),
} as const;
const review = {
  id: "t-review",
  description: "Review the diff",
  kind: "subagent",
  startedAt: minutesAgo(14),
} as const;
const lint = {
  id: "t-lint",
  description: "npm run lint",
  kind: "command",
  ended: "completed",
  summary: "Lint passed.",
} as const;
const work: BackgroundWork = { running: [server, review], finished: [lint] };

/** The message box and the line under it. */
const messageBoxArea = () => {
  const area = document.querySelector("[data-area=messagebox]");
  if (!(area instanceof HTMLElement)) throw new Error("no message box area");
  return area;
};

/** Opens the popover, and answers it with the Stop of the dev server. */
async function serverStop(options: Options = {}) {
  const opened = await open({ backgroundWork: { "session-1": work }, ...options });
  await opened.user.click(
    await within(messageBoxArea()).findByRole("button", { name: "2 in the background" }),
  );
  const popover = await screen.findByRole("dialog", { name: "Background work" });
  const stop = within(popover).getByRole("button", { name: "Stop npm run dev" });
  return { ...opened, popover, stop };
}

describe("The background work popover (ADR 0077)", () => {
  it("lists what runs, with its kind and how long it has run, and what finished", async () => {
    const { user } = await open({ backgroundWork: { "session-1": work } });

    await user.click(
      await within(messageBoxArea()).findByRole("button", { name: "2 in the background" }),
    );

    const popover = await screen.findByRole("dialog", { name: "Background work" });
    const running = within(popover).getByRole("list", { name: "Background work" });
    expect(
      within(running)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["npm run devCommand · 2mStop", "Review the diffSubagent · 14mStop"]);
    const finished = within(popover).getByRole("list", { name: "Finished" });
    expect(
      within(finished)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["npm run lintCommand · CompletedLint passed."]);
    await animationsDone(popover);
    await expectNoAccessibilityViolations(document.body);
  });

  it("scrolls a long list of what finished in a region the keyboard reaches (#324)", async () => {
    const many: FinishedTask[] = Array.from({ length: 30 }, (_, index) => ({
      ...lint,
      id: `t-${index}`,
      description: `npm run check-${index}`,
    }));
    const { user } = await open({
      backgroundWork: { "session-1": { running: [], finished: many } },
    });
    await user.click(
      await within(messageBoxArea()).findByRole("button", {
        name: "30 finished in the background",
      }),
    );

    const popover = await screen.findByRole("dialog", { name: "Background work" });
    const region = within(popover).getByRole("group", { name: "Finished" });
    await waitFor(() => {
      expect(region.scrollHeight).toBeGreaterThan(region.clientHeight);
    });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(within(region).getByRole("list", { name: "Finished" })).toBeInTheDocument();
  });

  it("says so when the agent did not say how a piece of work ended (#328)", async () => {
    const vanished: FinishedTask = {
      ...lint,
      id: "t-build",
      description: "npm run build",
      ended: "unknown",
    };
    const { user } = await open({
      backgroundWork: { "session-1": { running: [], finished: [vanished] } },
    });
    await user.click(
      await within(messageBoxArea()).findByRole("button", { name: "1 finished in the background" }),
    );

    const popover = await screen.findByRole("dialog", { name: "Background work" });
    const finished = within(popover).getByRole("list", { name: "Finished" });
    expect(within(finished).getByRole("listitem")).toHaveTextContent(
      "npm run buildCommand · Outcome unknownLint passed.",
    );
  });

  it("follows what Rust reports, and shows no button while there is nothing to list", async () => {
    const { rust } = await open();
    await screen.findByRole("heading", { level: 1, name: "Fix the build" });
    expect(within(messageBoxArea()).queryByRole("button", { name: /background/u })).toBeNull();

    await rust.reportBackgroundWork("session-1", { running: [server], finished: [] });
    expect(
      await within(messageBoxArea()).findByRole("button", { name: "1 in the background" }),
    ).toBeVisible();
    await rust.reportBackgroundWork("session-1", { running: [], finished: [lint] });
    expect(
      await within(messageBoxArea()).findByRole("button", { name: "1 finished in the background" }),
    ).toBeVisible();
    await rust.reportBackgroundWork("session-1", { running: [], finished: [] });
    await waitFor(() => {
      expect(within(messageBoxArea()).queryByRole("button", { name: /background/u })).toBeNull();
    });
  });

  it("stops one piece of work with its own Stop, once", async () => {
    const { rust, user, popover, stop } = await serverStop();

    await user.click(stop);
    await user.click(stop);

    expect(rust.callsTo("stop_background_task")).toEqual([
      { sessionId: "session-1", taskId: "t-server" },
    ]);
    expect(stop).toHaveAttribute("aria-disabled", "true");
    expect(stop).toHaveTextContent("Stopping…");
    expect(stop).toHaveFocus();
    await rust.reportBackgroundWork("session-1", { running: [review], finished: [lint] });
    await waitFor(() => {
      expect(within(popover).queryByRole("button", { name: "Stop npm run dev" })).toBeNull();
    });
  });

  it("gives Stop back, and says the work may still run, when the agent does not take it (#328)", async () => {
    const { rust, user, stop } = await serverStop({ holding: ["stop_background_task"] });

    await user.click(stop);
    expect(stop).toHaveTextContent("Stopping…");
    rust.release("stop_background_task", "ARD-AGT-043");

    expect(await screen.findByText("The background work may still run.")).toBeInTheDocument();
    await waitFor(() => {
      expect(stop).toHaveTextContent("Stop");
    });
    expect(stop).not.toHaveAttribute("aria-disabled");
    await user.click(stop);
    expect(rust.callsTo("stop_background_task")).toHaveLength(2);
  });

  it("gives Stop back when the work still runs a while after the agent took it (#328)", async () => {
    const { rust, user, stop } = await serverStop({ holding: ["stop_background_task"] });

    await user.click(stop);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        rust.release("stop_background_task");
        await Promise.resolve();
      });
      expect(stop).toHaveTextContent("Stopping…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STOP_WAIT_MS - 1);
      });
      expect(stop).toHaveTextContent("Stopping…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(stop).toHaveTextContent("Stop");
    expect(stop).not.toHaveAttribute("aria-disabled");
  });

  it("still says Stopping… when the popover opens again (#328)", async () => {
    const { user, stop } = await serverStop();

    await user.click(stop);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Background work" })).toBeNull();
    });
    await user.click(within(messageBoxArea()).getByRole("button", { name: "2 in the background" }));

    const popover = await screen.findByRole("dialog", { name: "Background work" });
    expect(within(popover).getByRole("button", { name: "Stop npm run dev" })).toHaveTextContent(
      "Stopping…",
    );
  });

  it.each(["/tasks", "/bashes", "/workflows"])(
    "opens with %s, which is not sent",
    async (command) => {
      const { rust, user } = await open({ backgroundWork: { "session-1": work } });
      await within(messageBoxArea()).findByRole("button", { name: "2 in the background" });

      await user.click(screen.getByRole("textbox", { name: "Message" }));
      await user.keyboard(`${command}{Escape}{Enter}`);

      const popover = await screen.findByRole("dialog", { name: "Background work" });
      await animationsDone(popover);
      expect(popover).toBeVisible();
      expect(rust.sent()).toEqual([]);
    },
  );

  it("lists /tasks and /workflows among the slash commands", async () => {
    const { user } = await open();

    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("/tas");
    expect(await screen.findByRole("option", { name: /^\/tasks/u })).toHaveTextContent(
      "Show the work running in the background",
    );
    await user.keyboard("{Backspace}{Backspace}{Backspace}wor");
    expect(await screen.findByRole("option", { name: /^\/workflows/u })).toHaveTextContent(
      "Show the workflows running in the background",
    );
  });

  it("says so when /tasks has nothing to list", async () => {
    const { rust, user } = await open();

    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("/tasks{Escape}{Enter}");

    expect(
      await screen.findByText("Nothing runs in the background, and nothing has finished there."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Background work" })).toBeNull();
    expect(rust.sent()).toEqual([]);
  });

  it("is told in the Stop button's tooltip what Stop stops", async () => {
    const { user } = await open();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go on{Enter}");

    await user.hover(await screen.findByRole("button", { name: "Stop the reply" }));

    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("Stop the reply");
    expect(tooltip).toHaveTextContent("Esc");
    expect(tooltip).toHaveTextContent(
      "Background subagents and workflows stop too; background commands keep running.",
    );
  });
});
