import { createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";

import { commands, type AppError } from "@/ipc/bindings";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

/** The app as `main.tsx` mounts it: in Strict Mode, which runs each effect, undoes it and runs it again. */
function renderStrictApp(history = createMemoryHistory({ initialEntries: ["/"] })) {
  return render(
    <StrictMode>
      <App history={history} />
    </StrictMode>,
  );
}

function holdReply() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function holdPendingOpen() {
  const take = commands.takePendingOpen;
  const reply = holdReply();
  vi.spyOn(commands, "takePendingOpen").mockImplementationOnce(async () => {
    const request = await take();
    await reply.promise;
    return request;
  });
  return reply.release;
}

const notice = (code: AppError["code"]): AppError => ({
  code,
  messageKey: `errors.${code}`,
  details: "found while starting",
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("What waited for the page while it came up", () => {
  it("keeps Settings open when the last session arrives late", async () => {
    const user = userEvent.setup();
    const waiting = sessionNamed("s-waiting", "Restored session");
    startSessionsRust({ sessions: [waiting], pendingOpen: { origin: "restore", id: waiting.id } });
    const release = holdPendingOpen();
    const history = createMemoryHistory({ initialEntries: ["/"] });
    renderStrictApp(history);
    await user.click(await screen.findByRole("link", { name: "Settings" }));
    await screen.findByRole("link", { name: "Agents" });
    const changes = vi.fn<() => void>();
    history.subscribe(changes);
    await act(async () => release());
    expect(history.location.pathname).toBe("/settings/general");
    expect(changes).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Agents" })).toBeVisible();
  });

  it("keeps Plugins open when the session list finishes refreshing", async () => {
    const user = userEvent.setup();
    const waiting = sessionNamed("s-waiting", "Restored session");
    startSessionsRust({ sessions: [waiting], pendingOpen: { origin: "restore", id: waiting.id } });
    const release = holdPendingOpen();
    const history = createMemoryHistory({ initialEntries: ["/"] });
    renderStrictApp(history);
    await screen.findByText("Restored session");
    const list = commands.listSessions;
    const refresh = holdReply();
    const read = vi.spyOn(commands, "listSessions").mockImplementationOnce(async () => {
      await refresh.promise;
      return list();
    });
    release();
    await waitFor(() => expect(read).toHaveBeenCalled());
    await user.click(screen.getByRole("link", { name: "Plugins" }));
    const plugins = await screen.findByRole("heading", { level: 1, name: "Plugins" });
    await act(async () => refresh.release());
    expect(history.location.pathname).toBe("/plugins/discover");
    expect(plugins).toBeVisible();
  });

  it("keeps the welcome page after going to Settings and back during restoration", async () => {
    const user = userEvent.setup();
    const waiting = sessionNamed("s-waiting", "Restored session");
    startSessionsRust({ sessions: [waiting], pendingOpen: { origin: "restore", id: waiting.id } });
    const release = holdPendingOpen();
    const history = createMemoryHistory({ initialEntries: ["/"] });
    renderStrictApp(history);
    await user.click(await screen.findByRole("link", { name: "Settings" }));
    await screen.findByRole("link", { name: "Agents" });
    await act(async () => history.back());
    const welcome = await screen.findByRole("heading", {
      name: "What should the Demo agent work on?",
    });
    await act(async () => release());
    expect(history.location.pathname).toBe("/");
    expect(welcome).toBeVisible();
  });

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
    startSessionsRust({ sessions: [waiting], pendingOpen: { origin: "restore", id: waiting.id } });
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

  it("opens a folder queued at launch even after the person opens Settings", async () => {
    const user = userEvent.setup();
    const folder = sessionNamed("s-folder", "From the terminal");
    startSessionsRust({ sessions: [folder], pendingOpen: { origin: "folder", id: folder.id } });
    const release = holdPendingOpen();
    renderStrictApp();
    await user.click(await screen.findByRole("link", { name: "Settings" }));
    await screen.findByRole("link", { name: "Agents" });
    await act(async () => release());
    expect(
      await screen.findByRole("heading", { level: 1, name: "From the terminal" }),
    ).toBeVisible();
  });

  it("goes straight to a requested folder when it overtakes a restore", async () => {
    const waiting = sessionNamed("s-waiting", "Restored session");
    const rust = startSessionsRust({
      sessions: [waiting],
      pendingOpen: { origin: "restore", id: waiting.id },
    });
    const release = holdPendingOpen();
    const history = createMemoryHistory({ initialEntries: ["/"] });
    renderStrictApp(history);
    await screen.findByText("Restored session");
    const list = commands.listSessions;
    const refresh = holdReply();
    const read = vi.spyOn(commands, "listSessions").mockImplementationOnce(async () => {
      await refresh.promise;
      return list();
    });
    release();
    await waitFor(() => expect(read).toHaveBeenCalled());
    const paths: string[] = [];
    history.subscribe(({ location }) => paths.push(location.pathname));
    await rust.requestSession(sessionNamed("s-folder", "From the terminal"));
    await screen.findByRole("heading", { level: 1, name: "From the terminal" });
    await act(async () => refresh.release());
    expect(paths).toEqual(["/session/s-folder"]);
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
