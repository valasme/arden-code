import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { ChangedFile, Changes } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const project = folderProject("arden", "arden", true);

const modified: ChangedFile = {
  path: "src/main.rs",
  oldPath: null,
  kind: "modified",
  added: 2,
  removed: 1,
  note: null,
  stagedOnly: false,
  body: {
    body: "lines",
    hunks: [
      {
        header: "@@ -1,3 +1,4 @@ fn main()",
        lines: [
          { kind: "context", text: "fn main() {" },
          { kind: "removed", text: '    println!("hi");' },
          { kind: "added", text: '    println!("hello");' },
          { kind: "added", text: "    run();" },
          { kind: "context", text: "}" },
        ],
      },
    ],
  },
};

const files = (...changed: ChangedFile[]): Changes => ({ state: "files", files: changed });

type Options = Parameters<typeof startSessionsRust>[0];

/** A session of the trusted `arden` folder open, with the inspector shown. */
async function inSession(options: Options = {}, initial = "/session/session-1") {
  useLayoutStore.getState().show("inspector", true);
  const rust = startSessionsRust({
    folders: [project],
    sessions: [sessionNamed("session-1", "Fix the build", project.id)],
    changes: () => files(modified),
    ...options,
  });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: [initial] })} />);
  const inspector = await screen.findByRole("complementary", { name: "Inspector" });
  return { rust, user, inspector };
}

