import { createMemoryHistory } from "@tanstack/react-router";
import { emit } from "@tauri-apps/api/event";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FolderIcon } from "lucide-react";
import { page } from "vitest/browser";

import type { ContextWindow, Item, Session, UsageLimits } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { drawingOf, drawingsIn } from "@/test/icons";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { ClaudeLogo } from "@/features/sessions/ClaudeLogo";

import { App } from "./App";

import "@/styles/global.css";

function renderApp(entry = "/") {
  render(<App history={createMemoryHistory({ initialEntries: [entry] })} />);
}

/** The message box's area, once the page shows it. */
async function messageBoxArea(): Promise<HTMLElement> {
  await screen.findByRole("textbox", { name: "Message" });
  const area = document.querySelector("[data-area=messagebox]");
  if (!(area instanceof HTMLElement)) throw new Error("no message box area");
  return area;
}

/** A Claude session that has had one message, answered. */
function answeredClaudeSession(): Session {
  return {
    ...sessionNamed("session-1", "Fix the build", "playground", "claude"),
    turns: [
      {
        id: "turn-1",
        prompt: "Fix the build",
        origin: { kind: "message" },
        startedAt: "2026-10-03T09:00:00Z",
        status: "done",
        canRewind: false,
        items: [{ type: "text", id: "turn-1-text", text: "Fixed." }],
      },
    ],
  };
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Choosing the agent of a session (ADR 0039)", () => {
  it("offers the agent of an empty session in the message box, and choosing Claude makes it a Claude session", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({ sessions: [sessionNamed("session-1", null)] });
    renderApp("/session/session-1");

    await user.click(await screen.findByRole("button", { name: "Agent: Demo agent" }));
    await animationsDone(await screen.findByRole("menu"));
    await user.click(screen.getByRole("menuitemradio", { name: "Claude" }));

    expect(rust.callsTo("set_session_agent")).toEqual([{ id: "session-1", agent: "claude" }]);
    expect(await screen.findByRole("button", { name: "Agent: Claude" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveAttribute(
      "placeholder",
      "Message Claude",
    );
    // The badge beside the session's title names the agent too.
    const title = screen.getByRole("heading", { level: 1, name: "New session" });
    expect(title.parentElement).toHaveTextContent("Claude");
  });

  it("names the agent and the project of a session that has had a message in its header, under its reply too", async () => {
    startSessionsRust({ sessions: [answeredClaudeSession()] });
    renderApp("/session/session-1");

    const header = await screen.findByRole("region", { name: "About this session" });
    expect(within(header).getByRole("heading", { level: 1, name: "Fix the build" })).toBeVisible();
    expect(within(header).getByText("Claude")).toBeVisible();
    expect(within(header).getByText("Playground")).toBeVisible();
    expect(drawingsIn(header)).toEqual(
      expect.arrayContaining([drawingOf(ClaudeLogo), drawingOf(FolderIcon)]),
    );
    expect(screen.queryByRole("button", { name: /^Agent:/u })).toBeNull();
    // The message box's lower line holds only what the next message can change.
    const area = document.querySelector("[data-area=messagebox]");
    if (!(area instanceof HTMLElement)) throw new Error("no message box area");
    expect(within(area).queryByText(/Playground/u)).toBeNull();
    const feed = screen.getByRole("feed", { name: "Messages" });
    expect(within(feed).getByRole("heading", { level: 3, name: "Claude" })).toBeVisible();
  });

  it("names the agent and the project of an archived session in its header too", async () => {
    startSessionsRust({
      sessions: [{ ...answeredClaudeSession(), archivedAt: "2026-10-04T08:00:00Z" }],
    });
    renderApp("/session/session-1");

    const header = await screen.findByRole("region", { name: "About this session" });
    expect(within(header).getByRole("heading", { level: 1, name: "Fix the build" })).toBeVisible();
    expect(within(header).getByText("Claude")).toBeVisible();
    expect(within(header).getByText("Playground")).toBeVisible();
  });

  it("says Claude is replying, in the turn and in the status bar", async () => {
    const user = userEvent.setup();
    startSessionsRust({ sessions: [sessionNamed("session-1", null, "playground", "claude")] });
    renderApp("/session/session-1");

    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Fix the build{Enter}",
    );

    expect(await screen.findByText("Claude is replying…")).toBeVisible();
    const statusBar = screen.getByRole("contentinfo");
    expect(await within(statusBar).findByText("Claude: replying")).toBeVisible();
  });

  it("has no accessibility violations with the agent menu in the message box, closed or open", async () => {
    startSessionsRust({ sessions: [sessionNamed("session-1", null)] });
    const user = userEvent.setup();
    renderApp("/session/session-1");
    const button = await screen.findByRole("button", { name: "Agent: Demo agent" });
    await expectNoAccessibilityViolations(document.body);

    // Opened by keyboard, as a screen reader's user opens it.
    button.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    const claude = within(menu).getByRole("menuitemradio", { name: "Claude" });
    await waitFor(() => {
      expect(claude, "the first agent, focused").toHaveFocus();
    });
    await animationsDone(menu);

    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(2);
    expect(claude).toHaveAttribute("aria-checked", "false");
    expect(within(menu).getByRole("menuitemradio", { name: "Demo agent" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The menu itself: the page behind it is hidden, and the focus stays in the menu.
    await expectNoAccessibilityViolations(menu);
  });
});

describe("A session Claude names (ADR 0050)", () => {
  it("takes the name Claude Code gives it from its first message, in the header and the sidebar", async () => {
    const rust = startSessionsRust({
      sessions: [
        sessionNamed("session-1", "Why does my login test time out on CI?", "playground", "claude"),
      ],
    });
    renderApp("/session/session-1");
    await screen.findByRole("heading", {
      level: 1,
      name: "Why does my login test time out on CI?",
    });

    rust.nameSession("session-1", "Login test timeout in CI");
    await emit("session-named", { sessionId: "session-1", title: "Login test timeout in CI" });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Login test timeout in CI" }),
    ).toBeVisible();
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
    expect(
      await within(sidebar).findByRole("link", { name: "Login test timeout in CI" }),
    ).toBeVisible();
  });
});

describe("Approval requests (ADR 0039)", () => {
  const request = {
    type: "approval",
    id: "turn-1-approval-1",
    toolCallId: null,
    action: "runCommand",
    subject: "npm test",
    detail: "Run the tests",
    rule: "Bash(npm test:*)",
    state: "waiting",
  } as const;

  it("asks before Claude acts, says Claude waits, and hands the answer back", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null, "playground", "claude")],
    });
    renderApp("/session/session-1");
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Run the tests{Enter}",
    );
    await screen.findByText("Claude is replying…");

    rust.emit({ type: "itemAdded", turnId: "turn-1", item: request });

    const card = await screen.findByRole("group", { name: "Claude wants to run a command" });
    expect(within(card).getByText("npm test")).toBeVisible();
    // A request about the session's own folders offers no folder to add (ADR 0078).
    expect(within(card).queryByRole("button", { name: "Allow and add folder" })).toBeNull();
    const statusBar = screen.getByRole("contentinfo");
    expect(await within(statusBar).findByText("Claude: waiting for your answer")).toBeVisible();
    // The turn says the same as the status bar: Claude does not reply while it waits.
    expect(screen.getByText("Claude is waiting for your answer.")).toBeVisible();
    expect(screen.queryByText("Claude is replying…")).toBeNull();
    // The focus stays where the person put it: the card is reached with Tab when they want it.
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();

    await user.click(within(card).getByRole("button", { name: "Always allow" }));

    expect(rust.callsTo("answer_approval")).toEqual([
      { sessionId: "session-1", itemId: "turn-1-approval-1", answer: "alwaysAllow" },
    ]);
    rust.emit({
      type: "itemAdded",
      turnId: "turn-1",
      item: { ...request, state: "alwaysAllowed" },
    });
    expect(await screen.findByText("You always allowed")).toBeVisible();
    expect(screen.queryByRole("group", { name: "Claude wants to run a command" })).toBeNull();
    expect(await within(statusBar).findByText("Claude: replying")).toBeVisible();
    expect(screen.getByText("Claude is replying…")).toBeVisible();
    expect(screen.queryByText("Claude is waiting for your answer.")).toBeNull();
  });

  it("is reached with Shift+Tab from the message box, and answered with the keyboard", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null, "playground", "claude")],
    });
    renderApp("/session/session-1");
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Run the tests{Enter}",
    );
    await screen.findByText("Claude is replying…");
    rust.emit({ type: "itemAdded", turnId: "turn-1", item: request });
    const card = await screen.findByRole("group", { name: "Claude wants to run a command" });

    await user.tab({ shift: true });
    expect(within(card).getByRole("button", { name: "Deny" })).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(within(card).getByRole("button", { name: "Allow" })).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(rust.callsTo("answer_approval")).toEqual([
      { sessionId: "session-1", itemId: "turn-1-approval-1", answer: "allow" },
    ]);
  });

  describe("outside the session's folders (ADR 0078)", () => {
    const shared = { ...folderProject("folder-9", "shared"), path: "C:\\Work\\shared" };
    const outside = {
      ...request,
      action: "createFile",
      subject: "C:\\Work\\shared\\notes.txt",
      detail: "Buy milk",
      rule: null,
      folder: shared.path,
    } as const;

    /** A Claude session waiting for an answer to a request to create a file in `shared`. */
    async function waitingOutside() {
      const user = userEvent.setup();
      const rust = startSessionsRust({
        sessions: [sessionNamed("session-1", null, "playground", "claude")],
        typedFolders: { [shared.path]: shared },
      });
      renderApp("/session/session-1");
      await user.type(
        await screen.findByRole("textbox", { name: "Message" }),
        "Write my notes{Enter}",
      );
      await screen.findByText("Claude is replying…");
      rust.emit({ type: "itemAdded", turnId: "turn-1", item: outside });
      const card = await screen.findByRole("group", { name: "Claude wants to create a file" });
      return { user, rust, card };
    }

    it("allows and adds the folder once it is trusted, and the header lists it", async () => {
      const { user, rust, card } = await waitingOutside();
      expect(
        within(card).getByText("Adds C:\\Work\\shared to this session's folders."),
      ).toBeVisible();

      await user.click(within(card).getByRole("button", { name: "Allow and add folder" }));
      const trust = await screen.findByRole("alertdialog", { name: "Trust “shared”?" });
      await user.click(within(trust).getByRole("button", { name: "Trust folder" }));

      await waitFor(() => {
        expect(rust.callsTo("answer_approval")).toEqual([
          { sessionId: "session-1", itemId: "turn-1-approval-1", answer: "allowAndAddFolder" },
        ]);
      });
      expect(rust.callsTo("resolve_folder")).toEqual([
        { projectId: "playground", typed: "C:\\Work\\shared" },
      ]);
      expect(rust.callsTo("trust_project")).toEqual([{ projectId: "folder-9" }]);
      expect(await screen.findByRole("button", { name: "+1 folder" })).toBeVisible();

      rust.emit({
        type: "itemAdded",
        turnId: "turn-1",
        item: { ...outside, state: "allowedAndAddedFolder" },
      });
      const answered = (await screen.findByText("You allowed and added")).closest("div");
      expect(answered).toHaveTextContent("You allowed and addedC:\\Work\\shared");
      expect(screen.queryByRole("group", { name: "Claude wants to create a file" })).toBeNull();
    });

    it("keeps waiting when the folder is not trusted", async () => {
      const { user, rust, card } = await waitingOutside();

      await user.click(within(card).getByRole("button", { name: "Allow and add folder" }));
      const trust = await screen.findByRole("alertdialog", { name: "Trust “shared”?" });
      await user.click(within(trust).getByRole("button", { name: "Cancel" }));

      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      expect(rust.callsTo("answer_approval")).toEqual([]);
      expect(within(card).getByRole("button", { name: "Allow" })).toBeVisible();
    });
  });

  it("has no accessibility violations with a request waiting", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null, "playground", "claude")],
    });
    renderApp("/session/session-1");
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Run the tests{Enter}",
    );
    await screen.findByText("Claude is replying…");
    rust.emit({ type: "itemAdded", turnId: "turn-1", item: request });
    await screen.findByRole("group", { name: "Claude wants to run a command" });

    await expectNoAccessibilityViolations(document.body);
  });
});

