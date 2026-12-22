# Arden Code

A desktop cockpit where a developer runs and supervises coding agents on their projects.

## Language

### Work

**Project**:
A folder on the user's disk that agents work in.
_Avoid_: workspace, repo, directory

**Playground**:
The built-in project, a folder Arden Code creates for itself, for sessions that need no folder of the user's, such as Demo agent sessions.
_Avoid_: sandbox, demo project

**Trusted project**:
A project the user has agreed to let agents work in together with the setup the project brings along, such as its own hooks and servers.
_Avoid_: safe project, approved folder

**Session**:
An ongoing exchange of turns between the user and one agent, inside one project at a time. Moving it to another project keeps its turns.
_Avoid_: chat, conversation, thread

**Added folder**:
A folder outside the session's project that the agent may also read and edit, for that session only.
_Avoid_: additional directory, extra folder, working directory

**Pinned session**:
A session kept at the top of the sidebar, above the projects, until it is unpinned.
_Avoid_: favorite, starred

**Archived session**:
A session put away: off the sidebar's lists and read-only until it is unarchived.
_Avoid_: hidden, closed

**Linked session**:
A session started from another one, which it keeps a link back to. It starts empty, or with a copy of the other's turns so far.
_Avoid_: fork, branch, child session, follow-up

**Turn**:
One message from the user together with the agent's reply to it, whether the reply finished, was stopped or failed. A turn the agent starts by itself, when background work finishes, has no message: it starts with what finished.
_Avoid_: exchange, round

**Background work**:
What an agent keeps running in a session while its replies move on, such as a command, a subagent or a workflow, until it finishes or is stopped.
_Avoid_: task (Claude Code's word for one piece of it), job, bashes, background session (Claude Code's detached sessions, which Arden Code does not have)

**Working**:
What an agent does while its reply runs without waiting for the user's answer, or while a subagent, a workflow or an MCP call of its background work runs. A command in the background does not count.
_Avoid_: busy, active, running (which a reply that waits for an answer still is)

**Item**:
One piece of an agent's reply within a turn: text, thinking, a tool call, a file change, an approval request, a question, an error or a status marker.
_Avoid_: event, chunk, block

**Tool call**:
An item recording an action the agent takes, such as running a command or reading a file.

**File change**:
An item recording an edit the agent made, or proposes to make, to a file in the project.
_Avoid_: diff, patch

**Approval request**:
A point where an agent pauses and asks the user to allow or deny an action.
_Avoid_: permission prompt, confirmation

**Question**:
A point where an agent pauses and asks the user to choose among answers it offers.
_Avoid_: prompt, clarification, elicitation

**Side question**:
A question the user asks the agent about a session, answered from what the session already holds, which stays out of its turns. Not a question, which the agent asks the user.
_Avoid_: btw, aside, quick question

### Agents

**Agent**:
A coding assistant that works in a session: Claude, or the built-in Demo agent. Codex is planned: Arden Code finds its agent CLI, but it cannot work in a session yet.
_Avoid_: model, bot, AI, assistant

**Demo agent**:
The built-in agent that produces realistic but fake replies: a local preview beside Claude of what a reply can hold, which runs no program and changes no file.
_Avoid_: mock agent, fake agent

**Model**:
The version of an agent's underlying AI that a session works with, such as Opus or Sonnet for Claude, or Default to leave it to the agent CLI's own setting.
_Avoid_: engine, LLM

**Effort**:
How much an agent thinks before it answers in a session, from Low to Max, or Default to leave it to the agent CLI's own setting.
_Avoid_: thinking budget, reasoning level

