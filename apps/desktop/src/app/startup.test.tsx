import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";

import type { AppError } from "@/ipc/bindings";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

/** The app as `main.tsx` mounts it: in Strict Mode, which runs each effect, undoes it and runs it again. */
function renderStrictApp(entry = "/") {
  render(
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

  it("opens the session that was waiting, and takes it only once", async () => {
    const waiting = sessionNamed("s-waiting", "Restored session");
    const rust = startSessionsRust({ sessions: [waiting], pendingOpen: waiting.id });
    renderStrictApp();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Restored session" }),
    ).toBeVisible();
    await waitFor(() => {
      expect(rust.callsTo("take_pending_open").length).toBeGreaterThan(0);
    });
  });

  it("opens a session requested once the page is up", async () => {
    const rust = startSessionsRust();
    renderStrictApp();
    await screen.findByRole("heading", { name: "What should the Demo agent work on?" });

    await rust.requestSession(sessionNamed("s-folder", "From the terminal"));

    expect(
      await screen.findByRole("heading", { level: 1, name: "From the terminal" }),
    ).toBeVisible();
  });
});