describe("Claude's plan (ADR 0044)", () => {
  const plan = {
    type: "plan",
    id: "turn-1-plan-r1",
    toolCallId: null,
    plan: "1. Read the build script\n2. Fix the path",
    feedback: null,
    state: "waiting",
  } as const;

  it("shows the plan, says Claude waits, and starts it as the person chose", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [
        { ...sessionNamed("session-1", null, "playground", "claude"), permissionMode: "plan" },
      ],
    });
    renderApp("/session/session-1");
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Plan it{Enter}");
    await screen.findByText("Claude is replying…");

    rust.emit({ type: "itemAdded", turnId: "turn-1", item: plan });

    const card = await screen.findByRole("group", { name: "Claude has a plan" });
    expect(within(card).getByText("Fix the path")).toBeVisible();
    const statusBar = screen.getByRole("contentinfo");
    expect(await within(statusBar).findByText("Claude: waiting for your answer")).toBeVisible();
    await user.click(within(card).getByRole("button", { name: "Start, accepting edits" }));

    expect(rust.callsTo("answer_plan")).toEqual([
      {
        sessionId: "session-1",
        itemId: "turn-1-plan-r1",
        answer: "startAcceptingEdits",
        feedback: null,
      },
    ]);
    rust.emit({
      type: "itemAdded",
      turnId: "turn-1",
      item: { ...plan, state: "startedAcceptingEdits" },
    });
    expect(await screen.findByText("You started the plan, accepting edits")).toBeVisible();
    expect(await within(statusBar).findByText("Claude: replying")).toBeVisible();
  });

  it("is given up on when the person stops the reply", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null, "playground", "claude")],
    });
    renderApp("/session/session-1");
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Plan it{Enter}");
    await screen.findByText("Claude is replying…");
    rust.emit({ type: "itemAdded", turnId: "turn-1", item: plan });
    await screen.findByRole("group", { name: "Claude has a plan" });

    rust.emit({ type: "stopped", turnId: "turn-1" });

    expect(await screen.findByText("No answer was needed")).toBeVisible();
    expect(screen.queryByRole("group", { name: "Claude has a plan" })).toBeNull();
  });
});

