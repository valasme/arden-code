import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { BackgroundWork, Catalog, Session } from "@/ipc/bindings";
import { useDraftsStore } from "@/state/drafts";
import { useFolderRequestsStore } from "@/state/folderRequests";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import {
  animationsDone,
  expectFadesOutWithItsWords,
  holdFrames,
  menuClosed,
} from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const catalog: Catalog = {
  terminalCommands: [],
  commands: [],
  models: [
    {
      value: "default",
      displayName: "Default (recommended)",
      description: "Opus 5.5",
      resolvedModel: "claude-opus-5-5",
      efforts: ["low", "medium", "high", "extraHigh", "max"],
    },
    {
      value: "sonnet",
      displayName: "Sonnet",
      description: "Sonnet 5.5",
      resolvedModel: "claude-sonnet-5-5",
      efforts: ["low", "medium", "high", "extraHigh", "max"],
    },
  ],
};

/** A Claude session whose one message Claude answered, starting background work. */
function claudeSession(): Session {
  return {
    ...sessionNamed("session-1", "Fix the build", "playground", "claude"),
    turns: [
      {
        id: "turn-1",
        prompt: "Fix the build",
        origin: { kind: "message" },
        startedAt: "2026-10-03T09:00:00Z",
        status: "done",
        canRewind: true,
        items: [{ type: "text", id: "turn-1-text", text: "Started the server." }],
      },
    ],
  };
}

/** A folder the person trusts already, so adding it asks nothing else. */
const shared = { ...folderProject("folder-9", "shared", true), path: "C:\\Work\\shared" };

const startedAt = new Date().toISOString();
/** The dev server and a review run in the background. */
const work: BackgroundWork = {
  running: [
    { id: "t-server", description: "npm run dev", kind: "command", startedAt },
    { id: "t-review", description: "Review the diff", kind: "subagent", startedAt },
  ],
  finished: [],
};

type Options = NonNullable<Parameters<typeof startSessionsRust>[0]>;
type User = ReturnType<typeof userEvent.setup>;

async function open(options: Options = {}) {
  const rust = startSessionsRust({
    sessions: [claudeSession()],
    catalog,
    backgroundWork: { "session-1": work },
    ...options,
  });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  const box = await screen.findByRole("textbox", { name: "Message" });
  // A Claude session's menus come a moment after the page.
  await screen.findByRole("button", { name: /^Model:/ });
  if (options.backgroundWork === undefined) {
    await screen.findByRole("button", { name: "2 in the background" });
  }
  return { rust, user, box };
}

