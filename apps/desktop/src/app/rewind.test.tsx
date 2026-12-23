import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Session, Turn } from "@/ipc/bindings";
import { useDraftsStore } from "@/state/drafts";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";
import { settled } from "@/test/settled";
import { betweenPixelsAt } from "@/test/wholePixels";

import { App } from "./App";

import "@/styles/global.css";

const project = folderProject("arden", "arden", true);

function turn(n: number, prompt: string, extra: Partial<Turn> = {}): Turn {
  return {
    id: `turn-${n}`,
    prompt,
    origin: { kind: "message" },
    startedAt: `2026-10-03T09:0${n}:00Z`,
    status: "done",
    items: [{ type: "text", id: `turn-${n}-text`, text: `Reply ${n}.` }],
    canRewind: true,
    ...extra,
  };
}

/** A Claude session of the `arden` folder with three messages, the first sent before the ids. */
function claudeSession(extra: Partial<Session> = {}): Session {
  return {
    ...sessionNamed("session-1", "Fix the build", project.id, "claude"),
    turns: [
      turn(1, "Look at the build", { canRewind: false }),
      turn(2, "Write notes.txt with one\nand more"),
      turn(3, "Write notes.txt with two"),
    ],
    ...extra,
  };
}

type Options = NonNullable<Parameters<typeof startSessionsRust>[0]>;

async function open(options: Options = {}) {
  const rust = startSessionsRust({
    folders: [project],
    sessions: [claudeSession()],
    ...options,
  });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("feed", { name: "Messages" });
  return { rust, user };
}

/** The menu of the message that says `prompt`, opened. */
async function openMenuOf(user: ReturnType<typeof userEvent.setup>, prompt: string) {
  await user.click(await screen.findByRole("button", { name: `Actions for “${prompt}”` }));
  return screen.findByRole("menu");
}