describe("Claude's questions (ADR 0039)", () => {
  it("shows Claude's questions, says Claude waits, and sends the answers", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null, "playground", "claude")],
    });
    renderApp("/session/session-1");
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Set it up{Enter}");
    await screen.findByText("Claude is replying…");
    const asking: Extract<Item, { type: "questions" }> = {
      type: "questions",
      id: "turn-1-questions-1",
      toolCallId: null,
      questions: [
        {
          header: "Library",
          question: "Which library should the app use?",
          options: [
            { label: "React", description: null },
            { label: "Vue", description: null },
          ],
          multiSelect: false,
        },
      ],
      answers: [],
      state: "waiting",
    };

    rust.emit({ type: "itemAdded", turnId: "turn-1", item: asking });

    const card = await screen.findByRole("form", { name: "Claude asks you" });
    const statusBar = screen.getByRole("contentinfo");
    expect(await within(statusBar).findByText("Claude: waiting for your answer")).toBeVisible();
    await user.click(within(card).getByRole("radio", { name: "Vue" }));
    await user.click(within(card).getByRole("button", { name: "Send answers" }));

    const answers = [{ question: "Which library should the app use?", answer: "Vue" }];
    expect(rust.callsTo("answer_questions")).toEqual([
      { sessionId: "session-1", itemId: "turn-1-questions-1", answers },
    ]);
    rust.emit({
      type: "itemAdded",
      turnId: "turn-1",
      item: { ...asking, answers, state: "answered" },
    });
    await waitFor(() => {
      expect(screen.queryByRole("form", { name: "Claude asks you" })).toBeNull();
    });
    expect(screen.getByText("Vue")).toBeVisible();
    expect(await within(statusBar).findByText("Claude: replying")).toBeVisible();
  });
});

