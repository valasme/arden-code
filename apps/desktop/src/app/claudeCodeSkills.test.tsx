import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type {
  Detection,
  Session,
  SettingsScope,
  Skill,
  SkillSource,
  SkillState,
  Skills,
} from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, playground, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const billing = folderProject("project-1", "billing-api", true);

const skill = (
  name: string,
  source: SkillSource,
  tokens: number | null,
  state: SkillState = "on",
  setIn: SettingsScope | null = null,
  plugin: string | null = null,
): Skill => ({ name, source, plugin, tokens, state, setIn });

/** What Rust reads for billing-api: a skill of each source, in each state. */
const billingSkills: Skills = {
  skills: [
    skill("tidy-notes", "personal", 19),
    skill("old-habits", "personal", null, "off", "local"),
    skill("release-check", "project", 3, "nameOnly", "local"),
    skill("deploy-notes", "project", null, "userInvocableOnly", "user"),
    skill("greet:hello", "plugin", 16, "on", null, "greet"),
    skill("dataviz", "builtIn", 482),
  ],
  listing: { total: 64, included: 52, tokens: 2_400 },
  broken: [],
};

function claudeSession(): Session {
  return sessionNamed("session-1", "Fix the build", billing.id, "claude");
}

type Options = Parameters<typeof startSessionsRust>[0];

async function openApp(options: Options = {}, at = "/session/session-1") {
  const rust = startSessionsRust({
    sessions: [claudeSession()],
    folders: [billing],
    skills: () => billingSkills,
    ...options,
  });
  const user = userEvent.setup();
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App history={history} />);
  await screen.findByRole("main");
  return { rust, user, history };
}

const skillsTab = `/claude/skills?project=${billing.id}`;
const skillList = () => screen.findByRole("list", { name: "Skills" });
const rowIn = (list: HTMLElement, name: string) => {
  const row = within(list)
    .getAllByRole("listitem")
    .find((item) => item.querySelector("code")?.textContent === name);
  if (!row) throw new Error(`no skill ${name}`);
  return row;
};
const rowOf = async (name: string) => rowIn(await skillList(), name);
const rowOfNow = (name: string) => rowIn(screen.getByRole("list", { name: "Skills" }), name);
/** The On, Name only and Off of the skill `name`. */
const statesOf = (name: string) =>
  within(rowOfNow(name)).getByRole("radiogroup", { name: `Turn ${name} on or off` });

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });

