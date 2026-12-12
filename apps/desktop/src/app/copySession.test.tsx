import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Catalog, Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const catalog: Catalog = { terminalCommands: [], models: [], commands: [] };

/** A Claude session Claude has answered once. */
function answered(): Session {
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
        items: [{ type: "text", id: "turn-1-text", text: "Fixed." }],
      },
    ],
  };
}

async function open(
  sessions: Session[] = [answered()],
  failing: NonNullable<Parameters<typeof startSessionsRust>[0]>["failing"] = {},
) {
  const rust = startSessionsRust({ sessions, catalog, failing });
  const user = userEvent.setup();
  const history = createMemoryHistory({ initialEntries: ["/session/session-1"] });
  render(<App history={history} />);
  const box = await screen.findByRole("textbox", { name: "Message" });
  await screen.findByRole("button", { name: /^Model:/ });
  return { rust, user, box, history };
}

/** The titles of the Playground's sessions in the sidebar, the newest first. */
function playgroundRows(): string[] {
  const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
  const section = within(sidebar).getByRole("heading", { name: "Playground" }).closest("section");
  if (!section) throw new Error("no section for the Playground");
  return within(section)
    .queryAllByRole("link")
    .map((link) => link.textContent ?? "");
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useSessionDialogsStore.setState(useSessionDialogsStore.getInitialState());
});

describe("copying a session (ADR 0076)", () => {
  it("/branch copies the session into a linked session with its name, and opens it", async () => {
    const { rust, user, box, history } = await open();

    await user.type(box, "/branch Try tabs{Enter}");

    await waitFor(() => {
      expect(history.location.pathname).toBe("/session/session-2");
    });
    expect(rust.callsTo("copy_session")).toEqual([{ fromId: "session-1", name: "Try tabs" }]);
    expect(await screen.findByRole("heading", { name: "Try tabs" })).toBeInTheDocument();
    expect(screen.getByText("Fixed.")).toBeInTheDocument();
    expect(playgroundRows()).toEqual(["Try tabs", "Fix the build"]);
    expect(rust.sent()).toHaveLength(0);
  });

  it("/fork copies the session, stays, and sends its prompt in the copy", async () => {
    const { rust, user, box, history } = await open();

    await user.type(box, "/fork Open a draft pull request{Enter}");

    await waitFor(() => {
      expect(rust.sent()).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            sessionId: "session-2",
            text: "Open a draft pull request",
          }),
        }),
      ]);
    });
    expect(rust.callsTo("copy_session")).toEqual([
      { fromId: "session-1", name: "Fix the build (copy)" },
    ]);
    expect(history.location.pathname).toBe("/session/session-1");
    expect(box).toHaveValue("");
    const notice = await screen.findByText("Copied to “Fix the build (copy)”.");
    await user.click(within(notice.closest("li") ?? notice).getByRole("button", { name: "Open" }));
    await waitFor(() => {
      expect(history.location.pathname).toBe("/session/session-2");
    });
  });

  it("/fork keeps its message in the copy's message box when it is not sent, with Open", async () => {
    const { rust, user, box, history } = await open([answered()], {
      send_message: "ARD-AGT-002",
    });

    await user.type(box, "/fork Open a draft pull request{Enter}");

    const notice = await screen.findByText(
      "Copied to “Fix the build (copy)”. Your message was not sent: it waits in that session's message box.",
    );
    expect(rust.callsTo("copy_session")).toHaveLength(1);
    expect(history.location.pathname).toBe("/session/session-1");
    expect(box).toHaveValue("");
    await user.click(within(notice.closest("li") ?? notice).getByRole("button", { name: "Open" }));
    await waitFor(() => {
      expect(history.location.pathname).toBe("/session/session-2");
    });
    expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue(
      "Open a draft pull request",
    );
  });

  it("names a copy of a long-named session within a name's 100 characters, whole characters only", async () => {
    // 100 characters, counted as Rust counts them, with a family emoji of 5 where the name is cut.
    const family = "👨‍👩‍👧";
    const title = `${"a".repeat(90)}${family}${"b".repeat(5)}`;
    const { rust, user, box } = await open([{ ...answered(), title }]);

    await user.type(box, "/fork{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("copy_session")).toEqual([
        { fromId: "session-1", name: `${"a".repeat(90)}… (copy)` },
      ]);
    });
    expect(await screen.findByText(`Copied to “${"a".repeat(90)}… (copy)”.`)).toBeInTheDocument();
  });

  it("/branch with a name longer than a name can be says so, and keeps the command", async () => {
    const { rust, user, box, history } = await open();
    const command = `/branch ${"x".repeat(101)}`;

    await user.click(box);
    await user.paste(command);
    await user.keyboard("{Enter}");

    expect(await screen.findByText(/That name cannot be used/)).toBeInTheDocument();
    expect(rust.callsTo("copy_session")).toHaveLength(1);
    expect(history.location.pathname).toBe("/session/session-1");
    expect(box).toHaveValue(command);
  });

  it("/fork alone copies the session and sends nothing", async () => {
    const { rust, user, box, history } = await open();

    await user.type(box, "/fork{Enter}");

    expect(await screen.findByText("Copied to “Fix the build (copy)”.")).toBeInTheDocument();
    expect(rust.callsTo("copy_session")).toHaveLength(1);
    expect(history.location.pathname).toBe("/session/session-1");
    expect(rust.sent()).toHaveLength(0);
  });

  it("Copy to linked session in the session's menu opens a copy", async () => {
    const { rust, user, history } = await open();

    await user.click(screen.getByRole("button", { name: "Session actions" }));
    await user.click(await screen.findByRole("menuitem", { name: /Copy to linked session/ }));

    await waitFor(() => {
      expect(history.location.pathname).toBe("/session/session-2");
    });
    expect(rust.callsTo("copy_session")).toEqual([
      { fromId: "session-1", name: "Fix the build (copy)" },
    ]);
  });

  it("says there is nothing to copy before Claude has answered", async () => {
    const empty = sessionNamed("session-1", "Fix the build", "playground", "claude");
    const { rust, user, box, history } = await open([empty]);

    await user.type(box, "/branch{Enter}");

    expect(
      await screen.findByText("Nothing to copy yet. Send a message first."),
    ).toBeInTheDocument();
    expect(history.location.pathname).toBe("/session/session-1");
    expect(rust.sent()).toHaveLength(0);
  });
});
