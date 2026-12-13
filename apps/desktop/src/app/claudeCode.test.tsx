import { createMemoryHistory } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n, { t } from "i18next";
import { page } from "vitest/browser";

import type { Memory, MemoryFile, Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const billing = folderProject("project-1", "billing-api", true);
const notes = "C:\\Users\\me\\.claude\\projects\\C--Work-billing-api\\memory";

function file(kind: MemoryFile["kind"], path: string, tokens: number | null): MemoryFile {
  return { kind, path, exists: tokens !== null, tokens };
}

const userFile = file("user", "C:\\Users\\me\\.claude\\CLAUDE.md", 10);

/** What Rust reads for billing-api: every kind, a rule file, and CLAUDE.local.md not created. */
const billingMemory: Memory = {
  files: [
    userFile,
    file("project", "C:\\Work\\billing-api\\CLAUDE.md", 1200),
    file("project", "C:\\Work\\billing-api\\.claude\\rules\\testing.md", 15),
    file("local", "C:\\Work\\billing-api\\CLAUDE.local.md", null),
    file("autoMemory", `${notes}\\MEMORY.md`, 19),
  ],
  counted: true,
  autoMemoryFolder: notes,
  agentsMd: false,
};

/** The Playground's: the person's own files only. */
const ownMemory: Memory = {
  files: [userFile],
  counted: true,
  autoMemoryFolder: null,
  agentsMd: false,
};

const memoryOf = (projectId: string) => (projectId === billing.id ? billingMemory : ownMemory);

function claudeSession(): Session {
  return sessionNamed("session-1", "Fix the build", billing.id, "claude");
}

type Options = Parameters<typeof startSessionsRust>[0];

async function openApp(options: Options = {}, at = "/session/session-1") {
  const rust = startSessionsRust({
    sessions: [claudeSession()],
    folders: [billing],
    memory: memoryOf,
    ...options,
  });
  const user = userEvent.setup();
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App history={history} />);
  await screen.findByRole("main");
  return { rust, user, history };
}

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });
const memoryList = () => screen.findByRole("list", { name: "Memory files" });
const rowOf = async (path: string) => {
  const list = await memoryList();
  const row = within(list)
    .getAllByRole("listitem")
    .find((item) => item.textContent.includes(path));
  if (!row) throw new Error(`no row for ${path}`);
  return row;
};
const memoryReads = (rust: ReturnType<typeof startSessionsRust>) => rust.callsTo("memory_files");

