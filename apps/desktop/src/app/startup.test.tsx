import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";

import type { AppError } from "@/ipc/bindings";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

/** The app as `main.tsx` mounts it: in Strict Mode, which runs each effect, undoes it and runs it again. */
function renderStrictApp(entry = "/") {
  return render(
    <StrictMode>
      <App history={createMemoryHistory({ initialEntries: [entry] })} />
    </StrictMode>,
  );
}

const notice = (code: AppError["code"]): AppError => ({
  code,
  messageKey: `errors.${code}`,
  details: "found while starting",
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("What waited for the page while it came up", () => {
  it("shows the notices about the sessions and settings files, once each", async () => {
    startSessionsRust({
      sessionsNotice: notice("ARD-AGT-004"),
      settingsNotice: notice("ARD-SET-002"),
    });
    renderStrictApp();

    await waitFor(() => {
      expect(screen.getByText("Notice (ARD-AGT-004)")).toBeVisible();
    });
    await waitFor(() => {
      expect(screen.getByText("Notice (ARD-SET-002)")).toBeVisible();
    });
    expect(screen.getAllByText(/^Notice \(/)).toHaveLength(2);
  });

  it("opens the session that was waiting, and a page that comes up again does not open it again", async () => {
    const waiting = sessionNamed("s-waiting", "Restored session");
    startSessionsRust({ sessions: [waiting], pendingOpen: waiting.id });
    const first = renderStrictApp();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Restored session" }),
    ).toBeVisible();

    first.unmount();
    renderStrictApp();

    expect(
      await screen.findByRole("heading", { name: "What should the Demo agent work on?" }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { level: 1, name: "Restored session" })).toBeNull();
  });

  it("opens a session requested once the page is up, and only that once", async () => {
    const rust = startSessionsRust();
    const first = renderStrictApp();
    await screen.findByRole("heading", { name: "What should the Demo agent work on?" });

    await rust.requestSession(sessionNamed("s-folder", "From the terminal"));

    expect(
      await screen.findByRole("heading", { level: 1, name: "From the terminal" }),
    ).toBeVisible();

    first.unmount();
    renderStrictApp();
    expect(
      await screen.findByRole("heading", { name: "What should the Demo agent work on?" }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { level: 1, name: "From the terminal" })).toBeNull();
  });
});
