import { createMemoryHistory } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Hook, Hooks, HooksStop, Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const billing = folderProject("project-1", "billing-api", true);
const userFile = "C:\\Users\\me\\.claude\\settings.json";
const projectFile = "C:\\Work\\billing-api\\.claude\\settings.json";
const localFile = "C:\\Work\\billing-api\\.claude\\settings.local.json";
const managedFile = "C:\\Program Files\\ClaudeCode\\managed-settings.d\\10-audit.json";

const fromFile = (scope: "user" | "project" | "local" | "managed", path: string) =>
  ({ kind: "settingsFile", scope, path }) as const;

/** What Rust reads for billing-api: a hook of each kind, from each scope and a plugin. */
const billingHooks: Hook[] = [
  {
    event: "SessionStart",
    matcher: "startup",
    handler: { type: "prompt", prompt: "Say what changed since yesterday." },
    origin: fromFile("project", projectFile),
    runs: true,
  },
  {
    event: "PreToolUse",
    matcher: "Bash",
    handler: { type: "command", command: "./scripts/check.sh" },
    origin: fromFile("project", projectFile),
    runs: true,
  },
  {
    event: "PreToolUse",
    matcher: null,
    handler: { type: "mcpTool", server: "scanner", tool: "scan" },
    origin: fromFile("local", localFile),
    runs: true,
  },
  {
    event: "PreToolUse",
    matcher: "Write|Edit",
    handler: { type: "http", url: "https://hooks.example.com/pre" },
    origin: fromFile("managed", managedFile),
    runs: true,
  },
  {
    event: "PostToolUse",
    matcher: "Write|Edit",
    handler: { type: "command", command: "${CLAUDE_PLUGIN_ROOT}/fmt" },
    origin: { kind: "plugin", name: "formatter" },
    runs: true,
  },
  {
    event: "Stop",
    matcher: null,
    handler: { type: "command", command: "notify-send done" },
    origin: fromFile("user", userFile),
    runs: true,
  },
];

const allListed: Hooks = { hooks: billingHooks, broken: [], pluginsListed: true, stops: [] };

/** The billing-api hooks with only the managed ones run, as a setting stopping the others leaves them. */
const onlyManagedRun: Hook[] = billingHooks.map((hook) => ({
  ...hook,
  runs: hook.origin.kind === "settingsFile" && hook.origin.scope === "managed",
}));

const stoppedBy = (stops: HooksStop[], hooks = onlyManagedRun): Hooks => ({
  hooks,
  broken: [],
  pluginsListed: true,
  stops,
});

const stopsList = () => screen.findByRole("list", { name: "Settings that stop hooks" });

const allButManaged =
  "stops the user, project, local and plugin hooks. Managed hooks, and those of plugins your organization turns on, still run.";

function claudeSession(): Session {
  return sessionNamed("session-1", "Fix the build", billing.id, "claude");
}

type Options = Parameters<typeof startSessionsRust>[0];

async function openApp(options: Options = {}, at = "/session/session-1") {
  const rust = startSessionsRust({
    sessions: [claudeSession()],
    folders: [billing],
    hooks: () => allListed,
    ...options,
  });
  const user = userEvent.setup();
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App history={history} />);
  await screen.findByRole("main");
  return { rust, user, history };
}

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });
const hooksOf = (event: string) => screen.findByRole("list", { name: `${event} hooks` });
const rowOf = async (event: string, text: string) => {
  const row = within(await hooksOf(event))
    .getAllByRole("listitem")
    .find((item) => item.textContent.includes(text));
  if (!row) throw new Error(`no ${event} hook with ${text}`);
  return row;
};
const hookReads = (rust: ReturnType<typeof startSessionsRust>) => rust.callsTo("claude_hooks");

/** Opens the Hooks tab from the sidebar: the Claude Code row, then its Hooks tab. */
async function openHooks(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(sidebar()).getByRole("link", { name: "Claude Code" }));
  await screen.findByRole("heading", { level: 1, name: "Claude Code" });
  const tabs = within(sidebar()).getByRole("navigation", { name: "Claude Code tabs" });
  await user.click(within(tabs).getByRole("link", { name: "Hooks" }));
  await screen.findByText(readOnly);
}