const reads = (rust: ReturnType<typeof startSessionsRust>) =>
  rust.calls.filter(({ command }) => command === "project_changes").length;

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Changes in the inspector (ADR 0070)", () => {
  it("lists each changed file with how it changed and the lines added and removed", async () => {
    const { rust, inspector } = await inSession({
      changes: () =>
        files({ ...modified, path: "README.md", added: 4, removed: 0, kind: "created" }, modified, {
          ...modified,
          path: "docs/new.md",
          oldPath: "docs/old.md",
          kind: "renamed",
          added: 0,
          removed: 0,
        }),
    });

    expect(within(inspector).getByRole("heading", { name: "Changes" })).toBeVisible();
    const list = await within(inspector).findByRole("list", { name: "Changed files" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-expanded"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    expect(rows[0]).toHaveAccessibleName("Created README.md");
    expect(rows[0]).toHaveAccessibleDescription("4 lines added, 0 lines removed");
    expect(rows[1]).toHaveAccessibleName("Changed src/main.rs");
    expect(rows[1]).toHaveAccessibleDescription("2 lines added, 1 lines removed");
    expect(rows[1]).toHaveTextContent("Changedsrc/main.rs+2 −1");
    expect(rows[2]).toHaveAccessibleName("Renamed docs/new.md");
    expect(rows[2]).toHaveAccessibleDescription("from docs/old.md, 0 lines added, 0 lines removed");
    expect(rust.calls).toContainEqual({
      command: "project_changes",
      payload: { projectId: "arden" },
    });
  });

  it("opens a file to show its changed lines, each marked + or −, and closes it again", async () => {
    const { user, inspector } = await inSession();
    const row = await within(inspector).findByRole("button", { name: /src\/main\.rs/ });

    await user.click(row);

    expect(row).toHaveAttribute("aria-expanded", "true");
    const lines = within(inspector).getByRole("region", { name: "src/main.rs" });
    expect(within(lines).getByText("@@ -1,3 +1,4 @@ fn main()")).toBeVisible();
    const shown = [...lines.querySelectorAll("[data-line]")].map((line) => [
      line.getAttribute("data-line"),
      line.textContent,
    ]);
    // Each line is marked as well as tinted, and says what it is to a screen reader.
    expect(shown).toEqual([
      ["context", " fn main() {"],
      ["removed", 'Removed −    println!("hi");'],
      ["added", 'Added +    println!("hello");'],
      ["added", "Added +    run();"],
      ["context", " }"],
    ]);
    for (const marker of lines.querySelectorAll("[data-line] [data-marker]")) {
      expect(marker).toHaveAttribute("aria-hidden", "true");
    }
    await expectNoAccessibilityViolations(inspector);

    await user.click(row);

    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(within(inspector).queryByRole("region", { name: "src/main.rs" })).toBeNull();
  });

  it("selects just the code, including indentation, across removed and added lines", async () => {
    const { user, inspector } = await inSession();
    await user.click(await within(inspector).findByRole("button", { name: /src\/main\.rs/ }));
    const lines = within(inspector).getByRole("region", { name: "src/main.rs" });
    const first = within(lines).getByText("fn main() {");
    const last = within(lines).getByText("}");
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(first, 0, last, last.childNodes.length);

    expect(selection.toString()).toBe(
      'fn main() {\n    println!("hi");\n    println!("hello");\n    run();\n}',
    );
  });

  it("says so instead of showing the lines of a binary file or one with too many", async () => {
    const { user, inspector } = await inSession({
      changes: () =>
        files(
          { ...modified, path: "logo.png", added: 0, removed: 0, body: { body: "binary" } },
          { ...modified, path: "big.json", added: 4000, removed: 0, body: { body: "tooLarge" } },
        ),
    });

    await user.click(await within(inspector).findByRole("button", { name: /logo\.png/ }));
    await user.click(within(inspector).getByRole("button", { name: /big\.json/ }));

    expect(within(inspector).getByRole("region", { name: "logo.png" })).toHaveTextContent(
      "A binary file: its lines aren't shown.",
    );
    expect(within(inspector).getByRole("region", { name: "big.json" })).toHaveTextContent(
      "Too much changed to show.",
    );
  });

  it.each([
    [{ state: "files", files: [] } satisfies Changes, "No uncommitted changes."],
    [{ state: "notARepository" } satisfies Changes, "This project isn't in a Git repository."],
    [
      { state: "gitMissing", installUrl: "https://git.example/get" } satisfies Changes,
      "Git isn't installed.",
    ],
  ])("says when there is nothing to show: %o", async (changes, line) => {
    const { inspector } = await inSession({ changes: () => changes });

    expect(await within(inspector).findByText(line)).toBeVisible();
    expect(within(inspector).queryByRole("list", { name: "Changed files" })).toBeNull();
  });

  it("opens the page Rust names for getting Git, the one Settings → Git links to", async () => {
    const { rust, user, inspector } = await inSession({
      changes: () => ({ state: "gitMissing", installUrl: "https://git.example/get" }),
    });

    await user.click(await within(inspector).findByRole("button", { name: "Get Git" }));

    await waitFor(() => {
      expect(rust.callsTo("open_link")).toEqual([
        { url: "https://git.example/get", confirmed: false },
      ]);
    });
  });

  it("offers to trust an untrusted project, with the dialog Claude uses, then reads it", async () => {
    const untrusted = folderProject("arden", "arden", false);
    const { rust, user, inspector } = await inSession({ folders: [untrusted] });

    expect(
      await within(inspector).findByText("Trust this project to see its changes."),
    ).toBeVisible();
    await user.click(within(inspector).getByRole("button", { name: "Trust…" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Trust folder" }));

    expect(await within(inspector).findByRole("button", { name: /src\/main\.rs/ })).toBeVisible();
    expect(rust.calls).toContainEqual({
      command: "trust_project",
      payload: { projectId: "arden" },
    });
  });

  it("reads the project again on Refresh", async () => {
    let changes = files(modified);
    const { rust, user, inspector } = await inSession({ changes: () => changes });
    await within(inspector).findByRole("button", { name: /src\/main\.rs/ });
    const before = reads(rust);
    changes = files();

    await user.click(within(inspector).getByRole("button", { name: "Refresh" }));

    const none = await within(inspector).findByText("No uncommitted changes.");
    // Seen once the last row has closed (ADR 0110).
    await waitFor(() => {
      expect(none).toBeVisible();
    });
    expect(reads(rust)).toBe(before + 1);
  });

  it("shows a file's whole path when it opens, with a way to copy it", async () => {
    const path = "src/a/very/long/folder/name/that/does/not/fit/in/the/inspector/main.rs";
    const { rust, user, inspector } = await inSession({
      changes: () => files({ ...modified, path, oldPath: "src/old/main.rs", kind: "renamed" }),
    });

    await user.click(await within(inspector).findByRole("button", { name: /^Renamed src\/a/ }));
    const region = within(inspector).getByRole("region", { name: path });
    expect(within(region).getByText(path)).toBeVisible();
    expect(within(region).getByText("from src/old/main.rs")).toBeVisible();
    await user.click(within(region).getByRole("button", { name: "Copy path" }));

    await waitFor(() => {
      expect(rust.callsTo("plugin:clipboard-manager|write_text")).toEqual([
        expect.objectContaining({ text: path }),
      ]);
    });
  });

  it("says when a new file is too large to count its lines", async () => {
    const { inspector } = await inSession({
      changes: () =>
        files({ ...modified, path: "big.log", kind: "created", added: null, removed: 0 }),
    });

    const row = await within(inspector).findByRole("button", { name: /big\.log/ });
    expect(row).toHaveTextContent("+? −0");
    expect(row).toHaveAccessibleDescription("too large to count its lines");
  });

  it("says what went wrong when Git fails, and Refresh reads it again", async () => {
    const failing: NonNullable<Options>["failing"] = { project_changes: "ARD-AGT-025" };
    const { rust, user, inspector } = await inSession({ failing });

    expect(
      await within(inspector).findByText("Git could not read this project's changes."),
    ).toBeVisible();
    expect(within(inspector).getByRole("button", { name: "Refresh" })).toBeEnabled();
    await waitFor(() => {
      expect(within(inspector).getByText(/ARD-AGT-025/)).toBeVisible();
    });
    const before = reads(rust);
    Reflect.deleteProperty(failing, "project_changes");

    await user.click(within(inspector).getByRole("button", { name: "Refresh" }));

    expect(await within(inspector).findByRole("button", { name: /src\/main\.rs/ })).toBeVisible();
    expect(reads(rust)).toBe(before + 1);
    expect(within(inspector).queryByText(/ARD-AGT-025/)).toBeNull();
  });

  it("says what else changed, and which changes are staged only, when a file opens", async () => {
    const { user, inspector } = await inSession({
      changes: () =>
        files(
          {
            ...modified,
            path: "link",
            note: { note: "typeChanged", from: "file", to: "symbolicLink" },
          },
          {
            ...modified,
            path: "run.sh",
            added: 0,
            removed: 0,
            note: { note: "executable", now: true },
            body: { body: "lines", hunks: [] },
          },
          { ...modified, path: "staged.txt", stagedOnly: true },
        ),
    });

    const link = await within(inspector).findByRole("button", { name: /^Changed link/ });
    const script = within(inspector).getByRole("button", { name: /run\.sh/ });
    const staged = within(inspector).getByRole("button", { name: /staged\.txt/ });
    expect(staged).toHaveAccessibleDescription("staged only, 2 lines added, 1 lines removed");
    expect(staged).toHaveTextContent("Staged");
    await user.click(link);
    await user.click(script);
    await user.click(staged);

    expect(within(inspector).getByRole("region", { name: "link" })).toHaveTextContent(
      "Was a file, now a symbolic link.",
    );
    const scriptRegion = within(inspector).getByRole("region", { name: "run.sh" });
    expect(scriptRegion).toHaveTextContent("Can be run now.");
    expect(scriptRegion).toHaveTextContent("No lines changed.");
    expect(within(inspector).getByRole("region", { name: "staged.txt" })).toHaveTextContent(
      "Staged for the next commit, while the file in the folder is as the last commit has it.",
    );
    await expectNoAccessibilityViolations(inspector);
  });

  it("says why a new file could not be read, and where a last line has no newline", async () => {
    const { user, inspector } = await inSession({
      changes: () =>
        files(
          {
            ...modified,
            path: "secret.txt",
            kind: "created",
            added: 0,
            body: { body: "unreadable", cause: "Permission denied (os error 13)" },
          },
          {
            ...modified,
            path: "end.txt",
            body: {
              body: "lines",
              hunks: [
                {
                  header: "@@ -1 +1 @@",
                  lines: [
                    { kind: "removed", text: "end" },
                    { kind: "noNewline", text: "" },
                    { kind: "added", text: "end" },
                  ],
                },
              ],
            },
          },
        ),
    });

    await user.click(await within(inspector).findByRole("button", { name: /secret\.txt/ }));
    await user.click(within(inspector).getByRole("button", { name: /end\.txt/ }));

    expect(within(inspector).getByRole("region", { name: "secret.txt" })).toHaveTextContent(
      "This file couldn't be read: Permission denied (os error 13)",
    );
    const lines = within(inspector).getByRole("region", { name: "end.txt" });
    const shown = [...lines.querySelectorAll("[data-line]")].map((line) => [
      line.getAttribute("data-line"),
      line.textContent,
    ]);
    expect(shown).toEqual([
      ["removed", "Removed −end"],
      ["noNewline", "No newline at end of file"],
      ["added", "Added +end"],
    ]);
  });

  it("closes the files of one project when another project's session opens", async () => {
    const other = folderProject("other", "other", true);
    const { user, inspector } = await inSession(
      {
        folders: [project, other],
        sessions: [
          sessionNamed("session-1", "Fix the build", project.id),
          sessionNamed("session-2", "Tidy up", other.id),
        ],
      },
      "/session/session-2",
    );
    await within(inspector).findByRole("button", { name: /src\/main\.rs/ });
    await user.click(await screen.findByRole("link", { name: /Fix the build/ }));
    await waitFor(() => {
      expect(within(inspector).getByRole("button", { name: /src\/main\.rs/ })).toBeVisible();
    });
    await user.click(within(inspector).getByRole("button", { name: /src\/main\.rs/ }));
    expect(within(inspector).getByRole("button", { name: /src\/main\.rs/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    // The other project's files were read before, so they show at once.
    await user.click(screen.getByRole("link", { name: /Tidy up/ }));

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
    });
    expect(within(inspector).getByRole("button", { name: /src\/main\.rs/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("waits for the open session, and says when it can't be read", async () => {
    const { rust, inspector } = await inSession({ holding: ["get_session"] });

    expect(within(inspector).getByRole("button", { name: "Refresh" })).toBeDisabled();
    rust.release("get_session", "ARD-AGT-001");

    expect(await within(inspector).findByText(/ARD-AGT-001/)).toBeVisible();
    expect(reads(rust)).toBe(0);
  });
});

/** A session of the trusted `arden` folder open, with the inspector hidden. */
async function inspectorHidden(agent: "claude" | "demo") {
  const rust = startSessionsRust({
    folders: [project],
    sessions: [sessionNamed("session-1", "Fix the build", project.id, agent)],
    changes: () => files(modified),
  });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  const box = await screen.findByRole("textbox", { name: "Message" });
  if (agent === "claude") await screen.findByRole("button", { name: /^Model:/ });
  expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
  return { rust, user, box };
}

describe("Opening Changes, and when it is read again (ADR 0070)", () => {
  it("/diff opens the inspector on Changes, and sends nothing", async () => {
    const { rust, user, box } = await inspectorHidden("claude");

    await user.type(box, "/diff");
    expect(await screen.findByRole("option", { name: /\/diff/ })).toHaveTextContent(
      "Show the project's uncommitted changes",
    );
    await user.keyboard("{Enter}");

    const inspector = await screen.findByRole("complementary", { name: "Inspector" });
    expect(await within(inspector).findByRole("button", { name: /src\/main\.rs/ })).toBeVisible();
    expect(rust.sent()).toHaveLength(0);
    expect(box).toHaveValue("");
  });

  it("Show changes in the command palette opens it, for any agent's session", async () => {
    const { user } = await inspectorHidden("demo");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(within(palette).getByRole("option", { name: /Show changes/ }));

    const inspector = await screen.findByRole("complementary", { name: "Inspector" });
    expect(await within(inspector).findByRole("button", { name: /src\/main\.rs/ })).toBeVisible();
  });

  it("is read again when a reply ends", async () => {
    const { rust, user, inspector } = await inSession();
    const box = await screen.findByRole("textbox", { name: "Message" });
    await within(inspector).findByRole("button", { name: /src\/main\.rs/ });
    await user.type(box, "Fix it{Enter}");
    await screen.findByText("The Demo agent is replying…");
    const before = reads(rust);

    rust.emit({ type: "finished", turnId: "turn-1" });

    await waitFor(() => {
      expect(reads(rust)).toBe(before + 1);
    });
  });

  it("is read again when the window gets the focus back, but not while hidden", async () => {
    const { rust } = await inSession();
    await waitFor(() => {
      expect(reads(rust)).toBe(1);
    });

    globalThis.dispatchEvent(new FocusEvent("focus"));
    await waitFor(() => {
      expect(reads(rust)).toBe(2);
    });

    useLayoutStore.getState().show("inspector", false);
    await waitFor(() => {
      expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
    });
    globalThis.dispatchEvent(new FocusEvent("focus"));
    expect(reads(rust)).toBe(2);
  });
});