/** A Claude session in a folder opened as a project, which the person may have trusted. */
function claudeInAFolder(trusted = false) {
  return startSessionsRust({
    folders: [folderProject("folder-1", "demo", trusted)],
    sessions: [sessionNamed("session-1", null, "folder-1", "claude")],
  });
}

describe("Trusting a folder (ADR 0039)", () => {
  it("asks before Claude first works in a folder, and Trust folder sends the message", async () => {
    const user = userEvent.setup();
    const rust = claudeInAFolder();
    renderApp("/session/session-1");
    const box = await screen.findByRole("textbox", { name: "Message" });

    await user.type(box, "Fix the build{Enter}");

    const question = await screen.findByRole("alertdialog", { name: "Trust “demo”?" });
    expect(question.textContent).toContain("hooks, MCP servers and environment settings");
    expect(question.textContent).toContain(String.raw`C:\Work\demo`);
    expect(rust.sent()).toHaveLength(0);
    await user.click(within(question).getByRole("button", { name: "Trust folder" }));

    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(rust.callsTo("trust_project")).toEqual([{ projectId: "folder-1" }]);
    expect(rust.callsTo("send_message")[0]).toMatchObject({ text: "Fix the build" });
    expect(box).toHaveValue("");
    expect(await screen.findByText("Claude is replying…")).toBeVisible();
  });

  it("keeps the message in the box when the question is cancelled, and asks again next time", async () => {
    const user = userEvent.setup();
    const rust = claudeInAFolder();
    renderApp("/session/session-1");
    const box = await screen.findByRole("textbox", { name: "Message" });
    await user.type(box, "Fix the build{Enter}");
    const question = await screen.findByRole("alertdialog", { name: "Trust “demo”?" });

    await user.click(within(question).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(box).toHaveValue("Fix the build");
    expect(box).toHaveFocus();
    expect(rust.sent()).toHaveLength(0);
    expect(rust.callsTo("trust_project")).toEqual([]);
    await user.keyboard("{Enter}");
    const again = await screen.findByRole("alertdialog", { name: "Trust “demo”?" });
    await animationsDone(again);
    expect(again).toBeVisible();
  });

  it("asks nothing in a folder that is trusted, or in the Playground", async () => {
    const user = userEvent.setup();
    const rust = claudeInAFolder(true);
    renderApp("/session/session-1");

    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Fix the build{Enter}",
    );

    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("has no accessibility violations while it asks", async () => {
    const user = userEvent.setup();
    claudeInAFolder();
    renderApp("/session/session-1");
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Fix the build{Enter}",
    );
    await animationsDone(await screen.findByRole("alertdialog"));

    await expectNoAccessibilityViolations(document.body);
  });
});

describe("Choosing where a session works (ADR 0039)", () => {
  it("offers the Playground, every folder and Open folder, and choosing a folder moves the session", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      folders: [folderProject("folder-1", "demo")],
      sessions: [sessionNamed("session-1", null)],
    });
    renderApp("/session/session-1");

    await user.click(await screen.findByRole("button", { name: "Project: Playground" }));
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((item) => item.querySelector("[data-name]")?.textContent),
    ).toEqual(["Playground", "demo"]);
    expect(within(menu).getByRole("menuitem", { name: /^Open folder…/ })).toBeVisible();
    await expectNoAccessibilityViolations(menu);
    await user.click(within(menu).getByRole("menuitemradio", { name: /^demo/ }));

    expect(rust.callsTo("set_session_project")).toEqual([
      { id: "session-1", projectId: "folder-1" },
    ]);
    expect(await screen.findByRole("button", { name: "Project: demo" })).toBeVisible();
  });

  it("opens a folder from the menu and moves the empty session to it", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null)],
      pickedFolder: folderProject("folder-2", "api"),
    });
    renderApp("/session/session-1");

    await user.click(await screen.findByRole("button", { name: "Project: Playground" }));
    await animationsDone(await screen.findByRole("menu"));
    await user.click(screen.getByRole("menuitem", { name: /^Open folder…/ }));

    expect(await screen.findByRole("button", { name: "Project: api" })).toBeVisible();
    expect(rust.callsTo("pick_folder")).toHaveLength(1);
    expect(rust.callsTo("set_session_project")).toEqual([
      { id: "session-1", projectId: "folder-2" },
    ]);
    expect(rust.callsTo("create_session")).toEqual([]);
  });

  it("opens a folder with Ctrl+O and starts a session in it", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({ pickedFolder: folderProject("folder-2", "api") });
    renderApp("/");
    await screen.findByRole("main");

    await user.keyboard("{Control>}o{/Control}");

    expect(await screen.findByRole("button", { name: "Project: api" })).toBeVisible();
    expect(rust.callsTo("create_session")).toEqual([{ projectId: "folder-2", start: null }]);
  });

  it("does nothing when the folder dialog is cancelled", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({ pickedFolder: null });
    renderApp("/");
    await screen.findByRole("main");

    await user.keyboard("{Control>}o{/Control}");

    await waitFor(() => {
      expect(rust.callsTo("pick_folder")).toHaveLength(1);
    });
    expect(rust.callsTo("create_session")).toEqual([]);
  });

  it("starts a new session with Ctrl+N in the open session's folder", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      folders: [folderProject("folder-1", "demo", true)],
      sessions: [
        answeredClaudeSession(),
        // With a turn: an open session with none is a new session already (#210).
        { ...answeredClaudeSession(), id: "session-2", title: "In demo", projectId: "folder-1" },
      ],
    });
    renderApp("/session/session-2");
    await screen.findByRole("heading", { level: 1, name: "In demo" });

    await user.keyboard("{Control>}n{/Control}");

    expect(await screen.findByRole("button", { name: "Project: demo" })).toBeVisible();
    expect(rust.callsTo("create_session")).toEqual([{ projectId: "folder-1", start: null }]);
  });
});