/** Opens the dialog for the second message, and waits for the dry run. */
async function dialogFor(options: Options) {
  const opened = await open(options);
  const menu = await openMenuOf(opened.user, "Write notes.txt with one");
  await opened.user.click(within(menu).getByRole("menuitem", { name: "Rewind to here…" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Rewind to here?" });
  await within(dialog).findByRole("list", { name: /turns? go/ });
  return { ...opened, dialog };
}

/** Waits until the dialog has faded out: until then, the turns it lists are on the page too. */
const dialogGone = () =>
  waitFor(() => {
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

const reads = (rust: ReturnType<typeof startSessionsRust>) =>
  rust.calls.filter(({ command }) => command === "project_changes").length;
const changes = () => ({ state: "files" as const, files: [] });

/** Sends a slash command from the message box. */
async function slash(user: ReturnType<typeof userEvent.setup>, text: string) {
  const box = screen.getByRole("textbox", { name: "Message" });
  await user.click(box);
  await user.keyboard(text);
  // The list of slash commands would take Enter: Escape closes it first.
  await user.keyboard("{Escape}{Enter}");
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useDraftsStore.setState(useDraftsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Rewind (ADR 0071)", () => {
  it("opens the dialog from Rewind to here… in a message's menu, with what each choice takes back", async () => {
    const { rust, user } = await open({
      rewindPreview: () => ({
        turnIds: ["turn-2", "turn-3"],
        turnsRefusal: null,
        files: {
          kind: "rewindable",
          files: ["notes.txt", "src/main.rs"],
          insertions: 3,
          deletions: 7,
        },
      }),
    });

    const menu = await openMenuOf(user, "Write notes.txt with one");
    await user.click(within(menu).getByRole("menuitem", { name: "Rewind to here…" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Rewind to here?" });
    expect(rust.callsTo("preview_rewind")).toEqual([{ sessionId: "session-1", turnId: "turn-2" }]);
    const turnsGoing = await within(dialog).findByRole("list", { name: "2 turns go" });
    const choices = within(dialog).getByRole("radiogroup", { name: "What to rewind" });
    expect(within(choices).getAllByRole("radio")).toHaveLength(3);
    expect(within(choices).getByRole("radio", { name: /Turns and files/ })).toBeChecked();
    expect(within(choices).getByRole("radio", { name: /Turns only/ })).toBeEnabled();
    expect(within(choices).getByRole("radio", { name: /Files only/ })).toBeEnabled();
    expect(
      within(turnsGoing)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Write notes.txt with one", "Write notes.txt with two"]);
    const files = within(dialog).getByRole("list", {
      name: "2 files go back, 3 lines added, 7 lines removed",
    });
    expect(
      within(files)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["notes.txt", "src/main.rs"]);
    expect(dialog).toHaveTextContent(
      "Only Claude's file edits are restored, not changes from commands it ran or from you.",
    );
    expect(dialog).toHaveTextContent("This can't be undone.");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "Rewind" })).toBeEnabled();
    await animationsDone(dialog);
    await expectNoAccessibilityViolations(document.body);
  });

  it("dims Rewind to here… and says why, for a message sent before the ids were kept", async () => {
    const { rust, user } = await open();

    const menu = await openMenuOf(user, "Look at the build");
    const item = within(menu).getByRole("menuitem", { name: /^Rewind to here…/ });

    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleName(
      "Rewind to here… Sent before Arden Code kept what a rewind needs.",
    );
    await user.click(item);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(rust.callsTo("preview_rewind")).toEqual([]);
    await animationsDone(menu);
    await expectNoAccessibilityViolations(document.body);
  });

  it.each([
    [
      "while Claude is replying",
      { status: "running" as const, items: [] },
      "Not while Claude is replying.",
    ],
    [
      "while Claude waits for an answer",
      {
        status: "running" as const,
        items: [
          {
            type: "approval" as const,
            id: "turn-3-approval",
            toolCallId: null,
            action: "runCommand" as const,
            subject: "npm test",
            detail: null,
            rule: null,
            state: "waiting" as const,
          },
        ],
      },
      "Not while Claude waits for your answer.",
    ],
  ])("dims Rewind to here… %s", async (_when, last, reason) => {
    const session = claudeSession();
    Object.assign(session.turns[2] ?? {}, last);
    const { user } = await open({ sessions: [session] });

    const menu = await openMenuOf(user, "Write notes.txt with one");

    const item = within(menu).getByRole("menuitem", { name: /^Rewind to here…/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleName(`Rewind to here… ${reason}`);
  });

  it("dims Rewind to here… in an archived session", async () => {
    const { user } = await open({
      sessions: [claudeSession({ archivedAt: "2026-10-04T09:00:00Z" })],
    });

    const menu = await openMenuOf(user, "Write notes.txt with two");

    expect(within(menu).getByRole("menuitem", { name: /^Rewind to here…/ })).toHaveAccessibleName(
      "Rewind to here… An archived session cannot be rewound.",
    );
  });

  it("gives a Demo session's messages no menu", async () => {
    startSessionsRust({
      folders: [project],
      sessions: [{ ...claudeSession(), agent: "demo" }],
    });
    render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
    await screen.findByText("Write notes.txt with two");

    expect(screen.queryByRole("button", { name: /^Actions for “/ })).not.toBeInTheDocument();
  });

  it("offers only the files when the turns cannot go, and says why", async () => {
    const { dialog } = await dialogFor({
      rewindPreview: () => ({
        turnIds: ["turn-2", "turn-3"],
        turnsRefusal: "noResumePoint",
        files: { kind: "rewindable", files: ["notes.txt"], insertions: 1, deletions: 1 },
      }),
    });

    const turnsAndFiles = within(dialog).getByRole("radio", { name: /Turns and files/ });
    const turnsOnly = within(dialog).getByRole("radio", { name: /Turns only/ });
    expect(turnsAndFiles).toBeDisabled();
    expect(turnsOnly).toBeDisabled();
    expect(turnsOnly).toHaveAccessibleName(
      "Turns only Not possible: Claude cannot carry on from the message before, which was sent before Arden Code kept what a rewind needs, or stopped before Claude answered.",
    );
    expect(within(dialog).getByRole("radio", { name: /Files only/ })).toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Rewind" })).toBeEnabled();
  });

  it.each([
    [{ kind: "noCheckpoint" as const }, "Claude Code kept no copy of the files for this message."],
    [{ kind: "checkpointsOff" as const }, "Claude Code's file checkpointing setting is off."],
    [
      { kind: "refused" as const, reason: "No file checkpoint found for this message." },
      "Claude Code says “No file checkpoint found for this message.”",
    ],
    [
      { kind: "unreachable" as const, code: "ARD-AGT-007" as const, details: "" },
      "Claude Code is not installed.",
    ],
  ])("offers only the turns when the files cannot go back (%o)", async (refusal, reason) => {
    const { dialog } = await dialogFor({
      rewindPreview: () => ({
        turnIds: ["turn-2", "turn-3"],
        turnsRefusal: null,
        files: { kind: "notRewindable", refusal },
      }),
    });

    expect(within(dialog).getByRole("radio", { name: /Turns and files/ })).toBeDisabled();
    const filesOnly = within(dialog).getByRole("radio", { name: /Files only/ });
    expect(filesOnly).toBeDisabled();
    expect(filesOnly).toHaveAccessibleName(`Files only Not possible: ${reason}`);
    expect(within(dialog).getByRole("radio", { name: /Turns only/ })).toBeChecked();
    expect(within(dialog).queryByRole("list", { name: /files? go back/ })).not.toBeInTheDocument();
  });

  it("offers nothing to rewind when neither can go", async () => {
    const { dialog } = await dialogFor({
      rewindPreview: () => ({
        turnIds: ["turn-2", "turn-3"],
        turnsRefusal: "conversationChanged",
        files: { kind: "notRewindable", refusal: { kind: "noCheckpoint" } },
      }),
    });

    for (const radio of within(dialog).getAllByRole("radio")) expect(radio).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Rewind" })).toBeDisabled();
  });

  it("rewinds the turns and files: the turns go, the message comes back into the box, and Changes is read again", async () => {
    useLayoutStore.getState().show("inspector", true);
    useDraftsStore.getState().setText("session-1", "half a thought");
    const { rust, user, dialog } = await dialogFor({ changes });
    await waitFor(() => {
      expect(reads(rust)).toBeGreaterThan(0);
    });
    const before = reads(rust);

    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));

    expect(rust.callsTo("rewind_session")).toEqual([
      { sessionId: "session-1", turnId: "turn-2", scope: "turnsAndFiles" },
    ]);
    const feed = screen.getByRole("feed", { name: "Messages" });
    await waitFor(() => {
      expect(within(feed).queryByText("Write notes.txt with two")).not.toBeInTheDocument();
    });
    expect(within(feed).getByText("Look at the build")).toBeVisible();
    const box = screen.getByRole("textbox", { name: "Message" });
    expect(box).toHaveValue("Write notes.txt with one\nand more\n\nhalf a thought");
    await waitFor(() => {
      expect(box).toHaveFocus();
    });
    await waitFor(() => {
      expect(reads(rust)).toBeGreaterThan(before);
    });
  });

  it("rewinds only the turns, leaving Changes alone", async () => {
    const { rust, user, dialog } = await dialogFor({});

    await user.click(within(dialog).getByRole("radio", { name: /Turns only/ }));
    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));

    expect(rust.callsTo("rewind_session")).toEqual([
      { sessionId: "session-1", turnId: "turn-2", scope: "turnsOnly" },
    ]);
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Write notes.txt with one\nand more",
      );
    });
  });

  it("rewinds only the files: the turns stay, a notice says so, and Changes is read again", async () => {
    useLayoutStore.getState().show("inspector", true);
    const { rust, user, dialog } = await dialogFor({ changes });
    await waitFor(() => {
      expect(reads(rust)).toBeGreaterThan(0);
    });
    const before = reads(rust);

    await user.click(within(dialog).getByRole("radio", { name: /Files only/ }));
    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));

    expect(
      await screen.findByText("The files went back to how they were. The turns stay."),
    ).toBeInTheDocument();
    expect(rust.callsTo("rewind_session")).toEqual([
      { sessionId: "session-1", turnId: "turn-2", scope: "filesOnly" },
    ]);
    await dialogGone();
    expect(screen.getByText("Write notes.txt with two")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    await waitFor(() => {
      expect(reads(rust)).toBeGreaterThan(before);
    });
  });

  it("says why when the rewind fails, and changes nothing", async () => {
    const { user, dialog } = await dialogFor({ failing: { rewind_session: "ARD-AGT-028" } });

    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));

    expect(
      await screen.findByText(/Claude Code did not rewind the files, so nothing was rewound/),
    ).toBeInTheDocument();
    await dialogGone();
    expect(screen.getByText("Write notes.txt with two")).toBeVisible();
    const box = screen.getByRole("textbox", { name: "Message" });
    expect(box).toHaveValue("");
    // Nothing came back into the box, so the focus has no reason to go there.
    expect(box).not.toHaveFocus();
  });

  it.each([
    ["ARD-AGT-029", /The files went back, but the turns could not be taken back/],
    ["ARD-AGT-044", /Claude Code did not say in time whether it put the files back/],
  ] as const)(
    "reads Changes again when the files may have gone back though the rewind failed (%s)",
    async (code, said) => {
      useLayoutStore.getState().show("inspector", true);
      const { rust, user, dialog } = await dialogFor({
        changes,
        failing: { rewind_session: code },
      });
      await waitFor(() => {
        expect(reads(rust)).toBeGreaterThan(0);
      });
      const before = reads(rust);
      const sessionReads = rust.callsTo("get_session").length;

      await user.click(within(dialog).getByRole("button", { name: "Rewind" }));

      expect(await screen.findByText(said)).toBeInTheDocument();
      await waitFor(() => {
        expect(reads(rust)).toBeGreaterThan(before);
      });
      expect(rust.callsTo("get_session").length).toBeGreaterThan(sessionReads);
      await dialogGone();
      expect(screen.getByText("Write notes.txt with two")).toBeVisible();
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    },
  );

  it("leaves Changes alone when nothing was rewound", async () => {
    useLayoutStore.getState().show("inspector", true);
    const { rust, user, dialog } = await dialogFor({
      changes,
      failing: { rewind_session: "ARD-AGT-028" },
    });
    await waitFor(() => {
      expect(reads(rust)).toBeGreaterThan(0);
    });
    const before = reads(rust);

    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));

    await screen.findByText(/Claude Code did not rewind the files, so nothing was rewound/);
    expect(reads(rust)).toBe(before);
  });

  it("says why when the dry run fails, and closes the dialog", async () => {
    const { user } = await open({ failing: { preview_rewind: "ARD-AGT-026" } });
    const menu = await openMenuOf(user, "Write notes.txt with one");

    await user.click(within(menu).getByRole("menuitem", { name: "Rewind to here…" }));

    expect(await screen.findByText(/The session was not rewound/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
  });
});

