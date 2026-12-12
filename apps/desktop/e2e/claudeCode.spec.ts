import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Page } from "@playwright/test";
import { z } from "zod";

import { claudeOnPath, expect, launchApp, test } from "./fixtures";

/** A folder for the test, removed with the others at the end. */
function folderFor(name: string) {
  return mkdtempSync(path.join(tmpdir(), `arden-e2e-${name}-`));
}

/** The folders the stand-in was started in, from its log. */
function startedIn(log: string): string[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("start "))
    .map((line) => z.object({ folder: z.string() }).parse(JSON.parse(line.slice(6))).folder)
    .map((folder) => folder.toLowerCase());
}

/** Opens `folder` with Ctrl+O, which starts a session there, and makes Claude its agent. */
async function openFolder(page: Page, folder: string) {
  await expect(page.getByRole("main")).toBeVisible();
  await page.keyboard.press("Control+O");
  await expect(
    page.getByRole("button", { name: `Project: ${path.basename(folder)}` }),
  ).toBeVisible();
  await expect(page.getByRole("main", { name: "Session" })).toBeVisible();
  await page.getByRole("button", { name: /^Agent: / }).click();
  await page.getByRole("menuitemradio", { name: "Claude" }).click();
}

/** The row of the Memory tab whose path ends with `ending`. */
function rowOf(page: Page, ending: string) {
  return page
    .getByRole("list", { name: "Memory files" })
    .getByRole("listitem")
    .filter({ hasText: ending });
}

/** How many `reload_skills` requests the stand-ins read, from their log (ADR 0079). */
function skillReloads(log: string): number {
  if (!existsSync(log)) return 0;
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("read ") && line.includes('"subtype":"reload_skills"'))
    .length;
}

/** The text of each message the stand-ins were sent, from their log. */
function messagesSent(log: string): string[] {
  if (!existsSync(log)) return [];
  const frame = z.object({
    type: z.literal("user"),
    message: z.object({
      content: z.union([z.string(), z.array(z.object({ text: z.string().optional() }))]),
    }),
  });
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("read ") && line.includes('"type":"user"'))
    .map((line) => frame.safeParse(JSON.parse(line.slice(5))))
    .flatMap((parsed) => (parsed.success ? [parsed.data.message.content] : []))
    .map((content) =>
      typeof content === "string" ? content : content.map((part) => part.text ?? "").join(""),
    );
}

/** Writes `text` to `file`, creating its folder. */
function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A settings file's event map with one command hook at `event`, narrowed by `matcher`. */
function command(event: string, matcher: string | null, run: string) {
  const group = matcher === null ? {} : { matcher };
  return { [event]: [{ ...group, hooks: [{ type: "command", command: run }] }] };
}