**Slash command**:
An action of an agent CLI, run by starting a message with a slash and its name, such as /compact. It is built into the agent CLI, or comes from the person's skills, plugins or MCP servers.
_Avoid_: command (that is Arden Code's own action), skill

**Skill**:
Instructions an agent takes up when they are relevant, or when the person runs them as a slash command. It comes in a plugin or stands on its own.
_Avoid_: prompt, recipe

**Plugin**:
A package from a marketplace that adds skills and other abilities, such as subagents, hooks and MCP servers, to an agent.
_Avoid_: extension, add-on

**Marketplace**:
A catalog of plugins that an agent installs from, such as Anthropic's official one for Claude.
_Avoid_: store, registry

**Vendor**:
The company behind an agent: Anthropic for Claude, OpenAI for Codex.
_Avoid_: provider

**Usage limit**:
How much of an agent the person's plan allows within a window of time, such as the 5-hour limit or the weekly limit, as the agent CLI reports it.
_Avoid_: quota, rate limit, usage (alone)

**Permission mode**:
How freely an agent may act in a session before it asks the person: Manual, Accept edits, Plan, Auto or Bypass permissions.
_Avoid_: approval mode, autonomy level, mode (alone)

**Permission rule**:
A standing answer to an agent's approval requests for one tool, or one use of it: allow, ask or deny. The agent CLI keeps it in a settings file of one scope; Always allow saves one.
_Avoid_: permission (alone), allowlist entry, approval rule

**Context window**:
How much of a session's conversation the agent can take in at once, and how full it is, as the agent CLI reports it.
_Avoid_: context (alone), memory, token budget

**Memory file**:
A file of instructions the agent CLI puts in every session's context window, such as `CLAUDE.md`. Its kind says whose it is: User, Project, Local, Managed, or Auto memory, the notes the agent keeps itself.
_Avoid_: memory (alone), instructions file, rules file

**Settings file**:
A JSON file of the agent CLI's own configuration for one scope, such as Claude Code's `.claude/settings.json`: its permission rules, hooks and other settings. Not Settings, which are Arden Code's own.
_Avoid_: config file, settings (alone), preferences

**Hook**:
A command, address, MCP tool, prompt or agent the agent CLI runs by itself at a point of a session, its event, such as before a tool runs. It comes from a settings file or a plugin.
_Avoid_: trigger, callback, script

**Scope**:
Who a piece of the agent CLI's own configuration reaches, by the file that holds it: User (the person, in every project), Project (everyone in the project, a shared file), Local (the person, in this project only) or Managed (set by the person's organization).
_Avoid_: level, layer, source

**Agent CLI**:
A vendor's own command-line program through which Arden Code runs an agent: Claude Code (`claude`) for Claude, Codex (`codex`) for Codex. It owns the user's sign-in.
_Avoid_: SDK, backend

**Agent conversation**:
The agent CLI's own record of a session, kept in its own folder under an id Arden Code makes. It lets a session carry on where it left off after a restart. It belongs to the agent CLI, not to the session: deleting the session leaves it.
_Avoid_: using "conversation" alone for a session

**Raw mode**:
Running an agent's own terminal interface inside Arden Code, instead of the session view.
_Avoid_: terminal mode, console mode

### Code hosts

**Code host**:
A service that keeps Git repositories online, such as GitHub or GitLab.
_Avoid_: forge, provider, remote

**Host CLI**:
A code host's own command-line program: `gh` for GitHub, `glab` for GitLab. It owns the user's sign-in there.
_Avoid_: SDK, client

### The window

**Session view**:
The main area of the window, showing the open session's turns and the message box.
_Avoid_: chat area, chat view

**Narrow session view**:
The session view when it is under 12rem wide, as in the smallest window at a zoom over about 170%. Its lines wrap rather than run off a side.
_Avoid_: mobile layout, compact mode

**Message box**:
Where the user writes the next message of a session.
_Avoid_: composer, input, prompt box

**Draft**:
What is written in a message box and not sent yet, kept while the user is away from it. The welcome state's draft also holds what its menus were set to.
_Avoid_: unsent message, pending input

**File mention**:
A file or folder of the session's project, named in a message with `@` and its path, which the agent reads with the message.
_Avoid_: attachment (a file sent with the message itself), tag, reference