/** A long message, the `n`th. */
const said = (n: number) =>
  `Message ${n}: rewrite the session view so that a long transcript scrolls smoothly at every zoom, keeping the message box in place`;

/** A Claude session of `count` messages, each a long one, the first sent before the ids. */
function longSession(count: number): Session {
  return {
    ...sessionNamed("session-1", "Fix the build", project.id, "claude"),
    turns: Array.from({ length: count }, (_, index) =>
      turn(index + 1, said(index + 1), {
        id: `turn-${index + 1}`,
        startedAt: new Date(Date.UTC(2026, 9, 3, 9, index)).toISOString(),
        canRewind: index > 0,
      }),
    ),
  };
}

/** The dry run for a rewind to the second message of a long session, with `files` files. */
function longPreview(count: number, files: number) {
  return () => ({
    turnIds: Array.from({ length: count - 1 }, (_, index) => `turn-${index + 2}`),
    turnsRefusal: null,
    files: {
      kind: "rewindable" as const,
      files: Array.from(
        { length: files },
        (_, index) =>
          `apps/desktop/src/features/sessions/rewind/a-very-long-folder-name/component-${index}.test.tsx`,
      ),
      insertions: 1200,
      deletions: 870,
    },
  });
}

/**
 * Opens the rewind dialog through `/rewind`'s list, for the message that starts with `typed`: a
 * long session draws only its latest turns, so an early message's menu is not on the page.
 */
