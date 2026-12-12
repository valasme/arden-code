import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import { useDraftsStore } from "@/state/drafts";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

type Options = Parameters<typeof startSessionsRust>[0];

/** A session open in the session view, with its message box. */
async function inSession(options: Options = {}, agent: "claude" | "demo" = "demo") {
  const rust = startSessionsRust({
    sessions: [sessionNamed("session-1", "Fix the build", "playground", agent)],
    ...options,
  });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  const box = await screen.findByRole("textbox", { name: "Message" });
  return { rust, user, box };
}

/** The welcome state, with its message box. */
async function onWelcome(options: Options = {}) {
  const rust = startSessionsRust(options);
  const user = userEvent.setup();
  const history = createMemoryHistory({ initialEntries: ["/"] });
  render(<App history={history} />);
  await screen.findByRole("heading", { level: 1, name: /work on\?/ });
  const box = screen.getByRole("textbox", { name: "Message" });
  return { rust, user, history, box };
}

/** Turns the Ultrathink switch at the end of the effort menu on or off, and closes the menu. */
async function toggleUltrathink(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^Effort/ }));
  const menu = await screen.findByRole("menu");
  await animationsDone(menu);
  await user.click(within(menu).getByRole("menuitemcheckbox", { name: /Ultrathink/ }));
  await user.keyboard("{Escape}");
  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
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

describe("A message that was not sent (#289)", () => {
  it("comes back to the session's message box when Rust refuses it", async () => {
    const { rust, user, box } = await inSession({ failing: { send_message: "ARD-AGT-005" } });

    await user.type(box, "Fix the build{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("send_message")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(box).toHaveValue("Fix the build");
    });
  });

  it("comes back before what was written while it was on its way, which stays", async () => {
    const { rust, user, box } = await inSession({ holding: ["send_message"] });

    await user.type(box, "Fix the build{Enter}");
    expect(box).toHaveValue("");
    await user.type(box, "and the tests");
    rust.release("send_message", "ARD-AGT-005");

    await waitFor(() => {
      expect(box).toHaveValue("Fix the build\n\nand the tests");
    });
  });

  it("is sent one at a time from a session's message box", async () => {
    const { rust, user, box } = await inSession({ holding: ["send_message"] });

    await user.type(box, "Fix the build{Enter}");
    await user.type(box, "and the tests{Enter}");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    rust.release("send_message");

    await waitFor(() => {
      expect(rust.callsTo("send_message")).toHaveLength(1);
    });
    expect(rust.callsTo("send_message")[0]).toMatchObject({ text: "Fix the build" });
    expect(box).toHaveValue("and the tests");
  });

  it("starts one session from the welcome state, however fast the next is sent", async () => {
    const { rust, user, box } = await onWelcome({ holding: ["create_session"] });

    await user.type(box, "Fix the build{Enter}");
    await user.type(box, "and the tests{Enter}");
    rust.release("create_session");

    await waitFor(() => {
      expect(rust.callsTo("send_message")).toHaveLength(1);
    });
    expect(rust.callsTo("create_session")).toHaveLength(1);
    expect(rust.callsTo("send_message")[0]).toMatchObject({ text: "Fix the build" });
  });

  it("stays with the session the welcome state started, in its message box, when it could not be sent there", async () => {
    const { rust, user, history, box } = await onWelcome({
      failing: { send_message: "ARD-AGT-005" },
    });

    await user.type(box, "Fix the build{Enter}");

    await waitFor(() => {
      expect(history.location.pathname).toBe("/session/session-1");
    });
    expect(rust.callsTo("send_message")).toHaveLength(1);
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Fix the build");
    });
    expect(useDraftsStore.getState().texts.welcome).toBeUndefined();
  });

  it("gives the Ultrathink switch back with the message", async () => {
    const { user, box } = await inSession({ failing: { send_message: "ARD-AGT-005" } }, "claude");
    await toggleUltrathink(user);

    await user.type(box, "Fix the build{Enter}");

    await waitFor(() => {
      expect(box).toHaveValue("Fix the build");
    });
    expect(screen.getByRole("button", { name: "Turn off Ultrathink" })).toBeVisible();
  });
});

describe("The Ultrathink switch while a message is on its way (#289)", () => {
  it("goes with the message it was on for, at once", async () => {
    const { rust, user, box } = await inSession({ holding: ["send_message"] }, "claude");
    await toggleUltrathink(user);

    await user.type(box, "Fix the build{Enter}");

    expect(screen.queryByRole("button", { name: "Turn off Ultrathink" })).toBeNull();
    rust.release("send_message");
    await waitFor(() => {
      expect(rust.callsTo("send_message")[0]).toMatchObject({ text: "Fix the build ultrathink" });
    });
  });

  it("stays on when the person turns it on for the next message", async () => {
    const { rust, user, box } = await inSession({ holding: ["send_message"] }, "claude");

    await user.type(box, "Fix the build{Enter}");
    await toggleUltrathink(user);
    rust.release("send_message");

    await waitFor(() => {
      expect(rust.callsTo("send_message")[0]).toMatchObject({ text: "Fix the build" });
    });
    expect(screen.getByRole("button", { name: "Turn off Ultrathink" })).toBeVisible();
  });
});
