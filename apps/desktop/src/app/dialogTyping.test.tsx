import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import { page, userEvent as realInput } from "vitest/browser";

import type { Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const project = folderProject("arden", "arden", true);

/** A session with a message to rewind to. */
const session: Session = {
  ...sessionNamed("session-1", "Fix the build", project.id, "claude"),
  turns: [
    {
      id: "turn-1",
      prompt: "Write notes.txt",
      origin: { kind: "message" },
      startedAt: "2026-10-03T09:00:00Z",
      status: "done",
      items: [{ type: "text", id: "turn-1-text", text: "Done." }],
      canRewind: true,
    },
  ],
};

/** The app with a session open and the focus in its message box, as while writing a message. */
async function writeInSession() {
  const rust = startSessionsRust({ folders: [project], sessions: [session] });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("feed", { name: "Messages" });
  const message = screen.getByRole("textbox", { name: "Message" });
  message.focus();
  return { rust, message };
}

/**
 * Holds back every animation frame the page asks for, as a busy window does, until the function it
 * returns lets them come.
 */
function holdFrames(): () => void {
  const held: FrameRequestCallback[] = [];
  const frames = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback) => held.push(callback));
  onTestFinished(() => {
    frames.mockRestore();
  });
  return () => {
    frames.mockRestore();
    for (const callback of held) callback(performance.now());
  };
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useSessionDialogsStore.setState(useSessionDialogsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("typing as a dialog opens, before the window draws its next frame (#428)", () => {
  it("runs what is typed after Ctrl+K in the command palette, and sends the agent nothing", async () => {
    const { rust, message } = await writeInSession();
    const letFramesCome = holdFrames();

    await realInput.keyboard("{Control>}k{/Control}keyboard sh{Enter}");

    expect(message).toHaveValue("");
    expect(rust.sent()).toEqual([]);
    letFramesCome();
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it.each([
    { dialog: "Command palette", keys: "{Control>}k{/Control}", role: "combobox" },
    { dialog: "Keyboard shortcuts", keys: "{Control>}/{/Control}", role: "searchbox" },
    { dialog: "Rename session", keys: "{F2}", role: "textbox" },
    { dialog: "Rewind", keys: "/rewind{Escape}{Enter}", role: "combobox" },
  ])("puts every letter in the text field of $dialog", async ({ dialog, keys, role }) => {
    const { message } = await writeInSession();
    const letFramesCome = holdFrames();

    await realInput.keyboard(keys);
    const opened = await screen.findByRole("dialog", { name: dialog });
    await realInput.keyboard("zoom");

    const field = within(opened).getByRole(role);
    expect(field).toHaveValue("zoom");
    expect(message).toHaveValue("");
    letFramesCome();
    await realInput.keyboard("ing");
    expect(field).toHaveValue("zooming");
  });

  it("puts none of it in the message box when the dialog is a confirmation", async () => {
    const { rust, message } = await writeInSession();
    await realInput.keyboard("{Control>}k{/Control}delete session");
    const letFramesCome = holdFrames();

    await realInput.keyboard("{Enter}");
    const confirmation = await screen.findByRole("alertdialog", { name: "Delete this session?" });
    await realInput.keyboard("zoom");

    expect(within(confirmation).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(message).toHaveValue("");
    await realInput.keyboard("{Enter}");
    letFramesCome();
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(rust.callsTo("delete_session")).toEqual([]);
    expect(rust.sent()).toEqual([]);
  });
});
