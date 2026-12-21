import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type {
  PermissionBehavior,
  PermissionRule,
  PermissionRules,
  RuleAdded,
  Session,
  SettingsScope,
} from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, playground, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const billing = folderProject("project-1", "billing-api", true);
const userFile = "C:\\Users\\me\\.claude\\settings.json";
const projectFile = "C:\\Work\\billing-api\\.claude\\settings.json";
const localFile = "C:\\Work\\billing-api\\.claude\\settings.local.json";
const managedFile = "C:\\Program Files\\ClaudeCode\\managed-settings.d\\10-security.json";

const rule = (
  behavior: PermissionBehavior,
  text: string,
  scope: SettingsScope,
  path: string,
): PermissionRule => ({ behavior, rule: text, scope, path });

/** What Rust reads for billing-api: rules of each behavior, from each scope. */
const billingRules: PermissionRule[] = [
  rule("allow", "Read", "user", userFile),
  rule("allow", "Bash(npm test)", "project", projectFile),
  rule("allow", "Edit(src/**)", "local", localFile),
  rule("ask", "Bash(git push:*)", "project", projectFile),
  rule("deny", "WebFetch", "user", userFile),
  rule("deny", "Read(./.env)", "managed", managedFile),
];

const projectAllow = "Applies once you trust the folder in claude in a terminal.";
const addingProjectAllow =
  "Claude Code applies allow rules from this file once you trust the folder in claude in a terminal.";

const listed = (rules = billingRules): PermissionRules => ({ rules, broken: [] });

function claudeSession(): Session {
  return sessionNamed("session-1", "Fix the build", billing.id, "claude");
}

type Options = Parameters<typeof startSessionsRust>[0];

async function openApp(options: Options = {}, at = "/session/session-1") {
  const rust = startSessionsRust({
    sessions: [claudeSession()],
    folders: [billing],
    permissionRules: () => listed(),
    ...options,
  });
  const user = userEvent.setup();
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App history={history} />);
  await screen.findByRole("main");
  return { rust, user, history };
}

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });
const listOf = (behavior: string) => screen.findByRole("list", { name: `${behavior} rules` });
const rowOf = async (behavior: string, text: string) => {
  const row = within(await listOf(behavior))
    .getAllByRole("listitem")
    .find((item) => item.querySelector("code")?.textContent === text);
  if (!row) throw new Error(`no ${behavior} rule ${text}`);
  return row;
};
/** The rules of one list, as they read. */
const texts = async (behavior: string) =>
  within(await listOf(behavior))
    .getAllByRole("listitem")
    .map((item) => item.querySelector("code")?.textContent);
const addForm = () => screen.getByRole("form", { name: "Add rule" });
const ruleReads = (rust: ReturnType<typeof startSessionsRust>) =>
  rust.callsTo("claude_permission_rules");