/** The dialog that says what an action stops. */
const stopsDialog = () => screen.findByRole("alertdialog", { name: "Start Claude Code again?" });

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useDraftsStore.setState(useDraftsStore.getInitialState());
  useFolderRequestsStore.setState(useFolderRequestsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Background work is not stopped by accident (ADR 0077)", () => {
  it("fades the question out as it closes, with what it says still in it", async () => {
    const { user, box } = await open();
    await user.type(box, "/restart{Enter}");

    await expectFadesOutWithItsWords(user, await stopsDialog());
  });

  it("/restart asks first while background work runs; Cancel keeps the command in the box", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/restart{Enter}");

    const dialog = await stopsDialog();
    expect(dialog).toHaveAccessibleDescription("This stops 2 background tasks.");
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    });
    await animationsDone(dialog);
    await expectNoAccessibilityViolations(document.body);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(box).toHaveValue("/restart");
    expect(rust.callsTo("restart_agent")).toEqual([]);

    await user.click(box);
    await user.keyboard("{Enter}");
    await user.click(within(await stopsDialog()).getByRole("button", { name: "Continue" }));

    expect(
      await screen.findByText("Claude Code starts again, with any update, at your next message."),
    ).toBeInTheDocument();
    expect(rust.callsTo("restart_agent")).toEqual([{ sessionId: "session-1" }]);
    expect(rust.callsTo("live_background_tasks")).toContainEqual({
      sessionId: "session-1",
      nextMessage: false,
    });
    await waitFor(() => {
      expect(box).toHaveValue("");
    });
  });

  /** The ways to ask to add a folder or move the session to one: typed, from its menu, or the palette. */
  const folderRoutes = {
    // Cancel keeps the command in the box (ADR 0077), so asking again is Enter.
    "the message box": async (user: User, box: HTMLElement, command: string) => {
      await user.click(box);
      if (!(box instanceof HTMLTextAreaElement)) throw new Error("the message box is a text area");
      if (box.value === "") await user.type(box, `${command} ../shared`);
      expect(box).toHaveValue(`${command} ../shared`);
      await user.keyboard("{Enter}");
    },
    "the session's menu": async (user: User, _box: HTMLElement, command: string) => {
      await user.click(screen.getByRole("button", { name: "Session actions" }));
      const item = command === "/add-dir" ? /^Add folder…/ : /^Move to folder…/;
      await user.click(await screen.findByRole("menuitem", { name: item }));
    },
    "the command palette": async (user: User, _box: HTMLElement, command: string) => {
      await user.keyboard("{Control>}k{/Control}");
      const palette = await screen.findByRole("dialog", { name: "Command palette" });
      const option = command === "/add-dir" ? /Add folder…/ : /Move to folder…/;
      await user.click(within(palette).getByRole("option", { name: option }));
    },
  };

  describe.each(Object.entries(folderRoutes))("from %s", (_route, ask) => {
    it.each([
      [
        "/add-dir",
        "add_folder",
        "Added C:\\Work\\shared. Claude can use it from your next message.",
      ],
      ["/cd", "move_to_folder", "Moved to shared. Claude works there from your next message."],
    ])(
      "%s asks first while background work runs; Cancel changes nothing",
      async (command, changes, done) => {
        const { rust, user, box } = await open({
          typedFolders: { "../shared": shared },
          pickedFolder: shared,
        });

        await ask(user, box, command);
        await user.click(within(await stopsDialog()).getByRole("button", { name: "Cancel" }));
        await waitFor(() => {
          expect(screen.queryByRole("alertdialog")).toBeNull();
        });
        // Asked before any folder is chosen, so Cancel leaves nothing half done.
        expect(rust.callsTo("resolve_folder")).toEqual([]);
        expect(rust.callsTo("pick_folder")).toEqual([]);
        expect(rust.callsTo(changes)).toEqual([]);

        // The menu can outlast the dialog. Its items still have the same names as it fades out.
        await menuClosed();
        await ask(user, box, command);
        await user.click(within(await stopsDialog()).getByRole("button", { name: "Continue" }));

        expect(await screen.findByText(done)).toBeInTheDocument();
        expect(rust.callsTo(changes)).toEqual([{ sessionId: "session-1", projectId: "folder-9" }]);
        expect(rust.sent()).toHaveLength(0);
      },
    );
  });

  it("asks Rust, not the page, how much work runs: work the page has not heard of yet asks too (#298)", async () => {
    const { rust, user, box } = await open({ backgroundWork: {} });
    // Rust knows of work whose news has not reached the page.
    rust.startWorkUntold("session-1", { running: [work.running[0]!], finished: [] });

    await user.type(box, "/restart{Enter}");

    const dialog = await stopsDialog();
    expect(dialog).toHaveAccessibleDescription("This stops 1 background task.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(rust.callsTo("restart_agent")).toEqual([]);
  });

  it("asks again when more work started while it asked, so Continue stops only what it said (#298)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/restart{Enter}");
    const first = await stopsDialog();
    expect(first).toHaveAccessibleDescription("This stops 2 background tasks.");
    rust.startWorkUntold("session-1", {
      running: [
        ...work.running,
        { id: "t-tests", description: "npm test --watch", kind: "command", startedAt },
      ],
      finished: [],
    });
    await user.click(within(first).getByRole("button", { name: "Continue" }));

    await waitFor(async () => {
      expect(await stopsDialog()).toHaveAccessibleDescription("This stops 3 background tasks.");
    });
    expect(rust.callsTo("restart_agent")).toEqual([]);
    await user.click(within(await stopsDialog()).getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      expect(rust.callsTo("restart_agent")).toEqual([{ sessionId: "session-1" }]);
    });
  });

  /** The ways to archive the open session: its menu, its row's menu in the sidebar, or the palette. */
  const archiveRoutes = {
    "the session's menu": async (user: User) => {
      await user.click(screen.getByRole("button", { name: "Session actions" }));
      await user.click(await screen.findByRole("menuitem", { name: /^Archive/ }));
    },
    "its row in the sidebar": async (user: User) => {
      const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
      await user.click(within(sidebar).getByRole("button", { name: "Actions for Fix the build" }));
      await user.click(await screen.findByRole("menuitem", { name: /^Archive/ }));
    },
    "the command palette": async (user: User) => {
      await user.keyboard("{Control>}k{/Control}");
      const palette = await screen.findByRole("dialog", { name: "Command palette" });
      await user.click(within(palette).getByRole("option", { name: /Archive session/ }));
    },
  };

  it.each(Object.entries(archiveRoutes))(
    "archiving from %s asks first while background work runs; Cancel keeps the session (#298)",
    async (_route, archive) => {
      const { rust, user } = await open();

      await archive(user);
      const dialog = await screen.findByRole("alertdialog", { name: "Archive this session?" });
      expect(dialog).toHaveAccessibleDescription("This stops 2 background tasks.");
      await waitFor(() => {
        expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
      });
      await animationsDone(dialog);
      await expectNoAccessibilityViolations(document.body);
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      expect(rust.callsTo("set_session_archived")).toEqual([]);

      await menuClosed();
      await archive(user);
      await user.click(
        within(await screen.findByRole("alertdialog", { name: "Archive this session?" })).getByRole(
          "button",
          { name: "Archive" },
        ),
      );

      expect(await screen.findByText("Session archived")).toBeInTheDocument();
      expect(rust.callsTo("set_session_archived")).toEqual([{ id: "session-1", archived: true }]);
    },
  );

  it("archiving with nothing in the background archives at once (#298)", async () => {
    const { rust, user } = await open({ backgroundWork: {} });

    await archiveRoutes["the session's menu"](user);

    expect(await screen.findByText("Session archived")).toBeInTheDocument();
    expect(rust.callsTo("set_session_archived")).toEqual([{ id: "session-1", archived: true }]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("the question keeps the focus when the list it was asked from is late to take it (#445)", async () => {
    const { rust, user } = await open({
      sessions: [{ ...claudeSession(), addedFolders: ["C:\\Work\\shared"] }],
    });
    const letFramesCome = holdFrames();
    await user.click(await screen.findByRole("button", { name: "+1 folder" }));
    const list = await screen.findByRole("list", { name: "Added folders" });

    await user.click(within(list).getByRole("button", { name: "Remove C:\\Work\\shared" }));
    const dialog = await stopsDialog();
    letFramesCome();

    await animationsDone(dialog);
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    // Enter answers the question, and is no second press on Remove behind it.
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(rust.callsTo("remove_folder")).toEqual([]);
  });

  it("removing an added folder asks first; Cancel keeps the folder", async () => {
    const { rust, user } = await open({
      sessions: [{ ...claudeSession(), addedFolders: ["C:\\Work\\shared"] }],
    });
    await user.click(await screen.findByRole("button", { name: "+1 folder" }));
    const list = await screen.findByRole("list", { name: "Added folders" });
    const remove = within(list).getByRole("button", { name: "Remove C:\\Work\\shared" });

    await user.click(remove);
    const dialog = await stopsDialog();
    expect(dialog).toHaveAccessibleDescription("This stops 2 background tasks.");
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    });
    await animationsDone(dialog);
    await expectNoAccessibilityViolations(document.body);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    // The folder stays where it was, and so does the person.
    expect(rust.callsTo("remove_folder")).toEqual([]);
    expect(list).toBeInTheDocument();
    await waitFor(() => {
      expect(remove).toHaveFocus();
    });

    await user.click(remove);
    await user.click(within(await stopsDialog()).getByRole("button", { name: "Continue" }));

    expect(
      await screen.findByText(
        "Removed C:\\Work\\shared. Claude works without it from your next message.",
      ),
    ).toBeInTheDocument();
    expect(rust.callsTo("remove_folder")).toEqual([
      { sessionId: "session-1", folder: "C:\\Work\\shared" },
    ]);
    expect(rust.callsTo("live_background_tasks")).toContainEqual({
      sessionId: "session-1",
      nextMessage: false,
    });
  });

  it("a rewind of the turns asks first; one of the files only does not", async () => {
    const { rust, user } = await open();
    const rewindDialog = async () => {
      // The one before has the same name until it has faded out.
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      await menuClosed();
      await user.click(await screen.findByRole("button", { name: "Actions for “Fix the build”" }));
      await user.click(
        within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Rewind to here…" }),
      );
      const dialog = await screen.findByRole("alertdialog", { name: "Rewind to here?" });
      await within(dialog).findByRole("list", { name: /turns? go/ });
      return dialog;
    };

    await user.click(within(await rewindDialog()).getByRole("button", { name: "Rewind" }));
    await user.click(within(await stopsDialog()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(rust.callsTo("rewind_session")).toEqual([]);

    const filesOnly = await rewindDialog();
    await user.click(within(filesOnly).getByRole("radio", { name: /Files only/ }));
    await user.click(within(filesOnly).getByRole("button", { name: "Rewind" }));
    await waitFor(() => {
      expect(rust.callsTo("rewind_session")).toEqual([
        { sessionId: "session-1", turnId: "turn-1", scope: "filesOnly" },
      ]);
    });
    expect(screen.queryByRole("alertdialog", { name: "Start Claude Code again?" })).toBeNull();

    await user.click(within(await rewindDialog()).getByRole("button", { name: "Rewind" }));
    await user.click(within(await stopsDialog()).getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(rust.callsTo("rewind_session")).toContainEqual({
        sessionId: "session-1",
        turnId: "turn-1",
        scope: "turnsAndFiles",
      });
    });
  });

  it("a message after a change of model asks first; Cancel keeps it in the box", async () => {
    const { rust, user, box } = await open();
    await user.click(await screen.findByRole("button", { name: "Model: Default" }));
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    await user.click(within(menu).getByRole("menuitemradio", { name: /^Sonnet/ }));
    await menuClosed();
    await screen.findByRole("button", { name: "Model: Sonnet" });

    await user.type(box, "Is the server up?{Enter}");
    const dialog = await stopsDialog();
    expect(dialog).toHaveAccessibleDescription("This stops 2 background tasks.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(box).toHaveValue("Is the server up?");
    expect(rust.sent()).toHaveLength(0);

    await user.click(box);
    await user.keyboard("{Enter}");
    await user.click(within(await stopsDialog()).getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(rust.callsTo("send_message")).toMatchObject([{ text: "Is the server up?" }]);
    expect(rust.callsTo("live_background_tasks")).toContainEqual({
      sessionId: "session-1",
      nextMessage: true,
    });
    await waitFor(() => {
      expect(box).toHaveValue("");
    });
  });

  it("a message that keeps the same Claude Code is sent at once", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "Is the server up?{Enter}");

    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(rust.callsTo("live_background_tasks")).toEqual([
      { sessionId: "session-1", nextMessage: true },
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("/restart with nothing in the background restarts at once", async () => {
    const { rust, user, box } = await open({ backgroundWork: {} });

    await user.type(box, "/restart{Enter}");

    expect(
      await screen.findByText("Claude Code starts again, with any update, at your next message."),
    ).toBeInTheDocument();
    expect(rust.callsTo("restart_agent")).toEqual([{ sessionId: "session-1" }]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