describe("Deleting a Claude session (ADR 0039)", () => {
  it("says Claude Code keeps its own copy of the conversation", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({ sessions: [answeredClaudeSession()] });
    renderApp("/session/session-1");

    await user.click(await screen.findByRole("button", { name: "Actions for Fix the build" }));
    await animationsDone(await screen.findByRole("menu"));
    await user.click(screen.getByRole("menuitem", { name: /Delete/u }));
    const question = await screen.findByRole("alertdialog", { name: "Delete this session?" });

    expect(question).toHaveTextContent(
      "“Fix the build” and all of its messages will be deleted. This cannot be undone. Claude Code keeps its own copy of the conversation in its folder.",
    );
    await user.click(within(question).getByRole("button", { name: "Delete session" }));
    expect(rust.callsTo("delete_session")).toEqual([{ id: "session-1" }]);
  });
});

describe("The welcome state (ADR 0039)", () => {
  it("asks what the agent a new session takes should work on, and starts the session with it", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({ newSession: { agent: "claude" } });
    renderApp();

    expect(
      await screen.findByRole("heading", { level: 1, name: "What should Claude work on?" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Agent: Claude" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Project: Playground" })).toBeVisible();

    await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("create_session")).toEqual([
        {
          projectId: "playground",
          start: { agent: "claude", model: null, effort: null, permissionMode: "manual" },
        },
      ]);
    });
  });
});