test.describe("The Claude Code page in the real app (ADR 0079)", () => {
  test("/memory opens Memory with the files Claude Code loads in the project and their tokens", async () => {
    const project = folderFor("project");
    const configuration = folderFor("claude-config");
    writeFileSync(path.join(project, "CLAUDE.md"), "# Billing API\n\nRun the tests with pnpm.\n");
    writeFileSync(path.join(configuration, "CLAUDE.md"), "Answer in British English.\n");
    const log = path.join(project, "..", `${path.basename(project)}-claude.log`);
    const claude = claudeOnPath({ log });
    const app = await launchApp({
      env: {
        ...claude.env,
        ARDEN_CODE_FOLDER_DIALOG_ANSWER: project,
        CLAUDE_CONFIG_DIR: configuration,
      },
    });
    try {
      const { page } = app;
      await openFolder(page, project);
      const session = page.getByRole("main", { name: "Session" });
      const box = page.getByRole("textbox", { name: "Message" });
      await box.fill("Hello in the project");
      await box.press("Enter");
      const name = path.basename(project);
      const question = page.getByRole("alertdialog", { name: `Trust “${name}”?` });
      await question.getByRole("button", { name: "Trust folder" }).click();
      await expect(session.getByText("You said: Hello in the project")).toBeVisible({
        timeout: 30_000,
      });

      await box.fill("/memory");
      await box.press("Enter");

      await expect(page.getByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
      await expect(page.getByRole("button", { name: `Project: ${name}` })).toBeVisible();
      // The session's own Claude Code says what it loaded: a token for every four bytes and one.
      await expect(rowOf(page, path.join(path.basename(project), "CLAUDE.md"))).toContainText(
        "Project",
      );
      await expect(rowOf(page, path.join(path.basename(project), "CLAUDE.md"))).toContainText(
        "11 tokens",
        {
          timeout: 30_000,
        },
      );
      await expect(rowOf(page, path.join(path.basename(configuration), "CLAUDE.md"))).toContainText(
        "7 tokens",
      );
      await expect(rowOf(page, "CLAUDE.local.md")).toContainText("Not created");
      // Nothing was sent to Claude Code, which heard the message before it.
      expect(messagesSent(log)).toEqual(["Hello in the project"]);
    } finally {
      app.kill();
      claude.remove();
      for (const folder of [project, configuration]) {
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      rmSync(log, { force: true });
    }
  });

  test("/hooks opens Hooks with the hooks of every settings file and installed plugin, and a broken file as broken", async () => {
    const project = folderFor("project");
    const configuration = folderFor("claude-config");
    const plugin = folderFor("plugin");
    write(
      path.join(configuration, "settings.json"),
      JSON.stringify({ hooks: command("Stop", null, "notify-send done") }),
    );
    write(
      path.join(project, ".claude", "settings.json"),
      JSON.stringify({ hooks: command("PreToolUse", "Bash", "./scripts/check.sh") }),
    );
    const local = path.join(project, ".claude", "settings.local.json");
    write(local, '{ "hooks": ');
    write(
      path.join(plugin, "hooks", "hooks.json"),
      JSON.stringify({ hooks: command("PostToolUse", "Write|Edit", "${CLAUDE_PLUGIN_ROOT}/fmt") }),
    );
    const log = path.join(project, "..", `${path.basename(project)}-claude.log`);
    const claude = claudeOnPath({
      log,
      plugins: {
        installed: [
          {
            id: "formatter@tools",
            version: "1.0.0",
            scope: "user",
            enabled: true,
            installPath: plugin,
          },
        ],
      },
    });
    const app = await launchApp({
      env: {
        ...claude.env,
        ARDEN_CODE_FOLDER_DIALOG_ANSWER: project,
        CLAUDE_CONFIG_DIR: configuration,
      },
    });
    try {
      const { page } = app;
      await openFolder(page, project);
      const session = page.getByRole("main", { name: "Session" });
      const box = page.getByRole("textbox", { name: "Message" });
      await box.fill("Hello in the project");
      await box.press("Enter");
      const name = path.basename(project);
      const question = page.getByRole("alertdialog", { name: `Trust “${name}”?` });
      await question.getByRole("button", { name: "Trust folder" }).click();
      await expect(session.getByText("You said: Hello in the project")).toBeVisible({
        timeout: 30_000,
      });

      await box.fill("/hooks");
      await box.press("Enter");

      await expect(page.getByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
      await expect(page.getByRole("button", { name: `Project: ${name}` })).toBeVisible();
      const hooksOf = (event: string) =>
        page.getByRole("list", { name: `${event} hooks` }).getByRole("listitem");
      await expect(hooksOf("PreToolUse").filter({ hasText: "./scripts/check.sh" })).toContainText(
        "Matches Bash",
      );
      await expect(hooksOf("PreToolUse").filter({ hasText: "./scripts/check.sh" })).toContainText(
        "Project",
      );
      await expect(hooksOf("Stop").filter({ hasText: "notify-send done" })).toContainText("User");
      // The installed plugin's hooks, as Claude Code loads it in the project.
      await expect(
        hooksOf("PostToolUse").filter({ hasText: "${CLAUDE_PLUGIN_ROOT}/fmt" }),
      ).toContainText("Plugin formatter", { timeout: 30_000 });
      // The local file does not parse: it is listed as broken, with Open file.
      const broken = page.getByRole("list", { name: "Broken settings files" });
      await expect(broken).toContainText(local);
      await expect(broken).toContainText("This settings file isn't valid JSON.");
      await expect(broken.getByRole("button", { name: `Open file ${local}` })).toBeVisible();
      // Nothing was sent to Claude Code, which heard the message before it.
      expect(messagesSent(log)).toEqual(["Hello in the project"]);
    } finally {
      app.kill();
      claude.remove();
      for (const folder of [project, configuration, plugin]) {
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      rmSync(log, { force: true });
    }
  });

  test("/permissions opens Permissions with the rules of every settings file, and Add rule and Remove change only their list", async () => {
    const project = folderFor("project");
    const configuration = folderFor("claude-config");
    const user = path.join(configuration, "settings.json");
    write(user, JSON.stringify({ model: "opus", permissions: { deny: ["Read(./.env)"] } }));
    write(
      path.join(project, ".claude", "settings.json"),
      JSON.stringify({ permissions: { allow: ["Bash(npm test)"] } }),
    );
    const local = path.join(project, ".claude", "settings.local.json");
    const log = path.join(project, "..", `${path.basename(project)}-claude.log`);
    const claude = claudeOnPath({ log });
    const app = await launchApp({
      env: {
        ...claude.env,
        ARDEN_CODE_FOLDER_DIALOG_ANSWER: project,
        CLAUDE_CONFIG_DIR: configuration,
      },
    });
    try {
      const { page } = app;
      await openFolder(page, project);
      const box = page.getByRole("textbox", { name: "Message" });

      await box.fill("/permissions");
      await box.press("Enter");

      await expect(page.getByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
      const name = path.basename(project);
      await expect(page.getByRole("button", { name: `Project: ${name}` })).toBeVisible();
      const rulesOf = (list: string) =>
        page.getByRole("list", { name: `${list} rules` }).getByRole("listitem");
      const shared = rulesOf("Allow").filter({ hasText: "Bash(npm test)" });
      await expect(shared).toContainText("Project");
      await expect(shared).toContainText(
        "Applies once you trust the folder in claude in a terminal.",
      );
      await expect(rulesOf("Deny").filter({ hasText: "Read(./.env)" })).toContainText("User");

      // A rule for this project only goes in the local file, once the folder is trusted.
      const form = page.getByRole("form", { name: "Add rule" });
      await form.getByRole("textbox", { name: "Rule" }).fill("WebFetch(domain:example.com)");
      await form.getByRole("radio", { name: "Ask" }).click();
      await form.getByRole("button", { name: "Add rule" }).click();
      const question = page.getByRole("alertdialog", { name: `Trust “${name}”?` });
      await question.getByRole("button", { name: "Trust folder" }).click();

      await expect(form.getByRole("status")).toHaveText("Added WebFetch(domain:example.com).");
      await expect(
        rulesOf("Ask").filter({ hasText: "WebFetch(domain:example.com)" }),
      ).toContainText("Local");
      expect(readFileSync(local, "utf8")).toBe(
        '{\n  "permissions": {\n    "ask": [\n      "WebFetch(domain:example.com)"\n    ]\n  }\n}\n',
      );

      // Remove takes the rule out of its list, and keeps the file's other keys in their order.
      await page.getByRole("button", { name: "Remove Read(./.env) from User" }).click();
      await expect(page.getByText("No deny rules.")).toBeVisible();
      expect(readFileSync(user, "utf8")).toBe(
        '{\n  "model": "opus",\n  "permissions": {\n    "deny": []\n  }\n}\n',
      );
      // Nothing was sent to Claude Code.
      expect(messagesSent(log)).toEqual([]);
    } finally {
      app.kill();
      claude.remove();
      for (const folder of [project, configuration]) {
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      rmSync(log, { force: true });
    }
  });

  test("/skills opens Skills with each skill's source and tokens, and Off writes the local file and reloads the project's Claude Code", async () => {
    const project = folderFor("project");
    const configuration = folderFor("claude-config");
    const log = path.join(project, "..", `${path.basename(project)}-claude.log`);
    const local = path.join(project, ".claude", "settings.local.json");
    const claude = claudeOnPath({
      log,
      skills: {
        totalSkills: 4,
        includedSkills: 3,
        tokens: 64,
        skillFrontmatter: [
          { name: "tidy-notes", source: "userSettings", tokens: 19 },
          { name: "release-check", source: "projectSettings", tokens: 12 },
          { name: "greet:hello", source: "plugin", pluginName: "greet", tokens: 16 },
          { name: "dataviz", source: "built-in", tokens: 17 },
        ],
      },
    });
    const app = await launchApp({
      env: {
        ...claude.env,
        ARDEN_CODE_FOLDER_DIALOG_ANSWER: project,
        CLAUDE_CONFIG_DIR: configuration,
      },
    });
    try {
      const { page } = app;
      await openFolder(page, project);
      const session = page.getByRole("main", { name: "Session" });
      const box = page.getByRole("textbox", { name: "Message" });
      await box.fill("Hello in the project");
      await box.press("Enter");
      const name = path.basename(project);
      const question = page.getByRole("alertdialog", { name: `Trust “${name}”?` });
      await question.getByRole("button", { name: "Trust folder" }).click();
      await expect(session.getByText("You said: Hello in the project")).toBeVisible({
        timeout: 30_000,
      });

      await box.fill("/skills");
      await box.press("Enter");

      await expect(page.getByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
      await expect(page.getByRole("button", { name: `Project: ${name}` })).toBeVisible();
      const skillRow = (skill: string) =>
        page.getByRole("list", { name: "Skills" }).getByRole("listitem").filter({ hasText: skill });
      // The session's own Claude Code says what it lists, and what each skill costs.
      await expect(skillRow("tidy-notes")).toContainText("Personal · 19 tokens", {
        timeout: 30_000,
      });
      await expect(skillRow("release-check")).toContainText("Project · 12 tokens");
      await expect(skillRow("dataviz")).toContainText("Built-in · 17 tokens");
      const plugin = skillRow("greet:hello");
      await expect(plugin).toContainText("Plugin greet · 16 tokens");
      await expect(plugin.getByRole("radiogroup")).toHaveCount(0);
      await expect(plugin.getByRole("link", { name: "Open Plugins for greet" })).toBeVisible();
      await expect(
        page.getByText("The skill listing costs 64 tokens on every turn."),
      ).toBeVisible();
      await expect(
        page.getByText("1 of 4 skills is listed without its description."),
      ).toBeVisible();

      // Off goes in the local file, and the project's running Claude Code reloads its skills.
      await skillRow("tidy-notes").getByRole("radio", { name: "Off" }).click();

      await expect(skillRow("tidy-notes").getByRole("radio", { name: "Off" })).toBeChecked();
      await expect
        .poll(() => (existsSync(local) ? readFileSync(local, "utf8") : ""))
        .toBe('{\n  "skillOverrides": {\n    "tidy-notes": "off"\n  }\n}\n');
      await expect.poll(() => skillReloads(log)).toBe(1);
      // Nothing was sent to Claude Code, which heard the message before it.
      expect(messagesSent(log)).toEqual(["Hello in the project"]);
    } finally {
      app.kill();
      claude.remove();
      for (const folder of [project, configuration]) {
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      rmSync(log, { force: true });
    }
  });

  test("a project not trusted starts no Claude Code, and shows only the person's own files", async () => {
    const project = folderFor("untrusted");
    const configuration = folderFor("claude-config");
    const log = path.join(project, "..", `${path.basename(project)}-claude.log`);
    writeFileSync(path.join(project, "CLAUDE.md"), "Never read before trust.\n");
    writeFileSync(path.join(configuration, "CLAUDE.md"), "Answer in British English.\n");
    const claude = claudeOnPath({ log });
    const app = await launchApp({
      env: {
        ...claude.env,
        ARDEN_CODE_FOLDER_DIALOG_ANSWER: project,
        CLAUDE_CONFIG_DIR: configuration,
      },
    });
    try {
      const { page } = app;
      await openFolder(page, project);

      await page
        .getByRole("complementary", { name: "Sidebar" })
        .getByRole("link", { name: "Claude Code" })
        .click();

      await expect(
        page.getByRole("button", { name: `Project: ${path.basename(project)}` }),
      ).toBeVisible();
      await expect(
        page.getByText("Claude Code reads this project's own memory files once you trust the"),
      ).toBeVisible();
      const rows = page.getByRole("list", { name: "Memory files" }).getByRole("listitem");
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText(path.join(path.basename(configuration), "CLAUDE.md"));
      expect(startedIn(log)).not.toContain(project.toLowerCase());
    } finally {
      app.kill();
      claude.remove();
      for (const folder of [project, configuration]) {
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      rmSync(log, { force: true });
    }
  });
});