const readOnly =
  "Read only. To change a hook, open its settings file: Claude Code applies the change by itself.";

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("The Hooks tab of the Claude Code page (ADR 0079)", () => {
  it("is a tab between Permissions and Skills in the page's sidebar", async () => {
    const { user, history } = await openApp();

    await openHooks(user);

    const tabs = within(sidebar()).getByRole("navigation", { name: "Claude Code tabs" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Memory", "Permissions", "Hooks", "Skills"]);
    expect(history.location.pathname).toBe("/claude/hooks");
  });

  it("/hooks is listed, opens Hooks on the session's project, and sends nothing to Claude Code", async () => {
    const { rust, user, history } = await openApp();
    const box = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: /^Model:/ });

    await user.type(box, "/hook");
    expect(await screen.findByRole("option", { name: /^\/hooks/ })).toHaveTextContent(
      "Show the hooks Claude Code runs in this project",
    );
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    expect(history.location.pathname).toBe("/claude/hooks");
    expect(screen.getByRole("button", { name: "Project: billing-api" })).toBeVisible();
    expect(await rowOf("PreToolUse", "./scripts/check.sh")).toBeVisible();
    expect(hookReads(rust).at(-1)).toEqual({ projectId: billing.id });
    expect(rust.sent()).toHaveLength(0);
  });

  it("lists the hooks by event, each with its matcher, type, what it runs and where it comes from", async () => {
    const { user } = await openApp();
    await openHooks(user);

    const events = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(events).toEqual(["SessionStart", "PreToolUse", "PostToolUse", "Stop"]);
    const check = await rowOf("PreToolUse", "./scripts/check.sh");
    expect(check).toHaveTextContent("Command");
    expect(check).toHaveTextContent("Matches Bash");
    expect(check).toHaveTextContent("Project");
    const scan = await rowOf("PreToolUse", "scan");
    expect(scan).toHaveTextContent("MCP tool");
    expect(scan).toHaveTextContent("scan on scanner");
    expect(scan).toHaveTextContent("Local");
    expect(scan).not.toHaveTextContent("Matches");
    const audit = await rowOf("PreToolUse", "https://hooks.example.com/pre");
    expect(audit).toHaveTextContent("HTTP");
    expect(audit).toHaveTextContent("Managed");
    expect(await rowOf("SessionStart", "Say what changed")).toHaveTextContent("Prompt");
    expect(await rowOf("PostToolUse", "${CLAUDE_PLUGIN_ROOT}/fmt")).toHaveTextContent(
      "Plugin formatter",
    );
    expect(await rowOf("Stop", "notify-send done")).toHaveTextContent("User");
    expect(screen.queryByRole("list", { name: "Settings that stop hooks" })).toBeNull();
    expect(screen.queryByText("Not run")).toBeNull();
  });

  it("names the setting that stops hooks and its file, and marks each hook Claude Code does not run", async () => {
    const { rust, user } = await openApp({
      hooks: () =>
        stoppedBy([
          {
            setting: "disableAllHooks",
            stops: "allButManaged",
            scope: "project",
            path: projectFile,
          },
        ]),
    });
    await openHooks(user);

    const stops = await stopsList();
    expect(stops).toHaveTextContent(`disableAllHooks ${allButManaged}`);
    expect(stops).toHaveTextContent(`Project · ${projectFile}`);
    expect(await rowOf("Stop", "notify-send done")).toHaveTextContent("Not run");
    expect(await rowOf("PostToolUse", "fmt")).toHaveTextContent("Not run");
    expect(await rowOf("PreToolUse", "https://hooks.example.com/pre")).not.toHaveTextContent(
      "Not run",
    );

    await user.click(within(stops).getByRole("button", { name: `Open file ${projectFile}` }));
    expect(rust.callsTo("open_claude_settings_file")).toEqual([
      { projectId: billing.id, path: projectFile },
    ]);
  });

  it("says when managed settings stop every hook, and each setting that stops hooks", async () => {
    const { user } = await openApp({
      hooks: () =>
        stoppedBy(
          [
            { setting: "disableAllHooks", stops: "all", scope: "managed", path: managedFile },
            {
              setting: "allowManagedHooksOnly",
              stops: "allButManaged",
              scope: "managed",
              path: managedFile,
            },
          ],
          billingHooks.map((hook) => ({ ...hook, runs: false })),
        ),
    });
    await openHooks(user);

    const stops = within(await stopsList()).getAllByRole("listitem");
    expect(stops).toHaveLength(2);
    expect(stops[0]).toHaveTextContent("disableAllHooks stops every hook, the managed ones too.");
    expect(stops[0]).toHaveTextContent(`Managed · ${managedFile}`);
    expect(stops[1]).toHaveTextContent(`allowManagedHooksOnly ${allButManaged}`);
    expect(await rowOf("PreToolUse", "https://hooks.example.com/pre")).toHaveTextContent("Not run");
  });

  it("Open file opens the settings file a hook comes from; a plugin's hook has none", async () => {
    const { rust, user } = await openApp();
    await openHooks(user);

    await user.click(
      within(await rowOf("PreToolUse", "scan")).getByRole("button", {
        name: `Open file ${localFile}`,
      }),
    );

    expect(rust.callsTo("open_claude_settings_file")).toEqual([
      { projectId: billing.id, path: localFile },
    ]);
    expect(
      within(await rowOf("PostToolUse", "fmt")).queryByRole("button", { name: /^Open file/ }),
    ).toBeNull();
  });

  it("shows a settings file that does not parse as broken, with Open file, and still lists the rest", async () => {
    const { rust, user } = await openApp({
      hooks: () => ({
        hooks: billingHooks.filter(
          (hook) => hook.origin.kind !== "settingsFile" || hook.origin.scope !== "project",
        ),
        broken: [
          { scope: "project", path: projectFile, why: "expected value at line 1 column 23" },
        ],
        pluginsListed: true,
        stops: [],
      }),
    });
    await openHooks(user);

    const broken = await screen.findByRole("list", { name: "Broken settings files" });
    expect(broken).toHaveTextContent("Project");
    expect(broken).toHaveTextContent(projectFile);
    expect(broken).toHaveTextContent("This settings file isn't valid JSON.");
    expect(broken).toHaveTextContent("expected value at line 1 column 23");
    expect(broken).toHaveTextContent("ARD-AGT-036");
    await user.click(within(broken).getByRole("button", { name: `Open file ${projectFile}` }));
    expect(rust.callsTo("open_claude_settings_file")).toEqual([
      { projectId: billing.id, path: projectFile },
    ]);
    expect(await rowOf("Stop", "notify-send done")).toBeVisible();
    expect(await rowOf("PreToolUse", "scan")).toBeVisible();
  });

  it("says why a settings file could not be opened, with its code", async () => {
    const { user } = await openApp({ failing: { open_claude_settings_file: "ARD-AGT-037" } });
    await openHooks(user);

    await user.click(
      within(await rowOf("Stop", "notify-send")).getByRole("button", {
        name: `Open file ${userFile}`,
      }),
    );

    await waitFor(() => {
      expect(screen.getByText("Something went wrong (ARD-AGT-037)")).toBeVisible();
    });
    expect(screen.getByText("The settings file could not be opened.")).toBeVisible();
  });

  it("says when the plugins' hooks could not be listed", async () => {
    const { user } = await openApp({
      hooks: () => ({
        hooks: billingHooks.filter((hook) => hook.origin.kind === "settingsFile"),
        broken: [],
        pluginsListed: false,
        stops: [],
      }),
    });
    await openHooks(user);

    expect(
      await screen.findByText(
        "The hooks of installed plugins aren't shown: Claude Code could not say which plugins it loads.",
      ),
    ).toBeVisible();
  });

  it("says when no hook runs in the project", async () => {
    const { user } = await openApp({
      hooks: () => ({ hooks: [], broken: [], pluginsListed: true, stops: [] }),
    });
    await user.click(within(sidebar()).getByRole("link", { name: "Claude Code" }));
    const tabs = within(sidebar()).getByRole("navigation", { name: "Claude Code tabs" });
    await user.click(within(tabs).getByRole("link", { name: "Hooks" }));

    expect(await screen.findByText("No hooks run in this project.")).toBeVisible();
  });

  it("filters the hooks by what is typed in the sidebar's search", async () => {
    const { user } = await openApp();
    await openHooks(user);

    await user.type(
      within(sidebar()).getByRole("searchbox", { name: "Search Claude Code" }),
      "formatter",
    );

    await waitFor(() => {
      expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
        "PostToolUse",
      ]);
    });
    await user.type(
      within(sidebar()).getByRole("searchbox", { name: "Search Claude Code" }),
      " nothing like it",
    );
    expect(await screen.findByText("No hook matches the search.")).toBeVisible();
  });

  it("reads the hooks again on a project change and when the window gets the focus back", async () => {
    const { rust, user } = await openApp();
    await openHooks(user);
    await hooksOf("Stop");
    const before = hookReads(rust).length;

    fireEvent.focus(globalThis.window);
    await waitFor(() => {
      expect(hookReads(rust).length).toBeGreaterThan(before);
    });

    await user.click(screen.getByRole("button", { name: "Project: billing-api" }));
    await user.click(await screen.findByRole("menuitemradio", { name: /^Playground/ }));
    await waitFor(() => {
      expect(hookReads(rust).at(-1)).toEqual({ projectId: "playground" });
    });
  });

  it("has no accessibility violations", async () => {
    const { user } = await openApp({
      hooks: () => ({
        ...stoppedBy([
          { setting: "disableAllHooks", stops: "allButManaged", scope: "user", path: userFile },
        ]),
        broken: [{ scope: "local", path: localFile, why: "EOF while parsing" }],
      }),
    });
    await openHooks(user);
    await hooksOf("Stop");
    await animationsDone(document.body);

    await expectNoAccessibilityViolations(document.body);
  });
});
