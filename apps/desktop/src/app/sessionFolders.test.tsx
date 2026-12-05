import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Catalog, Session } from "@/ipc/bindings";
import { useFolderRequestsStore } from "@/state/folderRequests";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const catalog: Catalog = { terminalCommands: [], models: [], commands: [] };

const shared = { ...folderProject("folder-9", "shared"), path: "C:\\Work\\shared" };

function claudeSession(addedFolders: string[] = []): Session {
  return {
    ...sessionNamed("session-1", "Fix the build", "playground", "claude"),
    addedFolders,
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

async function open(options: Parameters<typeof startSessionsRust>[0] = {}) {
  const rust = startSessionsRust({ sessions: [claudeSession()], catalog, ...options });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  const box = await screen.findByRole("textbox", { name: "Message" });
  // A Claude session's menus come a moment after the page.
  if (options.sessions?.[0]?.agent !== "demo") {
    await screen.findByRole("button", { name: /^Model:/ });
  }
  return { rust, user, box };
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useSessionDialogsStore.setState(useSessionDialogsStore.getInitialState());
  useFolderRequestsStore.setState(useFolderRequestsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Added folders (ADR 0074)", () => {
  it("/add-dir is listed with what it does", async () => {
    const { user, box } = await open();

    await user.type(box, "/add-d");

    expect(await screen.findByRole("option", { name: /^\/add-dir/ })).toHaveTextContent(
      "Add a folder Claude may also work in",
    );
  });

  it("/add-dir with a path asks to trust the folder, adds it, and sends nothing", async () => {
    const { rust, user, box } = await open({ typedFolders: { "../shared": shared } });

    await user.type(box, "/add-dir ../shared{Enter}");
    const trust = await screen.findByRole("alertdialog", { name: "Trust “shared”?" });
    await user.click(within(trust).getByRole("button", { name: "Trust folder" }));

    expect(
      await screen.findByText("Added C:\\Work\\shared. Claude can use it from your next message."),
    ).toBeInTheDocument();
    expect(rust.callsTo("resolve_folder")).toEqual([
      { projectId: "playground", typed: "../shared" },
    ]);
    expect(rust.callsTo("trust_project")).toEqual([{ projectId: "folder-9" }]);
    expect(rust.callsTo("add_folder")).toEqual([{ sessionId: "session-1", projectId: "folder-9" }]);
    expect(rust.sent()).toHaveLength(0);
    expect(box).toHaveValue("");
  });

  it("/add-dir keeps the command in the box when the folder is not trusted", async () => {
    const { rust, user, box } = await open({ typedFolders: { "../shared": shared } });

    await user.type(box, "/add-dir ../shared{Enter}");
    const trust = await screen.findByRole("alertdialog", { name: "Trust “shared”?" });
    await user.click(within(trust).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(box).toHaveValue("/add-dir ../shared");
    });
    expect(rust.callsTo("add_folder")).toEqual([]);
  });

  it("/add-dir with a folder that is not there says so and keeps the command", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/add-dir ../nowhere{Enter}");

    expect(await screen.findByText("That folder wasn't found.")).toBeInTheDocument();
    expect(box).toHaveValue("/add-dir ../nowhere");
    expect(rust.callsTo("add_folder")).toEqual([]);
  });

  it("/add-dir with no path adds the folder chosen in the dialog", async () => {
    const trusted = { ...shared, trusted: true };
    const { rust, user, box } = await open({ pickedFolder: trusted });

    await user.type(box, "/add-dir{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("add_folder")).toEqual([
        { sessionId: "session-1", projectId: "folder-9" },
      ]);
    });
    expect(rust.callsTo("trust_project")).toEqual([]);
  });

  it("the header shows the added folders, marks one that is missing, and removes one", async () => {
    const { rust, user } = await open({
      sessions: [claudeSession(["C:\\Work\\shared", "E:\\Drive"])],
      missingFolders: ["E:\\Drive"],
    });

    await user.click(await screen.findByRole("button", { name: "+2 folders" }));
    const list = await screen.findByRole("list", { name: "Added folders" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("C:\\Work\\shared"),
      expect.stringContaining("Not found"),
    ]);
    await user.click(within(list).getByRole("button", { name: "Remove C:\\Work\\shared" }));

    await waitFor(() => {
      expect(rust.callsTo("remove_folder")).toEqual([
        { sessionId: "session-1", folder: "C:\\Work\\shared" },
      ]);
    });
    expect(
      await screen.findByText(
        "Removed C:\\Work\\shared. Claude works without it from your next message.",
      ),
    ).toBeInTheDocument();
  });

  it("the added folders' list asks again whether each is there each time it opens", async () => {
    const { rust, user } = await open({ sessions: [claudeSession(["E:\\Drive"])] });
    const button = await screen.findByRole("button", { name: "+1 folder" });

    await user.click(button);
    await screen.findByRole("list", { name: "Added folders" });
    expect(screen.queryByText("Not found")).toBeNull();
    await user.keyboard("{Escape}");
    rust.loseFolders(["E:\\Drive"]);
    await user.click(button);

    const notFound = await screen.findByText("Not found");
    await animationsDone(await screen.findByRole("dialog", { name: "Added folders" }));
    expect(notFound).toBeVisible();
  });

  it("the added folders' list has no accessibility violations", async () => {
    const { user } = await open({
      sessions: [claudeSession(["C:\\Work\\shared", "E:\\Drive"])],
      missingFolders: ["E:\\Drive"],
    });

    await user.click(await screen.findByRole("button", { name: "+2 folders" }));
    await animationsDone(await screen.findByRole("dialog", { name: "Added folders" }));

    await expectNoAccessibilityViolations(document.body);
  });

  it("Add folder… in the session's menu adds the folder chosen in the dialog", async () => {
    const { rust, user } = await open({ pickedFolder: shared });

    await user.click(screen.getByRole("button", { name: "Session actions" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Add folder…/ }));
    const trust = await screen.findByRole("alertdialog", { name: "Trust “shared”?" });
    await user.click(within(trust).getByRole("button", { name: "Trust folder" }));

    await waitFor(() => {
      expect(rust.callsTo("add_folder")).toEqual([
        { sessionId: "session-1", projectId: "folder-9" },
      ]);
    });
  });

  it("a Demo agent session's menu has no Add folder…", async () => {
    const { user } = await open({
      sessions: [{ ...claudeSession(), agent: "demo" }],
    });

    await user.click(screen.getByRole("button", { name: "Session actions" }));

    await screen.findByRole("menuitem", { name: /^Rename…/ });
    expect(screen.queryByRole("menuitem", { name: /^Add folder…/ })).toBeNull();
  });

  it("/cd with a path asks to trust the folder, moves the session there, and sends nothing", async () => {
    const { rust, user, box } = await open({ typedFolders: { "../shared": shared } });

    await user.type(box, "/cd ../shared{Enter}");
    const trust = await screen.findByRole("alertdialog", { name: "Trust “shared”?" });
    await user.click(within(trust).getByRole("button", { name: "Trust folder" }));

    expect(
      await screen.findByText("Moved to shared. Claude works there from your next message."),
    ).toBeInTheDocument();
    expect(rust.callsTo("move_to_folder")).toEqual([
      { sessionId: "session-1", projectId: "folder-9" },
    ]);
    expect(rust.sent()).toHaveLength(0);
    // The header names the new project.
    const header = screen.getByRole("heading", { name: "Fix the build" }).closest("header");
    if (!header) throw new Error("the session has a header");
    expect(await within(header).findByText("shared")).toBeVisible();
  });

  it("/cd to the project the session is in already says so", async () => {
    const playgroundFolder = {
      id: "playground",
      kind: "playground" as const,
      name: "Playground",
      path: "C:\\Playground",
      trusted: true,
    };
    const { rust, user, box } = await open({ typedFolders: { ".": playgroundFolder } });

    await user.type(box, "/cd .{Enter}");

    expect(await screen.findByText("This session is in Playground already.")).toBeInTheDocument();
    expect(rust.callsTo("move_to_folder")).toEqual([
      { sessionId: "session-1", projectId: "playground" },
    ]);
  });

  it("Move to folder… in the session's menu moves it to the folder chosen in the dialog", async () => {
    const { rust, user } = await open({ pickedFolder: { ...shared, trusted: true } });

    await user.click(screen.getByRole("button", { name: "Session actions" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Move to folder…/ }));

    await waitFor(() => {
      expect(rust.callsTo("move_to_folder")).toEqual([
        { sessionId: "session-1", projectId: "folder-9" },
      ]);
    });
  });

  it("a session with no added folders shows none in its header", async () => {
    await open();

    expect(screen.queryByRole("button", { name: /folders?$/ })).toBeNull();
  });
});
