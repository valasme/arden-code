# Claude Code's configuration dialogs (`/memory`, `/permissions`, `/hooks`, `/skills`): research

- Date: 2026-12-05
- Question: what can Arden Code show and change for Claude Code's memory files, permission rules, hooks and skills,
  which Claude Code keeps to its own terminal, without an undocumented control request (ADR 0072)? Where does each
  file live on Windows and Linux, and what does Claude Code report about them? (#221, #260)
- Read at: Claude Code 2.1.334 (winget, Windows 11), started as the driver's listing starts it: `-p --input-format
  stream-json --output-format stream-json --verbose --include-partial-messages --replay-user-messages
  --permission-prompt-tool stdio --permission-mode default --no-session-persistence`, no model flag, and no message
  except where said. Every `CLAUDE*`, `ANTHROPIC*`, `DISABLE_*` and `MCP_*` variable was removed, a stricter cut than
  `HOST_VARIABLES`, except the three `DISABLE_*` ones this machine sets for every program. Then
  `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1` was set, as the driver sets it, and `CLAUDE_CONFIG_DIR` pointed at a
  scratch configuration folder, so the maintainer's own files were not read and the run was signed out. Also read:
  Claude Code's settings, managed settings, memory, permissions and skills pages, and the Agent SDK's TypeScript
  reference, on that day. Linux was not probed: there is no Linux machine here.
- Marks: [PROBE] seen in a run; [DOCS] read in Claude Code's documentation; [BIN] read in the program's strings.
- How the runs were made: [How to probe Claude Code](how-to-probe-claude-code.md).
- The scratch setup: a configuration folder with a user `CLAUDE.md`, a personal skill, a user `settings.json` (an
  allow and a deny rule, a `Stop` hook) and a plugin installed from a local marketplace; a project, a git repository,
  with `CLAUDE.md`, `CLAUDE.local.md`, a rule in `.claude/rules/`, a project skill, `.claude/settings.json` (an allow
  and an ask rule, a `PreToolUse` hook) and `.claude/settings.local.json` (an allow rule, `skillOverrides`); and an
  auto memory `MEMORY.md`. All under `C:\Users\Public\arden-probe`, deleted afterward.

## The answer in short

- **The four dialogs answer "isn't available in this environment"** with no turn. `/skill-doctor` is not a command
  here: it is sent to the model as a message, and costs a turn. [PROBE]
- **`get_context_usage` names every memory file and skill Claude Code loaded,** with its kind or source and tokens,
  in a running Claude Code with no message sent. The answer is saved as
  [`get-context-usage-2.1.334.json`](../../crates/arden-agents/src/claude/fixtures/get-context-usage-2.1.334.json).
  [PROBE] [DOCS]
- **Every file is a documented place,** the same on Windows and Linux but for the managed folder and where the local
  settings file sits. [DOCS] [BIN] [PROBE]
- **Claude Code watches its settings files.** Writing `skillOverrides` changed a running Claude Code's skills within
  3 seconds, with a `commands_changed`, before any `reload_skills`. [PROBE] [DOCS]
- **`reload_skills` is documented** and answers with the skills after the reload. [DOCS] [PROBE]
- **A project's allow rules wait for Claude Code's own trust.** Under `-p`, `permissions.allow` in
  `.claude/settings.json` is skipped until `~/.claude.json` records the folder as trusted, which Arden Code never
  writes. The project's hooks, memory files and skills load regardless. [PROBE] [DOCS]

## What the commands say [PROBE]

Sent as the driver sends a message, signed out:

| Typed | What comes back |
|---|---|
| `/memory`, `/permissions`, `/hooks`, `/skills` | "/{command} isn't available in this environment.", from model `<synthetic>`, `num_turns` 0, cost 0 |
| `/skill-doctor` | The message is replayed, `status: requesting`, and the model is asked: here "Not logged in · Please run /login", `num_turns` 1. Signed in, it is an ordinary turn |

None of the five is in the answer to `initialize`, whose 50 commands include the probe's own skills.

## What `get_context_usage` reports

Asked with `{"subtype":"get_context_usage","detail":"summary"}`, as the driver asks, before any message.

### `memoryFiles` [PROBE] [DOCS] [BIN]

Each entry is `{ path, type, tokens }`. The project's own files load whether or not the folder is trusted.

| `type` | Seen at | Notes |
|---|---|---|
| `User` | `<config>\CLAUDE.md` | `<config>` is `CLAUDE_CONFIG_DIR`, else `~/.claude` |
| `Project` | `<project>\CLAUDE.md` and `<project>\.claude\rules\testing.md` | A rule file is a `Project` memory file. `./.claude/CLAUDE.md` is the other place for the project file. A `CLAUDE.md` in a folder above the project loads as `Project` too |
| `Local` | `<project>\CLAUDE.local.md` | |
| `AutoMem` | `<config>\projects\<project path>\memory\MEMORY.md` | `<project path>` is the git repository root's path with every character but letters and digits made `-`, such as `C--Users-Public-arden-probe-project`. Listed only when `MEMORY.md` exists |
| `Managed` | none here | `C:\Program Files\ClaudeCode\CLAUDE.md`, `/etc/claude-code/CLAUDE.md` [DOCS] [BIN] |

- **No file is listed twice.** With the configuration folder at `<home>\.claude` and the project below `<home>`, the
  user `CLAUDE.md` is listed once, as `User`, though the walk up from the project also reaches it. [PROBE]
- **A file that does not exist is not listed.** [PROBE]
- **Files under Claude Code's own temporary folder are skipped.** Run from `%TEMP%\claude\…`, only the auto memory
  and a `CLAUDE.md` above the temporary folder were listed. [PROBE]
- The `memory_files` row of `categories` is the sum of the entries' tokens. [PROBE]

### `skills` [PROBE] [DOCS] [BIN]

`{ totalSkills, includedSkills, tokens, skillFrontmatter: [{ name, source, pluginName?, pluginId?, path?, tokens }] }`.

| `source` | Seen for | `path` |
|---|---|---|
| `userSettings` | `<config>\skills\tidy-notes\SKILL.md` | yes |
| `projectSettings` | `<project>\.claude\skills\release-check\SKILL.md`, also when started in a subfolder | yes |
| `plugin` | `greet:hello`, with `pluginName: "greet"`, `pluginId: "greet@probe-market"` | yes, the marketplace's copy |
| `built-in` | Claude Code's own skills, such as `dataviz` and `code-review` | no |

- **`pluginId` and `path` come only on Claude Code's own stdio,** which is how the driver talks to it. A server that
  forwards the answer strips them. [BIN]
- **Name only costs the name.** `simplify` at `name-only` took 3 tokens, 63 when on. [PROBE]
- **The listing has a budget,** `skillListingBudgetFraction`, by default 1% of the context window in characters.
  Past it, descriptions are shortened, and `includedSkills` falls below `totalSkills`. [DOCS] [BIN]

## Where each file lives

| File | Windows | Linux | #260 writes it |
|---|---|---|---|
| User settings | `%USERPROFILE%\.claude\settings.json`, or `%CLAUDE_CONFIG_DIR%\settings.json` | `~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json` | yes |
| Project settings | `<project>\.claude\settings.json` | `<project>/.claude/settings.json` | yes, a shared file |
| Local settings | `<project>\.claude\settings.local.json`, beside the project file, always | the git repository root's `.claude/settings.local.json`; beside the project file outside git, when the root is the home folder, or when the root or its `.git` or `.claude` is not the person's | yes |
| Managed settings | `C:\Program Files\ClaudeCode\managed-settings.json`, and `managed-settings.d\*.json` | `/etc/claude-code/managed-settings.json`, and `managed-settings.d/*.json` | no |
| User `CLAUDE.md` | `<config>\CLAUDE.md` | `<config>/CLAUDE.md` | creates it |
| Project `CLAUDE.md` | `<project>\CLAUDE.md` or `<project>\.claude\CLAUDE.md` | the same | creates it |
| `CLAUDE.local.md` | `<project>\CLAUDE.local.md` | the same | creates it |
| Auto memory | `<config>\projects\<project path>\memory\`, unless `autoMemoryDirectory` says another | the same | opens the folder |
| Trust | `projects["<repository root>"].hasTrustDialogAccepted` in `~/.claude.json` | the same | no |

- **Sources:** the settings and managed settings pages [DOCS]; the managed folder by platform, and the configuration
  folder as `CLAUDE_CONFIG_DIR` or `~/.claude` [BIN]; the Windows column of the local file [PROBE]: started in
  `project\sub` of a git repository, Claude Code applied `sub\.claude\settings.local.json` and ignored the root's.
- **The local file moved in 2.1.211.** Before it, Claude Code kept it in the starting folder; it still reads one left
  there. [DOCS]
- **Managed settings also come from MDM, the registry and claude.ai.** Only the files can be read here. [DOCS]
- **Settings files are strict JSON.** A broken user, project or local file is skipped under `-p`, with a line on
  stderr. A managed file that does not parse is an error of its own. [DOCS]
- **`AGENTS.md`.** Claude Code reads a project's `AGENTS.md` only while no `CLAUDE.md`, `.claude/CLAUDE.md` or
  `CLAUDE.local.md` is in the project folder or above it. Creating an empty one stops it reading `AGENTS.md`, unless
  the person chose `claude-md-and-agents-md`. [DOCS]

## Trust [PROBE] [DOCS]

- **Under `-p` the trust dialog never shows.** Hooks in settings files, the `env` block and a project skill's hooks
  run in a folder never trusted. Allow rules and `additionalDirectories` in `.claude/settings.json` do not: Claude
  Code prints "Ignoring 1 permissions.allow entry from .claude/settings.json: this workspace has not been trusted" on
  stderr and goes on. `ask` and `deny` rules apply.
- **The local file's allow rules apply untrusted,** unless the file is tracked in git or `.claude` is a link.
- **Claude Code's trust is its own.** It is kept in `~/.claude.json`, keyed on the repository root, and set by
  accepting the dialog in a terminal. Arden Code's trusted project does not set it.
- With the probe's project marked trusted, the same run gave the same memory files and skills, and no warning.

## Skill overrides and `reload_skills`

- **`skillOverrides`** in a settings file maps a skill's name to `"on"`, `"name-only"`, `"user-invocable-only"`
  (Claude Code's `/skills` calls it "user-only") or `"off"`. Absent means on. `/skills` saves it in the local file.
  Plugin skills ignore it; they go with their plugin. [DOCS]
- **Claude Code applied a change by itself.** With `"release-check": "off"` written to the local file, a
  `commands_changed` without `release-check` came within 3 seconds, and `get_context_usage` dropped it (15 skills to
  14). [PROBE]
- **`reload_skills`,** `{"subtype":"reload_skills"}`, is the Agent SDK's documented `reloadSkills()`: it reloads skills
  from disk and answers `{ skills: SlashCommand[] }`. After the change above it answered the same 14. Whether it
  rereads `skillOverrides` itself could not be seen, since the watcher had already applied it. [DOCS] [PROBE]
- **Claude Code reloads settings files when they change,** permission rules and hooks included, and picks up a file
  created in a folder that existed when it started, or in the project's `.claude` folder. [DOCS]

## Permission rules and hooks [DOCS] [BIN]

- **A rule is `Tool` or `Tool(content)`,** ending at the last `)`; brackets inside the content are literal. A
  malformed rule is skipped with a stderr line. Rules merge across files, and a `deny` anywhere wins.
- **Hooks come from** user, project and local settings, managed settings, plugins (`hooks/hooks.json`), `--settings`,
  the session itself and Claude Code's built-in ones, as Claude Code's own list of sources names them. A skill's or a
  subagent's frontmatter can hold hooks too. Arden Code's own hook for side questions is a session hook, passed in
  `initialize`, and is in no file.

## Settings that stop hooks [DOCS]

Read on 2026-12-06 in the settings reference (`disableAllHooks`, `allowManagedHooksOnly`, `enabledPlugins`), the hooks
reference ("Disable or remove hooks"), the settings page ("Settings precedence") and the managed settings page. Not
probed.

- **`disableAllHooks: true` stops hooks, and how far depends on the file whose value applies.** Claude Code takes
  the value left after settings precedence: managed, then `--settings`, then local, project and user. A `false` in a
  project file overrides a user `true`, and a managed `false` overrides any other file's `true`: the key is not one of
  the security keys whose strict value is honored from any scope.
  - **From managed settings,** every hook of a settings file or a plugin stops, the managed ones and those of plugins
    managed settings turn on included. Hooks the Agent SDK registers keep running.
  - **From any other file,** user, project, local and plugin hooks stop. Managed hooks, the Agent SDK's, and those of
    plugins managed settings turn on keep running. A user `disableAllHooks` does not stop managed hooks: only a
    managed one can.
- **`allowManagedHooksOnly: true`** counts only in managed settings; in another file it does nothing. User, project
  and local hooks stop, and so do plugin hooks: they count with the person's own, unless managed settings turn the
  plugin on. Managed hooks and the Agent SDK's keep running. Its reach is the same as a non-managed `disableAllHooks`.
- **Managed settings turn a plugin on** by setting its full `plugin@marketplace` id to `true` in `enabledPlugins`. A
  plugin of the same name from another marketplace stays stopped.
- **Among managed files,** `managed-settings.json` merges first, then each drop-in by name. For a single value, such
  as these two keys, the later file's replaces the earlier's; a block such as `enabledPlugins` merges key by key.
- **A value that is not a boolean** fails Claude Code's schema check and is dropped, so it counts as not set.
- Arden Code passes no `--settings`. Its own hook for side questions is passed in `initialize`, as the Agent SDK passes
  its hooks, so neither key should stop it; not probed.
- Both keys also narrow a custom status line and file suggestion command, and stop `/goal`. Claude Code's own
  `/hooks` shows a notice instead of the hooks while they are off.
- Under `allowManagedHooksOnly`, plugins with a `command` source are not loaded at all, unless
  `disableCommandPluginSources` is `false`.
- Managed settings from claude.ai, MDM or the registry rank above the files and by default replace them, so either
  key can come from a place Arden Code cannot read.

## What this changes for #260

- **Rules added "For everyone in this project" to the allow list do not apply** in Arden Code's sessions until the
  person trusts the folder in a `claude` terminal. Ask and deny rules do. The Permissions tab should say so.
- **Creating `CLAUDE.md` or `CLAUDE.local.md` can switch off `AGENTS.md`.** The Memory tab's Not created rows should
  not create one silently in a project that has an `AGENTS.md`.
- **The project `CLAUDE.md` has two places.** A project with `.claude/CLAUDE.md` should not be offered a Not created
  `CLAUDE.md`.
- **A rule file is a `Project` memory file,** listed by its own path.
- **Managed settings have drop-ins** in `managed-settings.d`, besides `managed-settings.json`.
- **A fourth skill state,** `user-invocable-only`, can be set from a terminal, and the page has to show it.
- **`reload_skills` after an override is a safety net,** not what applies it.
- **The Hooks tab should say which hooks `disableAllHooks` or `allowManagedHooksOnly` stops,** and in which file,
  since a hook it lists may not run. Managed hooks, and those of plugins managed settings turn on, may still run.