async function rewindFromTheList(user: ReturnType<typeof userEvent.setup>, typed: string) {
  await slash(user, "/rewind");
  await animationsDone(await screen.findByRole("dialog", { name: "Rewind" }));
  await user.keyboard(typed);
  await user.keyboard("{Enter}");
  return screen.findByRole("alertdialog", { name: "Rewind to here?" });
}

describe("The rewind dialog at large text sizes (#291)", () => {
  it("stays inside the smallest window at 200% with the longest preview, its buttons in view", async () => {
    await page.viewport(500, 560);
    const { user } = await open({
      sessions: [longSession(120)],
      rewindPreview: longPreview(120, 80),
      zoom: 200,
    });
    const dialog = await rewindFromTheList(user, "Message 2:");
    await within(dialog).findByRole("list", { name: "119 turns go" });
    await animationsDone(dialog);

    const box = dialog.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(box.right).toBeLessThanOrEqual(window.innerWidth);
    for (const name of ["Cancel", "Rewind"]) {
      const button = within(dialog).getByRole("button", { name }).getBoundingClientRect();
      expect(button.top).toBeGreaterThanOrEqual(box.top);
      expect(button.bottom).toBeLessThanOrEqual(box.bottom);
      expect(button.right).toBeLessThanOrEqual(box.right);
    }
    // What it says scrolls, in a region the keyboard reaches, and nothing runs off the side.
    const body = within(dialog).getByRole("group", { name: "Rewind to here?" });
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
    expect(body).toHaveAttribute("tabindex", "0");
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth);
    await expectNoAccessibilityViolations(document.body);
  });

  it("draws at most 100 of the turns and files that go, and says how many more", async () => {
    const { user } = await open({
      sessions: [longSession(301)],
      rewindPreview: longPreview(301, 250),
    });
    const dialog = await rewindFromTheList(user, "Message 2:");

    const turnsGoing = await within(dialog).findByRole("list", { name: "300 turns go" });
    expect(within(turnsGoing).getAllByRole("listitem")).toHaveLength(100);
    expect(within(turnsGoing).getAllByRole("listitem")[0]?.textContent).toMatch(/^Message 2:/);
    expect(dialog).toHaveTextContent("and 200 more");
    const files = within(dialog).getByRole("list", { name: /^250 files go back/ });
    expect(within(files).getAllByRole("listitem")).toHaveLength(100);
    expect(dialog).toHaveTextContent("and 150 more");
  });
});

