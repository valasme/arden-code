# 0079. Claude Code's configuration on a page of its own

- Status: Accepted
- Date: 2026-12-05
- Changes the line on Claude Code's files in plan section 13 and in [0053](0053-plugins-through-the-agent-cli.md)
  ("Arden Code writes none of them"). Adds plan section 6.14; plan section 6.12's list of the commands Arden Code runs
  grows by five as each lands. Spec: #260, for #221.

## Context

In a Claude session, `/memory`, `/permissions`, `/hooks` and `/skills` answer "isn't available in this environment":
Claude Code keeps these dialogs to its own terminal. `/skill-doctor` is not a command there at all, so it reaches the
model and costs a turn ([the research](../research/configuration-dialogs.md)). [0072](0072-the-rest-of-claude-codes-terminal-only-commands.md)
left them to #221. To see or change a memory file, a permission rule, a hook or a skill, the person leaves Arden Code.

Until now Arden Code never read or changed Claude Code's files (plan section 13). Plugins could keep that rule because
Claude Code has `claude plugin` commands ([0053](0053-plugins-through-the-agent-cli.md)). For these four there is no
command, and the control requests that would change settings (`update_settings`, `apply_flag_settings`) are
undocumented, which 0072 rules out.

Probed on Claude Code 2.1.334:

- Every file is at a documented place, on Windows and Linux alike, but for the managed folder and where the local
  settings file sits.
- Claude Code watches its settings files and applies a change to a running session by itself, a skill override
  within 3 seconds.
- The documented `get_context_usage` names each memory file and skill Claude Code loaded, with its kind or source and
  its tokens, with no message sent. The documented `reload_skills` reloads skills from disk.

## Decision

- **Arden Code reads and writes Claude Code's own files for these four,** at the person's action on the page: the
  memory files and the settings files' `permissions.allow`, `permissions.ask`, `permissions.deny` and
  `skillOverrides`. It reads `hooks` and never writes it. Claude Code's credentials, `~/.claude.json`, transcripts and
  every other key stay as they are. No undocumented control request is used.
- **The Claude Code page,** shaped like the Plugins page: Back, a search and the tabs Memory, Permissions, Hooks and
  Skills in the sidebar, and a project menu at the top, the message box's, with the Playground. It opens from a
  sidebar row under Plugins, from the palette's **Open Claude Code page**, and from `/memory`, `/permissions`,
  `/hooks`, `/skills` and `/skill-doctor`, which open their tab on the session's project (`/skill-doctor` sorted by
  tokens), are listed with Arden Code's own commands, and are never sent to Claude Code. With no session open, the
  menu starts at the latest session's project. In the app it is a `/claude` route laid out like `/plugins`, with a
  child route per tab and one component per tab.
- **A scope is a file:**
  - User: `~/.claude/settings.json`, or under `CLAUDE_CONFIG_DIR`.
  - Project: `.claude/settings.json` in the project folder. A shared file.
  - Local: `.claude/settings.local.json` at the git repository root; beside the project file on Windows, outside git,
    and in the other documented cases.
  - Managed: `managed-settings.json` in `C:\Program Files\ClaudeCode\` or `/etc/claude-code/`. Read only.
- **A new module in `arden-agents`,** behind IPC commands, deep and small: read a project's memory files, the
  reported ones merged with the user `CLAUDE.md`, the project `CLAUDE.md` and `CLAUDE.local.md`; create a memory file
  and open it; open the auto memory folder; read a project's permission rules by behavior and scope; add and remove a
  rule; read its hooks with their event, matcher, type, command or address, and scope or plugin; set a skill's
  override.
- **Writing a settings file** changes only the one array or key, keeps every other key and its order, writes
  two-space JSON through a temporary file renamed over the real one, and creates the file and its folder when
  missing. A file that does not parse is shown as broken, with Open file, and never written. A managed file is never
  written.
- **Adding a rule** checks it is `Tool` or `Tool(content)`, the content closed by the last `)`, the tool's name of
  letters, digits, `_`, `:` and `*`. It does not check that the tool exists. A rule already in that list and file is
  not added twice. **For you, in this project** (Local) is the default, as Always allow; **For you, in every project**
  is User; **For everyone in this project** is Project, and says it changes a shared file.
- **Trust first.** Writing the project or local file needs a trusted project, and the page asks for trust first, as
  Plugins' install does. The Playground offers only the user scope.
- **Skill overrides:** On, Name only or Off, in the local file, for any skill but a plugin's, which goes with its
  plugin and links to Plugins.
- **Figures from Claude Code.** The driver's parse of `get_context_usage` keeps `memoryFiles` (path, type, tokens) and
  `skills` (total, included, tokens, and each skill's name, source, plugin, path and tokens). The page asks a running
  Claude Code of the project; with none, it starts one in the project with no message (`initialize`, then
  `get_context_usage`) and ends it, as the Playground listing does. In an untrusted project none is started. Without
  Claude Code, Memory, Permissions and Hooks still work, and Skills and tokens say how to install it.
- **After a skill override,** each running Claude Code of the project gets `reload_skills`, and its
  `commands_changed` updates the slash menu as today. Claude Code applies the override by itself; the request makes
  sure.
- **Refresh:** each tab reads again when it opens, on a project change, on window focus and after Arden Code's own
  writes. No file watcher.
- **Errors:** new `ARD-AGT` codes for a broken settings file, a settings file that cannot be written, and a memory
  file that cannot be created or opened, in `docs/error-codes.md`.
- **Not here:** an editor for memory files; the auto memory switch (`autoMemoryEnabled`); adding, editing or removing
  hooks; use counts for skills; managed settings from the registry, MDM or claude.ai; `defaultMode`,
  `additionalDirectories` and the other keys of `permissions`; `claudeMdExcludes`, `@path` imports and approving
  external imports; Codex's own files, which come with its driver.

## Consequences

- Every command Claude Code keeps to its terminal now has an answer here.
- A change on the page also reaches `claude` run in a terminal, and a change made there shows on the next refresh.
- Opening the page on a project with no running session starts a Claude Code there, which runs the project's
  `SessionStart` hooks: that is why it waits for trust.
- The page shows the names of memory files and skills as Claude Code reports them. They are read when the page asks
  and kept nowhere; a session keeps only its token counts, as before.
- The page is called Claude Code because it configures that program, named in plain text, with no logo
  ([docs/vendors.md](../vendors.md)). The agent is still Claude.
- [The research](../research/configuration-dialogs.md) found what each tab's issue must handle:
  - a project file's allow rules apply in Arden Code's sessions only once the person has trusted the folder in a
    `claude` terminal, which Arden Code does not do for them; ask and deny rules apply at once;
  - creating `CLAUDE.md` or `CLAUDE.local.md` stops Claude Code reading the project's `AGENTS.md`;
  - the project `CLAUDE.md` can also be `.claude/CLAUDE.md`, and a `.claude/rules/` file is a project memory file;
  - managed settings also come from `managed-settings.d/` beside the managed file;
  - a skill can be `user-invocable-only`, set from a terminal.
- If Claude Code documents a way to change these settings over its protocol, the page can move to it.