async function openPage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(sidebar()).getByRole("link", { name: "Claude Code" }));
  await screen.findByRole("heading", { level: 1, name: "Claude Code" });
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("The Claude Code page (ADR 0079)", () => {
  it("opens from the sidebar's Claude Code row, under Plugins, with Back, its search and its tabs in the sidebar", async () => {
    const { user, history } = await openApp();
    const links = within(sidebar())
      .getAllByRole("link")
      .map((link) => link.textContent);
    expect(links.indexOf("Claude Code")).toBe(links.indexOf("Plugins") + 1);

    await openPage(user);

    expect(within(sidebar()).getByRole("searchbox", { name: "Search Claude Code" })).toBeVisible();
    const tabs = within(sidebar()).getByRole("navigation", { name: "Claude Code tabs" });
    expect(within(tabs).getByRole("link", { name: "Memory" })).toBeVisible();
    await user.click(within(sidebar()).getByRole("link", { name: "Back" }));
    await waitFor(() => {
      expect(history.location.pathname).toBe("/session/session-1");
    });
  });

  it("opens from the command palette's Open Claude Code page", async () => {
    const { user } = await openApp();

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(
      await within(palette).findByRole("option", { name: /^Open Claude Code page/ }),
    );

    expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    expect(await memoryList()).toBeVisible();
  });

  it("runs the command chosen in the palette when another has the same name", async () => {
    const own = t("commands.claudeCodeOpen");
    // A translation can give two commands the same words.
    i18n.addResource("en-US", "translation", "commands.claudeCodeOpen", "Plugins");
    try {
      const { user } = await openApp();
      await user.keyboard("{Control>}k{/Control}");
      const palette = await screen.findByRole("dialog", { name: "Command palette" });
      await user.keyboard("Plugins");
      await waitFor(() => {
        expect(within(palette).getAllByRole("option", { name: /^Plugins/ })).toHaveLength(2);
      });
      const [first, second] = within(palette).getAllByRole("option", { name: /^Plugins/ });
      expect(first).toHaveAttribute("aria-selected", "true");
      expect(second).toHaveAttribute("aria-selected", "false");

      await user.keyboard("{ArrowDown}");
      expect(second).toHaveAttribute("aria-selected", "true");
      expect(first).toHaveAttribute("aria-selected", "false");
      await user.keyboard("{Enter}");

      expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    } finally {
      i18n.addResource("en-US", "translation", "commands.claudeCodeOpen", own);
    }
  });

  it("/memory opens Memory on the session's project, and sends nothing to Claude Code", async () => {
    const { rust, user, history } = await openApp();
    const box = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: /^Model:/ });

    await user.type(box, "/memory{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    expect(history.location.pathname).toBe("/claude/memory");
    expect(screen.getByRole("button", { name: "Project: billing-api" })).toBeVisible();
    expect(await rowOf("C:\\Work\\billing-api\\CLAUDE.md")).toBeVisible();
    expect(memoryReads(rust).at(-1)).toEqual({ projectId: billing.id });
    expect(rust.sent()).toHaveLength(0);
  });

  it("starts at the latest session's project with no session open, and can choose the Playground", async () => {
    const { rust, user } = await openApp({}, "/");

    await openPage(user);
    await user.click(screen.getByRole("button", { name: "Project: billing-api" }));
    await user.click(await screen.findByRole("menuitemradio", { name: /^Playground/ }));

    await waitFor(() => {
      expect(memoryReads(rust).at(-1)).toEqual({ projectId: "playground" });
    });
    expect(await screen.findByRole("button", { name: "Project: Playground" })).toBeVisible();
    await waitFor(async () => {
      expect(within(await memoryList()).getAllByRole("listitem")).toHaveLength(1);
    });
  });

  it("lists each memory file with its kind and tokens, and a missing one as Not created", async () => {
    const { user } = await openApp();
    await openPage(user);

    const project = await rowOf("C:\\Work\\billing-api\\CLAUDE.md");
    expect(project).toHaveTextContent("Project");
    expect(project).toHaveTextContent("1.2K tokens");
    expect(await rowOf("testing.md")).toHaveTextContent("Project");
    expect(await rowOf("MEMORY.md")).toHaveTextContent("Auto memory");
    const local = await rowOf("CLAUDE.local.md");
    expect(local).toHaveTextContent("Local");
    expect(local).toHaveTextContent("Not created");
    expect(local).not.toHaveTextContent("tokens");
    expect(
      screen.getByText(
        "Edits reach a session when its Claude Code next starts, or after /restart.",
      ),
    ).toBeVisible();
  });

  it("Open opens a file, created first when missing, and Open auto memory folder opens the notes' folder", async () => {
    const { rust, user } = await openApp();
    await openPage(user);

    await user.click(
      within(await rowOf("CLAUDE.local.md")).getByRole("button", {
        name: "Open C:\\Work\\billing-api\\CLAUDE.local.md",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Open auto memory folder" }));

    expect(rust.callsTo("open_memory_file")).toEqual([
      { projectId: billing.id, path: "C:\\Work\\billing-api\\CLAUDE.local.md" },
    ]);
    expect(rust.callsTo("open_auto_memory_folder")).toEqual([
      { projectId: billing.id, folder: notes },
    ]);
  });

  it("asks before creating CLAUDE.md in a project with an AGENTS.md, which Claude Code would stop reading", async () => {
    const missing = file("project", "C:\\Work\\billing-api\\CLAUDE.md", null);
    const { rust, user } = await openApp({
      memory: () => ({ ...billingMemory, files: [userFile, missing], agentsMd: true }),
    });
    await openPage(user);
    const open = within(await rowOf(missing.path)).getByRole("button", {
      name: `Open ${missing.path}`,
    });

    await user.click(open);
    const question = await screen.findByRole("alertdialog", { name: "Create CLAUDE.md?" });
    expect(question).toHaveTextContent("Claude Code stops reading this project's AGENTS.md");
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(rust.callsTo("open_memory_file")).toHaveLength(0);

    await user.click(open);
    await user.click(
      within(await screen.findByRole("alertdialog", { name: "Create CLAUDE.md?" })).getByRole(
        "button",
        { name: "Create and open" },
      ),
    );
    await waitFor(() => {
      expect(rust.callsTo("open_memory_file")).toEqual([
        { projectId: billing.id, path: missing.path },
      ]);
    });

    // A file that is there opens at once.
    await user.click(
      within(await rowOf(userFile.path)).getByRole("button", { name: `Open ${userFile.path}` }),
    );
    expect(rust.callsTo("open_memory_file")).toHaveLength(2);
  });

  it("drops a question about creating a file when the page moves to another project", async () => {
    const missing = file("project", "C:\\Work\\billing-api\\CLAUDE.md", null);
    const { rust, user, history } = await openApp({
      memory: (projectId) =>
        projectId === billing.id
          ? { ...billingMemory, files: [userFile, missing], agentsMd: true }
          : ownMemory,
    });
    await openPage(user);
    await user.click(
      within(await rowOf(missing.path)).getByRole("button", { name: `Open ${missing.path}` }),
    );
    await screen.findByRole("alertdialog", { name: "Create CLAUDE.md?" });

    // Forward, or a link, moves the page to the Playground while it asks.
    history.push("/claude/memory?project=playground");

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(await screen.findByRole("button", { name: "Project: Playground" })).toBeVisible();
    expect(rust.callsTo("open_memory_file")).toEqual([]);
  });

  it("says why a file could not be opened, with its code", async () => {
    const { user } = await openApp({ failing: { open_memory_file: "ARD-AGT-035" } });
    await openPage(user);

    await user.click(
      within(await rowOf(userFile.path)).getByRole("button", { name: `Open ${userFile.path}` }),
    );

    await waitFor(() => {
      expect(screen.getByText("Something went wrong (ARD-AGT-035)")).toBeVisible();
    });
    expect(screen.getByText("The file could not be opened.")).toBeVisible();
  });

  it("shows a project not trusted only the person's own files, and says why", async () => {
    const untrusted = folderProject("project-1", "billing-api", false);
    await openApp({ folders: [untrusted], memory: () => ({ ...ownMemory, counted: false }) });
    await userEvent.setup().click(within(sidebar()).getByRole("link", { name: "Claude Code" }));

    expect(
      await screen.findByText(
        "Claude Code reads this project's own memory files once you trust the project. Until then only your own are shown.",
      ),
    ).toBeVisible();
    expect(within(await memoryList()).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Open auto memory folder" })).toBeNull();
  });

  it("says when Claude Code could not be asked for the tokens", async () => {
    const { user } = await openApp({
      memory: () => ({
        ...billingMemory,
        files: billingMemory.files.map(({ kind, path, exists }) => ({
          kind,
          path,
          exists,
          tokens: null,
        })),
        counted: false,
      }),
    });
    await openPage(user);

    expect(
      await screen.findByText("No tokens are shown: Claude Code could not be asked what it loads."),
    ).toBeVisible();
    expect(await rowOf("CLAUDE.md")).not.toHaveTextContent("tokens");
  });

  it("filters the rows by what is typed in the sidebar's search", async () => {
    const { user } = await openApp();
    await openPage(user);
    await memoryList();

    await user.type(
      within(sidebar()).getByRole("searchbox", { name: "Search Claude Code" }),
      "rules",
    );

    await waitFor(async () => {
      expect(within(await memoryList()).getAllByRole("listitem")).toHaveLength(1);
    });
    expect(await rowOf("testing.md")).toBeVisible();
  });

  it("reads the files again when the window gets the focus back", async () => {
    const { rust, user } = await openApp();
    await openPage(user);
    await memoryList();
    const before = memoryReads(rust).length;

    fireEvent.focus(globalThis.window);

    await waitFor(() => {
      expect(memoryReads(rust).length).toBeGreaterThan(before);
    });
  });

  it("asks once when the window gets the focus back while a read is under way", async () => {
    const { rust, user } = await openApp();
    await openPage(user);
    await memoryList();
    const before = memoryReads(rust).length;

    rust.hold("memory_files");
    fireEvent.focus(globalThis.window);
    fireEvent.focus(globalThis.window);
    fireEvent.focus(globalThis.window);
    rust.release("memory_files");

    await waitFor(() => {
      expect(memoryReads(rust).length).toBe(before + 1);
    });
  });

  it("says how many files it lists, and that it is reading, in a status line", async () => {
    const { rust, user } = await openApp();
    await openPage(user);
    await memoryList();

    const status = screen.getByRole("status", { name: "Memory files" });
    await waitFor(() => {
      expect(status).toHaveTextContent("5 memory files");
    });

    rust.hold("memory_files");
    fireEvent.focus(globalThis.window);
    await waitFor(() => {
      expect(status).toHaveTextContent("Reading the memory files…");
    });
    expect(await memoryList()).toHaveAttribute("aria-busy", "true");
    rust.release("memory_files");
    await waitFor(() => {
      expect(status).toHaveTextContent("5 memory files");
    });
    expect(await memoryList()).toHaveAttribute("aria-busy", "false");
  });

  it("announces the count once typing in the search settles, not at each letter (#321)", async () => {
    const { user } = await openApp();
    await openPage(user);
    await memoryList();
    const status = screen.getByRole("status", { name: "Memory files" });
    await waitFor(() => {
      expect(status).toHaveTextContent("5 memory files");
    });
    const said: string[] = [];
    const listening = new MutationObserver(() => {
      said.push(status.textContent);
    });
    listening.observe(status, { childList: true, characterData: true, subtree: true });

    // "b" finds the project's 4 files, "billing-api\." 1 of them.
    await user.type(
      within(sidebar()).getByRole("searchbox", { name: "Search Claude Code" }),
      "billing-api\\.",
    );
    await waitFor(() => {
      expect(status).toHaveTextContent("1 memory file");
    });
    listening.disconnect();

    expect(said).toEqual(["1 memory file"]);
  });

  it("has no accessibility violations", async () => {
    const { user } = await openApp();
    await openPage(user);
    await memoryList();
    await animationsDone(document.body);

    await expectNoAccessibilityViolations(document.body);
  });
});