describe("Where the focus goes from the rewind dialog (#291)", () => {
  it("goes back to the message's … button when the dialog is cancelled", async () => {
    const { user, dialog } = await dialogFor({});

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Actions for “Write notes.txt with one”" }),
      ).toHaveFocus();
    });
  });

  it("goes back to the message's … button when the rewind fails", async () => {
    const { user, dialog } = await dialogFor({ failing: { rewind_session: "ARD-AGT-028" } });

    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));

    await screen.findByText(/Claude Code did not rewind the files, so nothing was rewound/);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Actions for “Write notes.txt with one”" }),
      ).toHaveFocus();
    });
  });

  it("goes back to the message box, through /rewind's list, when the dialog it opened is cancelled", async () => {
    const { user } = await open();
    await slash(user, "/rewind");
    const list = await screen.findByRole("dialog", { name: "Rewind" });
    await animationsDone(list);
    await user.keyboard("ONE{Enter}");
    const dialog = await screen.findByRole("alertdialog", { name: "Rewind to here?" });
    await within(dialog).findByRole("list", { name: /turns? go/ });

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    });
  });

  it("goes back to the message box when /rewind's list is left with Esc", async () => {
    const { user } = await open();
    await slash(user, "/rewind");
    await animationsDone(await screen.findByRole("dialog", { name: "Rewind" }));

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    });
  });

  it("stays where the person put it when they went to another session before the rewind ended", async () => {
    const other = sessionNamed("session-2", "Write the docs", project.id, "claude");
    const { rust, user, dialog } = await dialogFor({
      sessions: [claudeSession(), other],
      holding: ["rewind_session"],
    });

    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));
    const row = within(screen.getByRole("complementary", { name: "Sidebar" })).getByRole("link", {
      name: "Write the docs",
    });
    await user.click(row);
    await screen.findByRole("heading", { name: "Write the docs" });
    // The other session's message box takes the focus as it opens; the person moves it on.
    row.focus();
    rust.release("rewind_session");

    await waitFor(() => {
      expect(useDraftsStore.getState().texts["session-1"]).toBe(
        "Write notes.txt with one\nand more",
      );
    });
    await settled();
    expect(row).toHaveFocus();
  });
});