describe("An error Arden Code knows (ADR 0039)", () => {
  it("says what happened, what to do and its code", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null, "playground", "claude")],
    });
    renderApp("/session/session-1");
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Hello{Enter}");
    await screen.findByText("Claude is replying…");

    rust.emit({
      type: "itemAdded",
      turnId: "turn-1",
      item: {
        type: "error",
        id: "turn-1-error",
        message: "Not logged in · Please run /login",
        code: "ARD-AGT-009",
      },
    });
    rust.emit({ type: "failed", turnId: "turn-1" });

    expect(await screen.findByText("Claude Code is not signed in.")).toBeVisible();
    expect(
      screen.getByText(
        "Open a terminal, run claude, sign in with /login, then send your message again.",
      ),
    ).toBeVisible();
    expect(screen.getByText("ARD-AGT-009")).toBeVisible();
  });

  it("shows Claude Code's own reason when Claude could not answer", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [sessionNamed("session-1", null, "playground", "claude")],
    });
    renderApp("/session/session-1");
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Hello{Enter}");
    await screen.findByText("Claude is replying…");

    rust.emit({
      type: "itemAdded",
      turnId: "turn-1",
      item: {
        type: "error",
        id: "turn-1-error",
        message: "API Error: Overloaded",
        code: "ARD-AGT-013",
      },
    });
    rust.emit({ type: "failed", turnId: "turn-1" });

    expect(await screen.findByText("Claude could not answer.")).toBeVisible();
    expect(screen.getByText("API Error: Overloaded")).toBeVisible();
  });
});