describe("The Skills tab of the Claude Code page (ADR 0079)", () => {
  it("is the tab after Hooks in the page's sidebar", async () => {
    const { user, history } = await openApp();

    await user.click(within(sidebar()).getByRole("link", { name: "Claude Code" }));
    const tabs = within(sidebar()).getByRole("navigation", { name: "Claude Code tabs" });
    await user.click(within(tabs).getByRole("link", { name: "Skills" }));

    expect(
      within(tabs)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Memory", "Permissions", "Hooks", "Skills"]);
    expect(await skillList()).toBeVisible();
    expect(history.location.pathname).toBe("/claude/skills");
  });

  it("/skills is listed, opens Skills on the session's project, and sends nothing to Claude Code", async () => {
    const { rust, user, history } = await openApp();
    const box = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: /^Model:/ });

    await user.type(box, "/skil");
    expect(await screen.findByRole("option", { name: /^\/skills/ })).toHaveTextContent(
      "Turn the skills Claude Code lists in this project on or off",
    );
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    expect(history.location.pathname).toBe("/claude/skills");
    expect(screen.getByRole("button", { name: "Project: billing-api" })).toBeVisible();
    expect(await rowOf("tidy-notes")).toBeVisible();
    expect(rust.callsTo("claude_skills").at(-1)).toEqual({ projectId: billing.id });
    expect(rust.sent()).toHaveLength(0);
  });

  it("/skill-doctor is listed, opens Skills on the session's project sorted by tokens, largest first, and sends nothing to Claude Code", async () => {
    const { rust, user, history } = await openApp();
    const box = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: /^Model:/ });

    await user.type(box, "/skill-doc");
    expect(await screen.findByRole("option", { name: /^\/skill-doctor/ })).toBeVisible();
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    expect(history.location.pathname).toBe("/claude/skills");
    expect(screen.getByRole("button", { name: "Project: billing-api" })).toBeVisible();
    const names = within(await skillList())
      .getAllByRole("listitem")
      .map((item) => item.querySelector("code")?.textContent);
    // Those that aren't listed cost nothing, so they come last, in the order Claude Code gives.
    expect(names).toEqual([
      "dataviz",
      "tidy-notes",
      "greet:hello",
      "release-check",
      "old-habits",
      "deploy-notes",
    ]);
    expect(rust.callsTo("claude_skills").at(-1)).toEqual({ projectId: billing.id });
    expect(rust.sent()).toHaveLength(0);
  });

  it("sorted by tokens, shows each skill as the tab does, User only too, with no count of its uses", async () => {
    await openApp({}, `${skillsTab}&sort=tokens`);
    const list = await skillList();
    /** What a row says under the skill's name. */
    const linesOf = (name: string) =>
      [...rowIn(list, name).querySelectorAll("p")].map((line) => line.textContent);

    expect(linesOf("dataviz")).toEqual(["Built-in · 482 tokens"]);
    expect(linesOf("tidy-notes")).toEqual(["Personal · 19 tokens"]);
    expect(linesOf("deploy-notes")).toEqual([
      "Project · Not listed",
      "User only: Claude doesn't see it, and you can run it as /deploy-notes.",
    ]);
    for (const name of ["On", "Name only", "Off"]) {
      expect(within(statesOf("deploy-notes")).getByRole("radio", { name })).not.toBeChecked();
    }
  });

  it("lists every skill with its source and tokens, what the listing costs, and how many didn't fit", async () => {
    await openApp({}, skillsTab);

    const names = within(await skillList())
      .getAllByRole("listitem")
      .map((item) => item.querySelector("code")?.textContent);
    expect(names).toEqual([
      "tidy-notes",
      "old-habits",
      "release-check",
      "deploy-notes",
      "greet:hello",
      "dataviz",
    ]);
    expect(await rowOf("tidy-notes")).toHaveTextContent("Personal · 19 tokens");
    expect(await rowOf("release-check")).toHaveTextContent("Project · 3 tokens");
    expect(await rowOf("greet:hello")).toHaveTextContent("Plugin greet · 16 tokens");
    expect(await rowOf("dataviz")).toHaveTextContent("Built-in · 482 tokens");
    // Claude Code leaves a skill that is off out of its listing: it costs nothing.
    expect(await rowOf("old-habits")).toHaveTextContent("Personal · Not listed");
    expect(screen.getByText("The skill listing costs 2.4K tokens on every turn.")).toBeVisible();
    expect(screen.getByText("12 of 64 skills are listed without their description.")).toBeVisible();
  });

  it("On, Name only and Off write the skill's state, and the tab reads again", async () => {
    const { rust, user } = await openApp({}, skillsTab);
    await rowOf("tidy-notes");

    expect(within(statesOf("tidy-notes")).getByRole("radio", { name: "On" })).toBeChecked();
    expect(
      within(statesOf("release-check")).getByRole("radio", { name: "Name only" }),
    ).toBeChecked();
    expect(within(statesOf("old-habits")).getByRole("radio", { name: "Off" })).toBeChecked();
    const reads = rust.callsTo("claude_skills").length;

    await user.click(within(statesOf("tidy-notes")).getByRole("radio", { name: "Name only" }));

    await waitFor(() => {
      expect(rust.callsTo("set_claude_skill_state")).toEqual([
        { projectId: billing.id, name: "tidy-notes", state: "nameOnly" },
      ]);
    });
    await waitFor(() => {
      expect(rust.callsTo("claude_skills").length).toBeGreaterThan(reads);
    });

    await user.click(within(statesOf("old-habits")).getByRole("radio", { name: "On" }));
    await user.click(within(statesOf("dataviz")).getByRole("radio", { name: "Off" }));

    await waitFor(() => {
      expect(rust.callsTo("set_claude_skill_state").slice(1)).toEqual([
        { projectId: billing.id, name: "old-habits", state: "on" },
        { projectId: billing.id, name: "dataviz", state: "off" },
      ]);
    });
  });

  it("shows a skill set to user-invocable-only in a terminal as User only, and On replaces it", async () => {
    const { rust, user } = await openApp({}, skillsTab);
    const row = await rowOf("deploy-notes");
    const states = within(row).getByRole("radiogroup", { name: "Turn deploy-notes on or off" });

    expect(row).toHaveTextContent(
      "User only: Claude doesn't see it, and you can run it as /deploy-notes.",
    );
    for (const name of ["On", "Name only", "Off"]) {
      expect(within(states).getByRole("radio", { name })).not.toBeChecked();
    }

    await user.click(within(states).getByRole("radio", { name: "On" }));

    await waitFor(() => {
      expect(rust.callsTo("set_claude_skill_state")).toEqual([
        { projectId: billing.id, name: "deploy-notes", state: "on" },
      ]);
    });
  });

  it("a plugin's skill has no switch, and links to the Plugins page", async () => {
    const { user, history } = await openApp({}, skillsTab);
    const row = await rowOf("greet:hello");

    expect(within(row).queryByRole("radiogroup")).toBeNull();
    expect(row).toHaveTextContent("Turned on and off with its plugin, greet.");

    await user.click(within(row).getByRole("link", { name: "Open Plugins for greet" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Plugins" })).toBeVisible();
    expect(history.location.pathname).toBe("/plugins/installed");
  });

  it("without Claude Code, says how to install it as Plugins does, and lists nothing", async () => {
    const missing: Detection = {
      cli: "claude",
      installed: false,
      path: null,
      version: null,
      minimumVersion: "2.1.223",
      tooOld: false,
      signedIn: null,
      installUrl: "https://code.claude.com/docs/en/setup",
    };
    const { rust } = await openApp({ detections: [missing] }, skillsTab);

    expect(await screen.findByText("Claude Code is not installed.")).toBeVisible();
    expect(
      screen.getByText("Install Claude Code (Settings → Agents shows how), then look again."),
    ).toBeVisible();
    expect(screen.getByText("ARD-AGT-007")).toBeVisible();
    expect(screen.queryByRole("list", { name: "Skills" })).toBeNull();
    expect(screen.queryByText(/The skill listing costs/)).toBeNull();
    expect(rust.callsTo("claude_skills")).toEqual([]);
  });

  it("says that Claude Code lists a project's skills once the project is trusted", async () => {
    const unlisted: Skills = { skills: [], listing: null, broken: [] };
    const untrusted = folderProject("project-1", "billing-api", false);
    await openApp({ folders: [untrusted], skills: () => unlisted }, skillsTab);

    expect(
      await screen.findByText(
        "Claude Code lists this project's skills once you trust the project.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("list", { name: "Skills" })).toBeNull();
  });

  it("says when Claude Code could not be asked what it lists", async () => {
    const unlisted: Skills = { skills: [], listing: null, broken: [] };
    await openApp({ skills: () => unlisted }, skillsTab);

    expect(
      await screen.findByText("No skills are shown: Claude Code could not be asked what it lists."),
    ).toBeVisible();
    expect(screen.queryByRole("list", { name: "Skills" })).toBeNull();
  });

  it("a skill your organization sets shows its state, which can't be changed here", async () => {
    const managed: Skills = {
      ...billingSkills,
      skills: [skill("code-review", "builtIn", 3, "nameOnly", "managed")],
    };
    await openApp({ skills: () => managed }, skillsTab);
    const row = await rowOf("code-review");

    expect(row).toHaveTextContent("Set by your organization.");
    const states = within(row).getByRole("radiogroup", { name: "Turn code-review on or off" });
    expect(within(states).getByRole("radio", { name: "Name only" })).toBeChecked();
    for (const name of ["On", "Name only", "Off"]) {
      expect(within(states).getByRole("radio", { name })).toBeDisabled();
    }
  });

  it("in the Playground, says a change goes to your own settings, for every project", async () => {
    const { rust, user } = await openApp({}, `/claude/skills?project=${playground.id}`);
    const row = await rowOf("tidy-notes");

    expect(
      screen.getByText(
        "In the Playground, a change is saved in your own settings.json, for every project.",
      ),
    ).toBeVisible();

    await user.click(
      within(within(row).getByRole("radiogroup")).getByRole("radio", { name: "Off" }),
    );

    await waitFor(() => {
      expect(rust.callsTo("set_claude_skill_state")).toEqual([
        { projectId: playground.id, name: "tidy-notes", state: "off" },
      ]);
    });
  });

  it("lists a settings file that does not parse as broken, with Open file, and says why a change was not written to it", async () => {
    const localFile = String.raw`C:\Work\billing-api\.claude\settings.local.json`;
    const { rust, user } = await openApp(
      {
        skills: () => ({
          ...billingSkills,
          broken: [{ scope: "local", path: localFile, why: "EOF while parsing an object" }],
        }),
        failing: { set_claude_skill_state: "ARD-AGT-036" },
      },
      skillsTab,
    );

    const broken = await screen.findByRole("list", { name: "Broken settings files" });
    expect(broken).toHaveTextContent(`Local${localFile}`);
    await user.click(within(broken).getByRole("button", { name: `Open file ${localFile}` }));

    await waitFor(() => {
      expect(rust.callsTo("open_claude_settings_file")).toEqual([
        { projectId: billing.id, path: localFile },
      ]);
    });

    const row = await rowOf("tidy-notes");
    await user.click(
      within(within(row).getByRole("radiogroup")).getByRole("radio", { name: "Off" }),
    );

    await waitFor(() => {
      expect(screen.getByText("Something went wrong (ARD-AGT-036)")).toBeVisible();
    });
  });

  it("filters the skills by the sidebar's search, by name and source", async () => {
    const { user } = await openApp({}, skillsTab);
    await rowOf("tidy-notes");
    const search = within(sidebar()).getByRole("searchbox", { name: "Search Claude Code" });

    await user.type(search, "built-in");

    await waitFor(async () => {
      const names = within(await skillList())
        .getAllByRole("listitem")
        .map((item) => item.querySelector("code")?.textContent);
      expect(names).toEqual(["dataviz"]);
    });

    await user.clear(search);
    await user.type(search, "release");

    await waitFor(async () => {
      const names = within(await skillList())
        .getAllByRole("listitem")
        .map((item) => item.querySelector("code")?.textContent);
      expect(names).toEqual(["release-check"]);
    });

    await user.clear(search);
    await user.type(search, "nothing like it");

    expect(await screen.findByText("No skill matches the search.")).toBeVisible();
  });

  it("says when Claude Code lists no skills in the project", async () => {
    await openApp(
      { skills: () => ({ skills: [], listing: { total: 0, included: 0, tokens: 0 }, broken: [] }) },
      skillsTab,
    );

    expect(await screen.findByText("Claude Code lists no skills in this project.")).toBeVisible();
    expect(screen.queryByText(/listed without their description/)).toBeNull();
  });

  it("has no accessibility violations, with a skill of each source and state", async () => {
    await openApp(
      {
        skills: () => ({
          ...billingSkills,
          skills: [
            ...billingSkills.skills,
            skill("code-review", "builtIn", 3, "nameOnly", "managed"),
          ],
        }),
      },
      skillsTab,
    );
    await rowOf("code-review");

    await expectNoAccessibilityViolations(document.body);
  });

  it("has no accessibility violations, sorted by tokens", async () => {
    await openApp({}, `${skillsTab}&sort=tokens`);
    await rowOf("deploy-notes");

    await expectNoAccessibilityViolations(document.body);
  });
});