describe("a message's menu, from a right click or the keyboard (#237)", () => {
  it("opens on a right click on the message", async () => {
    const { user } = await open();

    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getByText("Write notes.txt with two"),
    });

    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    expect(within(menu).getByRole("menuitem", { name: "Rewind to here…" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Actions for “Write notes.txt with two”" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it.each([
    ["Shift+F10", "{Shift>}{F10}{/Shift}"],
    ["the Menu key", "{ContextMenu}"],
  ])("opens with %s while the message has the focus, on its first item", async (_key, keys) => {
    const { user } = await open();
    const button = screen.getByRole("button", { name: "Actions for “Write notes.txt with two”" });
    button.focus();

    await user.keyboard(keys);

    const menu = await screen.findByRole("menu");
    await waitFor(() => {
      expect(within(menu).getByRole("menuitem", { name: "Rewind to here…" })).toHaveFocus();
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(button).toHaveFocus();
  });

  it("opens on Rewind to here… from the keyboard when it is dimmed too, so its reason is read", async () => {
    const { user } = await open();
    screen.getByRole("button", { name: "Actions for “Look at the build”" }).focus();

    await user.keyboard("{Shift>}{F10}{/Shift}");

    const menu = await screen.findByRole("menu");
    await waitFor(() => {
      expect(within(menu).getByRole("menuitem", { name: /^Rewind to here…/ })).toHaveFocus();
    });
  });

  it("leaves Copy to a right click on text selected in the message", async () => {
    await open();
    const message = screen.getByText("Write notes.txt with two");
    window.getSelection()?.selectAllChildren(message);

    // Sent as the browser sends it: a mouse press first would clear the selection.
    message.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
    );

    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    expect(within(menu).getByRole("menuitem", { name: "Copy" })).toBeVisible();
    expect(within(menu).queryByRole("menuitem", { name: "Rewind to here…" })).toBeNull();
    window.getSelection()?.removeAllRanges();
  });

  it("opens on a right click on the message when the selected text is elsewhere", async () => {
    const { user } = await open();
    window.getSelection()?.selectAllChildren(screen.getByText("Reply 1."));

    screen
      .getByText("Write notes.txt with two")
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));

    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    expect(within(menu).getByRole("menuitem", { name: "Rewind to here…" })).toBeVisible();
    window.getSelection()?.removeAllRanges();
    await user.keyboard("{Escape}");
  });
});

describe("/rewind (ADR 0071)", () => {
  it("lists your messages, the newest first, each by its first line and time", async () => {
    const { rust, user } = await open();

    await slash(user, "/rewind");

    const list = await screen.findByRole("dialog", { name: "Rewind" });
    const options = within(list).getAllByRole("option");
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^Write notes\.txt with two, \S/),
      expect.stringMatching(/^Write notes\.txt with one, \S/),
      null,
    ]);
    expect(options[1]?.textContent).toMatch(/^Write notes\.txt with one/);
    expect(options[1]).not.toHaveTextContent("and more");
    // A message sent before the ids were kept is listed, dimmed, with its reason.
    expect(options[2]).toHaveAttribute("aria-disabled", "true");
    expect(options[2]?.textContent).toMatch(
      /^Look at the buildSent before Arden Code kept what a rewind needs\. \S/,
    );
    expect(rust.sent()).toEqual([]);
    await animationsDone(list);
    await expectNoAccessibilityViolations(document.body);
  });

  it("rests on whole pixels, a fifth down the window, at any zoom and in any window (#437)", async () => {
    const { user } = await open();
    await slash(user, "/rewind");
    const list = await screen.findByRole("dialog", { name: "Rewind" });
    await animationsDone(list);
    const box = list.getBoundingClientRect();
    expect(box.left).toBeCloseTo(innerWidth - box.right, 0);
    expect(box.top).toBeCloseTo(innerHeight * 0.2, 0);

    expect(await betweenPixelsAt(() => list)).toEqual([]);
  });

  it("filters the messages by what is typed, and opens the dialog for the one chosen", async () => {
    const { rust, user } = await open();
    await slash(user, "/rewind");
    const list = await screen.findByRole("dialog", { name: "Rewind" });

    await user.keyboard("ONE");

    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alertdialog", { name: "Rewind to here?" })).toHaveTextContent(
      "Takes the session back to just before “Write notes.txt with one”.",
    );
    expect(rust.callsTo("preview_rewind")).toEqual([{ sessionId: "session-1", turnId: "turn-2" }]);
  });

  it("goes to a dimmed message with the arrows too, so its reason is read, but does not choose it (#404)", async () => {
    const { rust, user } = await open();
    await slash(user, "/rewind");
    const list = await screen.findByRole("dialog", { name: "Rewind" });
    const search = within(list).getByRole("combobox");
    const dimmed = within(list).getAllByRole("option")[2];

    await user.keyboard("{End}");
    expect(search).toHaveAttribute("aria-activedescendant", dimmed?.id);
    await user.keyboard("{Enter}");

    await animationsDone(list);
    expect(list).toBeVisible();
    expect(rust.callsTo("preview_rewind")).toEqual([]);
  });

  it.each(["/undo", "/checkpoint"])("opens the list for %s too", async (command) => {
    const { user } = await open();

    await slash(user, command);

    expect(await screen.findByRole("dialog", { name: "Rewind" })).toBeInTheDocument();
  });
});