describe("The figures in the message box (ADR 0044)", () => {
  const plan: UsageLimits = {
    report: "reported",
    windows: [
      { kind: "fiveHour", percent: 42, resetsAt: "2099-10-09T15:10:00Z", status: "allowed" },
      { kind: "weekly", percent: 18, resetsAt: "2099-10-13T09:00:00Z", status: "allowed" },
    ],
  };

  it("shows the usage limits under a Claude session's message box (ADR 0045)", async () => {
    startSessionsRust({ sessions: [answeredClaudeSession()], usageLimits: plan });
    renderApp("/session/session-1");
    const area = await messageBoxArea();

    const figures = await within(area).findByRole("button", { name: "5-hour 42% Weekly 18%" });
    const frame = area.querySelector("[data-message-frame]");
    if (!frame) throw new Error("no message frame");
    expect(frame.contains(figures)).toBe(false);
    expect(figures.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      frame.getBoundingClientRect().bottom,
    );
  });

  it("starts a window again when its reset passes with the session open", async () => {
    const soon = new Date(Date.now() + 1500).toISOString();
    startSessionsRust({
      sessions: [answeredClaudeSession()],
      usageLimits: {
        report: "reported",
        windows: [
          { kind: "fiveHour", percent: 42, resetsAt: soon, status: "warning" },
          { kind: "weekly", percent: 18, resetsAt: "2099-10-13T09:00:00Z", status: "allowed" },
        ],
      },
    });
    renderApp("/session/session-1");
    const area = await messageBoxArea();
    expect(
      await within(area).findByRole("button", { name: "5-hour 42% Weekly 18%" }),
    ).toBeVisible();

    expect(
      await within(area).findByRole("button", { name: "5-hour 0% Weekly 18%" }, { timeout: 6000 }),
    ).toBeVisible();
  });

  it("shows no usage limits in a Demo agent session's message box", async () => {
    startSessionsRust({
      sessions: [sessionNamed("session-1", "Hi", "playground", "demo")],
      usageLimits: plan,
    });
    renderApp("/session/session-1");
    const area = await messageBoxArea();

    await screen.findByRole("heading", { level: 1, name: "Hi" });
    expect(within(area).queryByText(/5-hour/u)).toBeNull();
  });

  it("shows how full a Claude session's context window is, and follows its replies", async () => {
    const user = userEvent.setup();
    const contextWindow: ContextWindow = {
      used: 26_000,
      size: 200_000,
      percent: 13,
      compactsAt: 167_000,
      parts: [{ name: "Messages", tokens: 10_000, kind: "used" }],
    };
    const rust = startSessionsRust({ sessions: [{ ...answeredClaudeSession(), contextWindow }] });
    renderApp("/session/session-1");
    const area = await messageBoxArea();
    expect(await within(area).findByRole("button", { name: "Context 13%" })).toBeVisible();

    await user.type(within(area).getByRole("textbox", { name: "Message" }), "More{Enter}");
    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    rust.emit({ type: "finished", turnId: "turn-2" });
    rust.emit({
      type: "contextWindowChanged",
      turnId: "turn-2",
      contextWindow: { ...contextWindow, used: 40_000, percent: 20 },
    });

    expect(await within(area).findByRole("button", { name: "Context 20%" })).toBeVisible();
  });

  it("shows the usage limits on the welcome screen while Claude is chosen", async () => {
    startSessionsRust({ newSession: { agent: "claude" }, usageLimits: plan });
    renderApp();

    expect(await screen.findByRole("button", { name: "5-hour 42% Weekly 18%" })).toBeVisible();
  });
});