/** Opens the Permissions tab from the sidebar: the Claude Code row, then its Permissions tab. */
async function openPermissions(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(sidebar()).getByRole("link", { name: "Claude Code" }));
  await screen.findByRole("heading", { level: 1, name: "Claude Code" });
  const tabs = within(sidebar()).getByRole("navigation", { name: "Claude Code tabs" });
  await user.click(within(tabs).getByRole("link", { name: "Permissions" }));
  await listOf("Allow");
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("The Permissions tab of the Claude Code page (ADR 0079)", () => {
  it("is a tab between Memory and Hooks in the page's sidebar", async () => {
    const { user, history } = await openApp();

    await openPermissions(user);

    const tabs = within(sidebar()).getByRole("navigation", { name: "Claude Code tabs" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Memory", "Permissions", "Hooks", "Skills"]);
    expect(history.location.pathname).toBe("/claude/permissions");
  });

  it("/permissions is listed, opens Permissions on the session's project, and sends nothing to Claude Code", async () => {
    const { rust, user, history } = await openApp();
    const box = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: /^Model:/ });

    await user.type(box, "/permis");
    expect(await screen.findByRole("option", { name: /^\/permissions/ })).toHaveTextContent(
      "Allow, ask for or deny Claude's tools in this project",
    );
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    expect(history.location.pathname).toBe("/claude/permissions");
    expect(screen.getByRole("button", { name: "Project: billing-api" })).toBeVisible();
    expect(await rowOf("Allow", "Bash(npm test)")).toBeVisible();
    expect(ruleReads(rust).at(-1)).toEqual({ projectId: billing.id });
    expect(rust.sent()).toHaveLength(0);
  });

  it("lists the rules by behavior, each with its file; a project allow rule says when it applies", async () => {
    const { user } = await openApp();
    await openPermissions(user);

    expect(await texts("Allow")).toEqual(["Read", "Bash(npm test)", "Edit(src/**)"]);
    expect(await texts("Ask")).toEqual(["Bash(git push:*)"]);
    expect(await texts("Deny")).toEqual(["WebFetch", "Read(./.env)"]);
    expect(await rowOf("Allow", "Read")).toHaveTextContent(`User · ${userFile}`);
    expect(await rowOf("Allow", "Edit(src/**)")).toHaveTextContent(`Local · ${localFile}`);
    expect(await rowOf("Deny", "Read(./.env)")).toHaveTextContent(`Managed · ${managedFile}`);
    expect(await rowOf("Allow", "Bash(npm test)")).toHaveTextContent(projectAllow);
    expect(await rowOf("Ask", "Bash(git push:*)")).not.toHaveTextContent(projectAllow);
    expect(await rowOf("Allow", "Edit(src/**)")).not.toHaveTextContent(projectAllow);
  });

  it("Remove takes a rule out of its file, and the rules are read again; a managed rule has no actions", async () => {
    let rules = billingRules;
    const { rust, user } = await openApp({ permissionRules: () => listed(rules) });
    await openPermissions(user);

    rules = billingRules.filter((listedRule) => listedRule.rule !== "Edit(src/**)");
    await user.click(
      within(await rowOf("Allow", "Edit(src/**)")).getByRole("button", {
        name: "Remove Edit(src/**) from Local",
      }),
    );

    expect(rust.callsTo("remove_claude_permission_rule")).toEqual([
      { projectId: billing.id, behavior: "allow", rule: "Edit(src/**)", path: localFile },
    ]);
    await waitFor(async () => {
      expect(await listOf("Allow")).not.toHaveTextContent("Edit(src/**)");
    });
    expect(within(await rowOf("Deny", "Read(./.env)")).queryByRole("button")).toBeNull();
  });

  it("Add rule writes an allow rule For you, in this project by default, and the rules are read again", async () => {
    let rules = billingRules;
    const { rust, user } = await openApp({
      permissionRules: () => listed(rules),
      ruleAdded: () => {
        rules = [...billingRules, rule("allow", "Bash(cargo test)", "local", localFile)];
        return { kind: "added" };
      },
    });
    await openPermissions(user);
    const form = addForm();

    expect(within(form).getByRole("radio", { name: "Allow" })).toBeChecked();
    expect(within(form).getByRole("radio", { name: /^For you, in this project/ })).toBeChecked();
    await user.type(within(form).getByRole("textbox", { name: "Rule" }), "Bash(cargo test)");
    await user.click(within(form).getByRole("button", { name: "Add rule" }));

    expect(rust.callsTo("add_claude_permission_rule")).toEqual([
      { projectId: billing.id, behavior: "allow", rule: "Bash(cargo test)", scope: "local" },
    ]);
    expect(await rowOf("Allow", "Bash(cargo test)")).toHaveTextContent(`Local · ${localFile}`);
    expect(within(form).getByRole("textbox", { name: "Rule" })).toHaveValue("");
  });

  it("Add rule offers three places; For everyone in this project says it changes a shared file", async () => {
    const { rust, user } = await openApp();
    await openPermissions(user);
    const form = addForm();

    expect(
      within(within(form).getByRole("radiogroup", { name: "Where" })).getAllByRole("radio"),
    ).toHaveLength(3);
    const everyone = within(form).getByRole("radio", { name: /^For everyone in this project/ });
    expect(everyone).toHaveAccessibleName(
      expect.stringContaining("Changes .claude/settings.json, a file shared with the project"),
    );
    expect(within(form).getByRole("radio", { name: /^For you, in every project/ })).toBeVisible();

    await user.click(everyone);
    expect(form).toHaveTextContent(addingProjectAllow);
    await user.click(within(form).getByRole("radio", { name: "Deny" }));
    expect(form).not.toHaveTextContent(addingProjectAllow);
    await user.type(within(form).getByRole("textbox", { name: "Rule" }), "WebFetch");
    await user.click(within(form).getByRole("button", { name: "Add rule" }));

    expect(rust.callsTo("add_claude_permission_rule")).toEqual([
      { projectId: billing.id, behavior: "deny", rule: "WebFetch", scope: "project" },
    ]);
  });

  it("asks for trust before writing the project or local file of a project not trusted", async () => {
    const untrusted = folderProject("project-1", "billing-api", false);
    const { rust, user } = await openApp({ folders: [untrusted] });
    await openPermissions(user);
    const form = addForm();
    await user.type(within(form).getByRole("textbox", { name: "Rule" }), "Bash(cargo test)");

    await user.click(within(form).getByRole("button", { name: "Add rule" }));
    const trust = await screen.findByRole("alertdialog");
    await user.click(within(trust).getByRole("button", { name: "Cancel" }));

    expect(rust.callsTo("trust_project")).toEqual([]);
    expect(rust.callsTo("add_claude_permission_rule")).toEqual([]);

    await user.click(within(form).getByRole("button", { name: "Add rule" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Trust folder" }),
    );

    await waitFor(() => {
      expect(rust.callsTo("add_claude_permission_rule")).toEqual([
        { projectId: untrusted.id, behavior: "allow", rule: "Bash(cargo test)", scope: "local" },
      ]);
    });
    expect(rust.callsTo("trust_project")).toEqual([{ projectId: untrusted.id }]);
  });

  it("asks for trust before removing a local rule of a project not trusted", async () => {
    const untrusted = folderProject("project-1", "billing-api", false);
    const { rust, user } = await openApp({ folders: [untrusted] });
    await openPermissions(user);

    await user.click(
      within(await rowOf("Allow", "Edit(src/**)")).getByRole("button", {
        name: "Remove Edit(src/**) from Local",
      }),
    );
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(rust.callsTo("remove_claude_permission_rule")).toEqual([]);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    await user.click(
      within(await rowOf("Deny", "WebFetch")).getByRole("button", {
        name: "Remove WebFetch from User",
      }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(rust.callsTo("remove_claude_permission_rule")).toEqual([
      { projectId: untrusted.id, behavior: "deny", rule: "WebFetch", path: userFile },
    ]);
  });

  it("writes the user file of a project not trusted without asking", async () => {
    const untrusted = folderProject("project-1", "billing-api", false);
    const { rust, user } = await openApp({ folders: [untrusted] });
    await openPermissions(user);
    const form = addForm();

    await user.click(within(form).getByRole("radio", { name: /^For you, in every project/ }));
    await user.type(within(form).getByRole("textbox", { name: "Rule" }), "Grep");
    await user.click(within(form).getByRole("button", { name: "Add rule" }));

    expect(rust.callsTo("add_claude_permission_rule")).toEqual([
      { projectId: untrusted.id, behavior: "allow", rule: "Grep", scope: "user" },
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("offers only For you, in every project in the Playground", async () => {
    const { rust, user } = await openApp({}, `/claude/permissions?project=${playground.id}`);
    await listOf("Allow");
    const form = addForm();

    const places = within(within(form).getByRole("radiogroup", { name: "Where" })).getAllByRole(
      "radio",
    );
    expect(places).toHaveLength(1);
    expect(places[0]).toHaveAccessibleName(expect.stringMatching(/^For you, in every project/));
    expect(places[0]).toBeChecked();
    await user.type(within(form).getByRole("textbox", { name: "Rule" }), "Read");
    await user.click(within(form).getByRole("button", { name: "Add rule" }));

    expect(rust.callsTo("add_claude_permission_rule")).toEqual([
      { projectId: playground.id, behavior: "allow", rule: "Read", scope: "user" },
    ]);
  });

  it("says why a malformed rule is refused, and that a rule already there is not added twice", async () => {
    const answers: RuleAdded[] = [
      { kind: "refused", problem: "notClosed" },
      { kind: "alreadyThere" },
    ];
    const { user } = await openApp({
      ruleAdded: () => answers.shift() ?? { kind: "added" },
    });
    await openPermissions(user);
    const form = addForm();
    const box = within(form).getByRole("textbox", { name: "Rule" });

    await user.type(box, "Bash(npm test");
    await user.click(within(form).getByRole("button", { name: "Add rule" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "End the rule with the ) that closes what the tool applies to, such as Bash(npm test).",
    );
    expect(box).toHaveValue("Bash(npm test");

    await user.clear(box);
    await user.type(box, "Read");
    await user.click(within(form).getByRole("button", { name: "Add rule" }));
    expect(await within(form).findByRole("status")).toHaveTextContent(
      "Read is already in that list and file.",
    );
  });

  it("shows a settings file that does not parse as broken, and says why a rule was not written to it", async () => {
    const { rust, user } = await openApp({
      permissionRules: () => ({
        rules: billingRules.filter((listedRule) => listedRule.scope !== "local"),
        broken: [{ scope: "local", path: localFile, why: "EOF while parsing an object" }],
      }),
      failing: { add_claude_permission_rule: "ARD-AGT-036" },
    });
    await openPermissions(user);

    const broken = await screen.findByRole("list", { name: "Broken settings files" });
    expect(broken).toHaveTextContent(`Local${localFile}`);
    expect(broken).toHaveTextContent("ARD-AGT-036");
    await user.click(within(broken).getByRole("button", { name: `Open file ${localFile}` }));
    expect(rust.callsTo("open_claude_settings_file")).toEqual([
      { projectId: billing.id, path: localFile },
    ]);
    expect(await rowOf("Allow", "Read")).toBeVisible();

    const form = addForm();
    await user.type(within(form).getByRole("textbox", { name: "Rule" }), "Grep");
    await user.click(within(form).getByRole("button", { name: "Add rule" }));
    const why = await within(form).findByRole("alert");
    expect(why).toHaveTextContent("This settings file isn't valid JSON.");
    expect(why).toHaveTextContent("ARD-AGT-036");
  });

  it("the search filters the rules by text, scope and file", async () => {
    const { user } = await openApp();
    await openPermissions(user);

    await user.type(
      within(sidebar()).getByRole("searchbox", { name: "Search Claude Code" }),
      "managed",
    );

    expect(await screen.findAllByText("No rule matches the search.")).toHaveLength(2);
    expect(screen.queryByRole("list", { name: "Allow rules" })).toBeNull();
    expect(await texts("Deny")).toEqual(["Read(./.env)"]);
  });

  it("has no accessibility violations", async () => {
    const { user } = await openApp();
    await openPermissions(user);

    await expectNoAccessibilityViolations(document.body);
  });
});