**Transcript view**:
How much of a session's replies the session view shows: Normal, Thinking or Verbose. A setting gives the default, and a session can have its own.
_Avoid_: display mode, detail level

**Row detail**:
How much a session's row in the sidebar shows: Title only, Status (its agent too) or Details (its model, when it was last used and its number of turns too). A setting.
_Avoid_: density, compact mode, sidebar mode, view

**Inspector**:
The right-hand pane showing details of the open session. Hidden by default.
_Avoid_: right panel, details pane

**Changes**:
The uncommitted changes in the open session's project folder, as Git sees them, shown in the inspector. Not the same as a file change, which is one edit in a reply.
_Avoid_: diff, working tree, source control

**Rewind**:
Taking a session back to just before one of the user's messages: its turns since, with its agent conversation, the files Claude edited since, or both.
_Avoid_: undo, revert, checkpoint, restore. ("File checkpointing" names only Claude Code's own setting, which a rewind of the files needs.)

**Claude Code page**:
The page where the person sees and changes, one project at a time, Claude Code's own configuration: its memory files, permission rules, hooks and skills. Not Settings, which are Arden Code's own.
_Avoid_: settings page, Claude page, configuration dialog

**Welcome state**:
What the session view shows when no session is open.
_Avoid_: splash screen, empty page

**Theme**:
The colors the window is drawn in: Light, Dark or Black. A setting; by default the same as the system, which is Light or Dark.
_Avoid_: color scheme, mode, skin

**Black theme**:
The theme that is Dark on pure black surfaces, for OLED screens, where a black pixel is off. Only ever chosen by the user: following the system never gives it. Not the same as a contrast theme, which is the system's own and replaces any of the three.
_Avoid_: OLED theme, AMOLED, true black, midnight

**Corner radius**:
How round the corners in the window are: None, Small, Default or Large. A setting. What is round by its meaning, such as a switch, a radio button or a status dot, does not follow it.
_Avoid_: roundness, border radius (the CSS name), square mode

**Overlay**:
Something drawn over the window for a short time, which then closes: a dialog, a menu, a popover, a tooltip or a notice. The command palette is one; the sidebar and the inspector are not.
_Avoid_: modal (only some overlays hold the focus), flyout, popup

**Notice**:
A short message in a corner of the window that goes away on its own, sometimes with an action such as Undo.
_Avoid_: toast, snackbar

**Disclosure**:
A part of a page the user opens and closes in place to show more: a thinking item, a tool call, or the open source licenses in About.
_Avoid_: accordion, collapsible, expander

### Platforms

**Platform**:
An operating system Arden Code is supported on: Windows 11 x64 or Linux x64. What a platform does its own way, such as the window's frame, is platform behavior; the rest is the shared product.
_Avoid_: OS, target, environment

### Control

**Command**:
A named action the user can trigger from the command palette, a menu or a shortcut.
_Avoid_: action

**Command palette**:
The searchable list of every command.
_Avoid_: quick open, launcher

**Shortcut**:
A key combination bound to a command. Users can rebind shortcuts.
_Avoid_: hotkey, keybinding

**Setting**:
A user preference that Arden Code stores and applies immediately.
_Avoid_: option, preference, config

**Terminal command**:
The `arden-code` command that opens Arden Code, or a project in it, from a terminal.
_Avoid_: CLI (reserved for agent CLIs)

### Health

**Diagnostics bundle**:
A zip file the user exports for bug reports, containing logs, redacted settings and system information.
_Avoid_: debug dump, diagnostics export

**Error code**:
The short identifier, such as `ARD-SET-002`, shown with an error message and written to the logs.
_Avoid_: error number, error ID

### Brand

**Mark**:
The logo's symbol: the orange grid of rounded cells. On its own, it is the app icon.
_Avoid_: icon, emblem

**Wordmark**:
The words "Arden Code" set in Lora, as part of the logo.
_Avoid_: logotype, text logo

**Lockup**:
A fixed arrangement of the mark and the wordmark, horizontal or stacked.
_Avoid_: logo variant
