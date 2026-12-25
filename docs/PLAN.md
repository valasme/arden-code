# Arden Code: plan

**Status:** accepted · **Date:** 2026-10-03 · **Owner:** [@valasme](https://github.com/valasme)

This is the single source of truth for the app foundation. The reasoning behind each decision lives in
[the decision records](adr/README.md). To change the plan, add or supersede a decision record, then update this file.

## Contents

1. [What we're building](#1-what-were-building)
2. [Identity](#2-identity)
3. [Principles](#3-principles)
4. [Platform and distribution](#4-platform-and-distribution)
5. [Architecture](#5-architecture)
6. [User experience](#6-user-experience)
7. [Visual design](#7-visual-design)
8. [Brand](#8-brand)
9. [Internationalization and input](#9-internationalization-and-input)
10. [Accessibility](#10-accessibility)
11. [Performance targets](#11-performance-targets)
12. [Security](#12-security)
13. [Privacy](#13-privacy)
14. [Diagnostics and error handling](#14-diagnostics-and-error-handling)
15. [Testing and quality gates](#15-testing-and-quality-gates)
16. [Tooling, CI and releases](#16-tooling-ci-and-releases)
17. [Milestones](#17-milestones)
18. [Risks and watch list](#18-risks-and-watch-list)
19. [References](#19-references)

## 1. What we're building

Arden Code is a desktop app for Windows 11 and Linux for running and supervising coding agents, Claude
Code and Codex, from one keyboard-first and private cockpit.

The first build is the **foundation**:
- the window shell and settings
- the keyboard and command system
- diagnostics
- internationalization and updater plumbing
- brand assets
- a placeholder session view driven by a built-in **Demo agent**

All of it is production-grade, so real features plug into it later.

**Out of scope for the foundation:**
- Real agent sessions. Claude followed the foundation as the first real agent (§5.8, §6.12); Codex is still to come.
- Tray icon and background mode.
- App links and Explorer integration.
- Agent-specific colors.
- Languages other than English.
- Telemetry.
- macOS, Windows 10 and ARM64. Linux x64 is the second platform ([ADR 0057](adr/0057-linux-x64-as-a-second-platform.md)).

## 2. Identity

| | |
|---|---|
| Product name | Arden Code |
| Tagline | A desktop cockpit for Claude Code, on Windows and Linux ([ADR 0105](adr/0105-the-tagline-names-what-ships.md)): it names only what ships |
| Repository | [github.com/valasme/arden-code](https://github.com/valasme/arden-code), public |
| App identifier | `io.github.valasme.arden`. **Permanent, never change it:** it keys the data folders, notifications and updates |
| Executable | `arden-code.exe` on Windows, `arden-code` on Linux. The window title and Task Manager show "Arden Code" |
| Terminal command | `arden-code`, a console launcher the installer adds to the user PATH ([ADR 0021](adr/0021-terminal-command.md)) |
| Settings file | `%APPDATA%\io.github.valasme.arden\settings.json` |
| Logs, crash reports, cache | `%LOCALAPPDATA%\io.github.valasme.arden\` |
| Internal names | Rust crates `arden-*`, private JS workspace packages `@arden/*` |
| Version | SemVer from `0.1.0`, kept in one place and bumped by release-please |
| License | MIT, brand assets included. Bundled fonts keep the SIL Open Font License 1.1 |

## 3. Principles

1. **Private by default.** No telemetry. Arden Code's own only automatic network request is the update check to GitHub. The agent programs it runs reach their vendors with their own sign-in, and the automatic ones, the usage limits and the sign-in checks, are named in §13 and in `PRIVACY.md`.
2. **Hands off credentials.** Vendor CLIs handle sign-in. Arden Code never reads, stores or forwards tokens.
3. **Native to its platform.** On Windows 11, Snap Layouts, Windows keyboard conventions, regional formats, contrast themes and text scaling; on Linux, Linux window buttons and the desktop's locale and text size ([ADR 0057](adr/0057-linux-x64-as-a-second-platform.md)).
4. **Keyboard-first and accessible.** WCAG 2.2 AA ([ADR 0067](adr/0067-accessibility-comes-back.md)). Everything works by keyboard. Keyboard focus is visible, never loud.
5. **Calm.** A neutral palette, softly rounded corners, no flashy effects. The brand color appears only in brand moments.
6. **Fail safe.** Broken state falls back to defaults and keeps a backup. Every error has a code that also appears in the logs.
7. **Typed end to end.** Rust types generate the TypeScript contract.
8. **Reproducible.** Pinned toolchains, committed lockfiles, and generated files verified in CI.

## 4. Platform and distribution

- **Platforms** ([ADR 0057](adr/0057-linux-x64-as-a-second-platform.md)):
  - Windows 11 (build 22000 or later), x64. The installer politely refuses Windows 10. We test on 24H2 and 25H2.
  - Linux x64. Checked on Hyprland, GNOME and KDE Plasma on Wayland, and on an X11 session ([linux-desktops.md](linux-desktops.md)). Meant for any current desktop session, Wayland or X11, with no named distribution or desktop: that is the aim, not what has been checked. CI is GitHub's Ubuntu runner, with no desktop. A Wayland smoke test, which records the compositor and WebKitGTK versions, is a check before a release.
- **Runtime:** Tauri 2.12 on WebView2 (evergreen, preinstalled on Windows 11), and on WebKitGTK 4.1 on Linux. Tauri 3 is in alpha; revisit when it's stable.
- **Linux packages** ([ADR 0062](adr/0062-linux-packages-and-updates.md)): a `.deb`, an `.rpm` and an AppImage, built on Ubuntu 22.04, each updating through the same signed updater as Windows. The package puts the app on `PATH` as `arden-code`, the terminal command. Settings live in `~/.config/io.github.valasme.arden` and the rest in `~/.local/share/io.github.valasme.arden`, following the XDG base directories ([ADR 0059](adr/0059-where-files-live-on-linux.md)). The window's app ID names the desktop entry the package installed, where the desktop finds its icon; an AppImage or a development build brings a hidden entry of its own ([ADR 0113](adr/0113-the-window-is-named-after-a-desktop-entry.md)).
- **Installer:** NSIS, per user, so no admin prompt.
  - It adds `arden-code` to the user PATH (a checkbox, on by default).
  - The uninstaller offers "Also delete my settings, sessions and logs".
- **Updates:** `tauri-plugin-updater`, with an update manifest (`latest.json`) on GitHub Releases. See §6.7 for the user-facing behavior.
  - What is signed is each installer and package, not the manifest: the manifest carries each file's minisign signature, and the app checks that signature over the downloaded bytes against the public key in `tauri.conf.json` before it installs anything ([ADR 0030](adr/0030-updates.md)). The manifest itself is unsigned; it can only point at a file, never make the app trust one.
  - Before a release uploads anything, `scripts/latest-json.ts` checks each final file's signature the same way, against the key the app trusts, after Windows code signing has changed the installer ([docs/releasing.md](releasing.md)). The key-id comparison it also makes only names the two keys when they differ.
  - The private key that signs updates lives in the maintainer's password manager and in a GitHub Actions secret.
  - **If that key is lost, existing installs can never auto-update again.**
- **Channels:** GitHub Releases and winget. MSI or the Microsoft Store only if there's demand.
- **Code signing:** deferred until the first public release. The release pipeline has a signing step that switches on once its secrets exist. Candidates:
  - Certum Open Source Code Signing (cloud): shows the maintainer's name, roughly €50–70 a year.
  - SignPath Foundation: free, but the publisher shows as "SignPath Foundation".
  - Azure Artifact Signing is not an option: it only accepts individuals in the US and Canada.

## 5. Architecture

### 5.1 Repository layout

```text
arden-code/
├─ apps/
│  └─ desktop/                  @arden/desktop: React + Vite UI
│     ├─ src/
│     │  ├─ app/                providers, router, root layout
│     │  ├─ routes/             TanStack Router file routes
│     │  ├─ features/           sessions, settings, commands, diagnostics, updates, …
│     │  ├─ components/         app components (TitleBar, Sidebar, StatusBar, …)
│     │  ├─ components/ui/      shadcn components (base-lyra)
│     │  ├─ ipc/                generated bindings.ts + typed helpers
│     │  ├─ i18n/               i18next setup, locales/en-US.json
│     │  ├─ lib/                utilities
│     │  └─ styles/             tokens, fonts, global CSS
│     ├─ public/brand/          generated brand assets
│     └─ src-tauri/             Tauri app crate (binary: arden-code)
├─ crates/
│  ├─ arden-core/               domain types, IDs, AppError and error codes
│  ├─ arden-settings/           schema, defaults, migrations, persistence, file watching
│  ├─ arden-diagnostics/        logging, redaction, crash reports, diagnostics bundle
│  ├─ arden-process/            process supervisor (Job Objects; process groups on Linux), CLI resolution
│  ├─ arden-agents/             AgentDriver trait + Demo driver
│  ├─ arden-windows/            Win32 integration: Snap Layouts, text scale, regional format, staying awake
│  ├─ arden-linux/              Linux integration: processes, text size, regional format, staying awake, the system's name, the desktop entry
│  └─ arden-cli/                console launcher, installed as bin\arden-code.exe
├─ brand/                       @arden/brand: logo sources, fonts, build script, outputs
├─ docs/                        PLAN.md, adr/, dev-setup.md
├─ .github/                     CI workflows, issue templates, Renovate config
├─ Cargo.toml                   Cargo workspace (single target/ at the root)
├─ package.json                 root scripts, packageManager pin
├─ pnpm-workspace.yaml          workspace packages, catalogs, pnpm settings
└─ rust-toolchain.toml          pinned Rust version
```

A shared `packages/ui` gets split out only once a second consumer, such as a website, exists.

### 5.2 Process model

- **The Rust side owns** settings, logging, diagnostics, child processes, OS integration and updates, and later the agents.
- **The web UI owns** presentation. It talks to Rust only through generated, typed commands, events and channels.
- **Saves run on one worker of their own.** The session and settings commands run off the main thread, one at a time, in the order the page sent them ([ADR 0101](adr/0101-saves-run-in-order-off-the-main-thread-and-a-long-session-comes-by-page.md)).
- **There is one main window.** A second launch, or running `arden-code <folder>`, forwards its arguments to the running instance and focuses it. On Linux, a start gives D-Bus 5 seconds to answer. A start that finds another copy using the app's folders ends, saying so ([ADR 0112](adr/0112-a-start-gives-d-bus-a-limit-and-never-shares-the-folders.md)).

### 5.3 Frontend stack

Versions are current at the time of writing. Renovate keeps them fresh.

| Concern | Choice |
|---|---|
| UI runtime | React 19.3 with React Compiler 1.0 (`reactCompilerPreset` through `@rolldown/plugin-babel`) |
| Build | Vite 8 (Rolldown) with `@vitejs/plugin-react` 6 |
| Type-checking | TypeScript 7 (native compiler) |
| Routing | TanStack Router 1.x: file-based, automatic code splitting, search params validated with Zod |
| Data from Rust | TanStack Query 5: caches reads; Rust events trigger invalidation |
| UI state | Zustand 5 (sidebar, panels, palette) |
| Forms | TanStack Form 1.x + Zod 4 |
| Components | shadcn/ui CLI 4, Base UI base, **Lyra** style ([ADR 0108](adr/0108-base-ui-under-the-components.md)); Tailwind CSS 4.3. No package may bring Radix or cmdk back in |
| Motion | CSS for what has its states in the page; Motion 14 (`LazyMotion`, `domMax`) for what React adds, removes or moves ([ADR 0110](adr/0110-motion-where-it-says-something.md)) |
| Icons and toasts | Lucide; Sonner |
| Shortcuts | TanStack Hotkeys (alpha), wrapped by our command registry so it can be swapped |
| Long lists | shadcn MessageScroller and TanStack Virtual |
| Markdown | Streamdown (safe while streaming) + Shiki, with a chosen set of 36 grammars ([ADR 0104](adr/0104-the-page-ships-what-it-uses-and-its-entry-chunk-has-a-budget.md)); raw HTML disabled |
| Translation | i18next + react-i18next + i18next-cli |
| Fonts | Fontsource, bundled locally: Inter Variable and Cascadia Code Variable |

### 5.4 Rust stack

| Concern | Choice |
|---|---|
| App framework | Tauri 2.12; Rust stable (pinned), edition 2024 |
| Official plugins | single-instance (Windows; Linux has its own, [ADR 0112](adr/0112-a-start-gives-d-bus-a-limit-and-never-shares-the-folders.md)), window-state, updater, process, dialog, opener, os, notification, clipboard-manager |
| Community plugins | tauri-plugin-prevent-default, which disables browser shortcuts and the default context menu in release builds |
| Typed IPC | tauri-specta 2 (release candidate) |
| Errors | thiserror 2; `anyhow` only at the binary's outer edge |
| Logging | tracing, tracing-subscriber, tracing-appender |
| Settings | serde, schemars (JSON Schema), notify (file watching) |
| Windows APIs | the `windows` crate |
| Processes | tokio::process with Windows Job Objects; `which` for PATH/PATHEXT resolution |

### 5.5 The contract between Rust and the UI

- tauri-specta generates `apps/desktop/src/ipc/bindings.ts`, covering commands, events and types. CI regenerates the file and fails if it has drifted.
- Every command returns `Result<T, AppError>`. An `AppError` has a `code` (such as `ARD-SET-002`), a translation key for its message, and optional details.
- Streams, such as the Demo agent's output and live logs, use Tauri channels. State changes broadcast as typed events.

### 5.6 Data and persistence

- **Settings** live in `settings.json`, in the roaming data folder.
- **Sessions**, with their projects and turns, live in `sessions.db`, a SQLite file in the local data folder ([ADR 0035](adr/0035-saving-sessions.md)).
  - The list of sessions is read at start; a session's turns when it is first opened, outside the store's lock. The page takes them by page: the latest 50, then 50 more each time the transcript reaches its top ([ADR 0101](adr/0101-saves-run-in-order-off-the-main-thread-and-a-long-session-comes-by-page.md)).
  - A session is written when it is made or changed, and a turn when its message is sent, when a request in it starts waiting for the person (an approval or a question, [ADR 0039](adr/0039-working-with-claude.md)), and when its reply ends. Nothing else is written while a reply streams.
  - A reply cut off by closing the app comes back as failed. Ids are never reused.
  - A damaged file is set aside with the files beside it, and the app starts with no sessions (`ARD-AGT-004`); a file made by a newer version is left as it is and sessions are kept in memory (`ARD-AGT-039`); a turn that cannot be read stands as a note in its place (`ARD-AGT-040`), which can save the turn as it is to a file ([ADR 0085](adr/0085-only-a-damaged-sessions-file-is-set-aside.md), [ADR 0101](adr/0101-saves-run-in-order-off-the-main-thread-and-a-long-session-comes-by-page.md)).
- Each project records whether the person trusts it, and each Claude session the id of its conversation in Claude Code ([ADR 0039](adr/0039-working-with-claude.md)).
- Timestamps are stored in UTC and shown in local time.

### 5.7 Domain model

```text
Project   a folder on disk, where agents work
└─ Session   one conversation with one agent (Claude, Codex or Demo): pinned, archived, or linked from another
   └─ Turn   the user's message plus the agent's reply
      └─ Item   text · thinking · tool call · file change · approval request · question · error · status marker
```

The sidebar lists the pinned sessions, then each project's other sessions, the most recently used first (§6.11). The foundation ships one built-in project, the **Playground**: a real folder the app creates for itself on first launch, `playground` in the local data folder (§4): `%LOCALAPPDATA%\io.github.valasme.arden\playground` on Windows, `~/.local/share/io.github.valasme.arden/playground` on Linux. It holds the sessions that need no folder of the person's, with any agent, so every project, including this one, is a folder on disk.

### 5.8 Agent integration

- **Common interface:** an `AgentDriver` trait with these operations: start or resume a session, send a turn, stream items, answer approval requests, cancel, end what it keeps running for a session, apply a permission mode at once, allow Bypass permissions or not, stop a piece of background work, say how many pieces of it starting the session's agent again would stop, and report what it says about a session outside its replies (the mode it applies, a mode it refused, the name it suggests, its background work).
- **The session store holds the agents** ([#172](https://github.com/valasme/arden-code/issues/172)): one driver per agent, and it calls the session's own. A reply goes to the driver of the session's agent; archiving, deleting and removing a project end the agents of the sessions they touch; a chosen permission mode and the Bypass permissions setting reach the agents. It decides what a new session starts with, its agent, model, effort and permission mode, in one place ([#174](https://github.com/valasme/arden-code/issues/174)), and writes it in one go. It keeps what the agents report and tells one listener, which the app turns into its events. It also says whether any agent works, and tells another listener when that changes: a thread in the app keeps the computer awake by it, as Settings → Agents says ([ADR 0111](adr/0111-keeping-the-computer-awake-while-agents-work.md)). It calls a driver only once the change is written and its lock is let go. What is not about one session, such as the slash commands, the usage limits and plugins, the app asks of the Claude driver itself.
- **Demo driver (in the foundation):** streams realistic fake output through the real pipeline.
- **Codex (later):** `codex app-server`, JSON-RPC over stdio. This is the protocol OpenAI's own clients use.
- **Claude** ([ADR 0038](adr/0038-claude-through-its-own-protocol.md), from [the research](research/claude-agent.md) and [the councils](research/claude-agent-councils.md)):
  - Arden Code runs the person's installed `claude` in headless streaming mode (`-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-mode <the session's mode>`) and speaks Claude Code's control protocol itself, in Rust.
  - The session's permission mode is passed at start (Manual as `default`) and changed in a running Claude Code with `set_permission_mode`; its `system/status` frames report every change, which the session follows ([ADR 0044](adr/0044-permission-modes-the-context-window-and-the-agents-icon.md), [the research](research/permission-modes-and-context.md)). `--allow-dangerously-skip-permissions` is passed only while Allow Bypass permissions is on.
  - When a reply ends, `get_context_usage` (`detail: "summary"`) reports how full the session's context window is, with no message to the model.
  - Approval requests and Claude's questions arrive on the same pipes (`--permission-prompt-tool stdio`) and are answered there. Stop sends `interrupt`.
  - Each message is sent with `priority: "later"`, so that it waits for a turn Claude Code starts by itself when background work finishes, and gets a turn of its own ([ADR 0077](adr/0077-background-work.md), [the research](research/background-work.md)). The driver tells such a turn's frames from a reply's, by its `task-notification` origin and by counting the messages whose turn has not ended, and keeps them out of the next reply. It tells the store when such a turn starts, with the summary of each piece of background work that finished since the last one; the store opens a turn with no message, saved like any other, and streams its frames into it as a reply's (§6.12). One that starts when no session can show it is set aside, and a tool it asks for is answered no. Finished work that Claude Code hands Claude inside a reply never becomes the message a rewind goes back before.
  - Its `task_started`, `task_updated`, `task_notification` and `background_tasks_changed` frames tell the session's background work, and the documented `stop_task` request stops one piece of it ([ADR 0077](adr/0077-background-work.md)). The driver says how many pieces run in a session's Claude Code, or, for its next message, how many it would stop: none while the session's model, effort and permission mode are the ones Claude Code runs with, so that the message does not start it again. The app asks before what would stop them (§6.12).
  - One `claude` per session, started by its first message. It ends when the session is archived or deleted, when the app closes, or after 10 minutes with no turn, nothing heard and no background work running, ambient tasks aside. Choosing Bypass permissions in a Claude Code that cannot apply it ends it at once only while no reply and no background work runs; otherwise the next message starts it again.
  - Arden Code makes each session's conversation id (`--session-id`), and later starts carry it on (`--resume`).
  - Claude Code 2.1.223 or later. npm's `claude.cmd` is followed to the package's own `claude.exe`; untrusted text never reaches a `.cmd`.
  - Its answer to `initialize` and its `commands_changed` frames list the slash commands and the models, with the efforts each takes ([ADR 0042](adr/0042-slash-commands-and-exact-models.md), [the research](research/claude-commands-and-models.md)). The model passed to `--model` is such a value, checked again before it is passed.
  - Its `get_usage` answers and `rate_limit_event` frames report the person's 5-hour and weekly limits ([ADR 0043](adr/0043-usage-limits.md), [the research](research/usage-limits.md)). `get_usage` is experimental, so an error or an unknown shape only hides the figures.
  - Claude Code's error output goes to the child's log; the conversation on its standard output does not.
  - Claude's plugins change only through the person's own `claude plugin … --json`, run like the driver's `claude`, one command at a time, its answers kept to what the Plugins page shows and never logged ([ADR 0053](adr/0053-plugins-through-the-agent-cli.md), [the research](research/plugins-skills-and-mentions.md)). After a change, each running Claude Code gets `reload_plugins`, held when it would cost the conversation's prompt cache. The page needs Claude Code 2.1.268 or later.
- **Raw mode (later):** an embedded terminal (ConPTY + xterm.js) running the vendor's own terminal UI.
- **Deliberately not used:**
  - The Agent Client Protocol: it mainly helped with Cursor, which is out of scope.
  - Anthropic's TypeScript Agent SDK: it needs a bundled JavaScript runtime and speaks the same protocol to the same CLI.
  - An MCP permission tool: Claude Code's control protocol carries approvals itself.
  - Community Rust crates for Claude Code: lightly used; Arden Code keeps its own small client.
- **Process supervisor (in the foundation):**
  - Resolves executables through PATH and PATHEXT, preferring real `.exe` files.
  - Never passes untrusted arguments through `.cmd` or `.bat` wrappers, a known class of Windows argument-injection bugs.
  - Runs child processes inside a Windows Job Object, so they close when the app closes. On Linux each starts in a process group of its own that the kernel and the app end with it ([ADR 0058](adr/0058-what-replaces-the-job-object-on-linux.md)).
  - Logs each child process's output to its own file.
- **Detection:** Settings → Agents shows whether `claude` and `codex` are installed, where, and which version; for Claude Code also the minimum version and whether it is signed in. It runs once in the background after start, and again with Look again. Settings → Git does the same for `git` and the host CLIs, `gh` and `glab` ([#227](https://github.com/valasme/arden-code/issues/227)): installed, where, which version and an install link, with no minimum version; for a host CLI also whether it is signed in to at least one account, asked privately like Claude Code, with only that yes or no kept. Bitbucket has no official CLI to check. Changes does not read this result: it looks for `git` on `PATH` at each read, so it sees Git as soon as it is installed.
- **Vendor terms:** Anthropic's rules on using subscriptions from other tools changed several times in 2026. Arden Code only ever launches the person's own CLI, which handles the person's own sign-in. [vendors.md](vendors.md) summarizes the current terms, with the date they were checked.

## 6. User experience

### 6.1 Window and layout

```text
┌ Title bar: logo · menu · back/forward · search / command palette · ◧ ◨ ⬓   ─ □ ✕ ┐
├ Sidebar ─────────┬ Main ─────────────────────────────────┬ Inspector (hidden) ─┤
│ New session ^N   │      ┌ reading column, 45rem ┐        │ Changes; later:     │
│ PINNED           │      │ turns                 │        │ files, terminal     │
│ PROJECT          │      │                       │        │                     │
│  sessions        │      │                       │        │                     │
│ Archived         │      │                       │        │                     │
│ Plugins          │      │                       │        │                     │
│ Settings    ^,   │      └ message box ──────────┘        │                     │
├──────────────────┴───────────────────────────────────────┴─────────────────────┤
└ Status bar: what the agent is doing · update status · version                    ┘
```

- **Panes:** the sidebar and the inspector can be collapsed and resized, the inspector to half the window. Opening one always shows it: where all three do not fit, the one opened last stays and the other comes back once there is room, and where the inspector does not fit beside the session view, it lies over it, with a button to close it. Only a drag or a key on a handle changes the width that is remembered; a panel that gave way has its own width back once there is room (#398). The handle of a closed panel is no stop for Tab. The inspector shows only with an open session, since that is what it is about: elsewhere it is away, its toggle, Ctrl+J and Show changes do nothing, the toggle says why, and back in a session it is as it was left (#408).
- **One page layout** ([ADR 0109](adr/0109-black-the-corner-radius-and-one-page-layout.md)): Settings, Plugins, the Claude Code page and Archived sessions share one centered column, 48rem with its padding, so its text is as wide as the reading column and each title starts at the same place. Logs is wider (64rem), for its lines. A page keeps room for its scrollbar, so a long page does not move its title.
- **Changes** ([ADR 0070](adr/0070-changes-in-the-inspector.md)): the inspector shows the open session's project folder as Git sees it, read-only: each file changed since the last commit, or not tracked yet, with its lines added and removed, opening to its changes. It is read with the person's own `git`, only in a trusted project, when it comes into view, when a reply ends, on focus and with Refresh, in one diff that lists the files and writes their lines, read as bytes so a file's name stays as the system has it ([ADR 0098](adr/0098-changes-reads-one-diff-and-says-what-else-changed.md)). A change staged while the file in the folder is as the last commit has it shows too, marked Staged. A file says what changed besides its lines (it can be run now, or is another type of entry), that no lines changed, where a last line has no newline, and why a new file could not be read. A file opens to its whole path, with Copy path; its lines are kept only as far as they are shown (2,000 changed lines, 1 MB of text), and a new file over 8 MB is not read through to count them. Each line says Added or Removed to a screen reader. Git failing in a repository is an error, not a folder outside one. `/diff` and Show changes open it.
- **Layout controls** ([ADR 0033](adr/0033-layout-controls-in-the-title-bar.md)): toggles for the sidebar, the inspector and the status bar sit in the title bar, as in VS Code, so they are on screen whatever is hidden. The status bar only says things.
- **The look** ([ADR 0032](adr/0032-the-redesign.md)): a quiet frame in the spirit of Linear, the session view in the spirit of Claude Desktop. New session is the sidebar's first row and Settings its last, each with its shortcut; each project is a small label over its sessions. Every enabled control shows the pointer cursor, except the window buttons, which keep the arrow as Windows' own do ([ADR 0037](adr/0037-the-window-buttons-keep-the-arrow.md)).
- **No white flash:** the window starts hidden, with its background already in the current theme. It appears after the first frame is drawn.
- **Window memory:** size, position, monitor and maximized state are restored. A position that would now be off-screen is corrected.
- **The frame follows the platform** ([ADR 0060](adr/0060-the-linux-window-frame.md)): on Linux the bar keeps the logo, back and forward, the search strip and the layout controls, with Linux window buttons and no Window menu or Snap Layouts.
- **Smallest size:** 500 × 560 px. Windows asks for 500 px or less, or the window does not fit the zones of Snap Layouts; the sidebar and the session view at their smallest fit in it. It holds on every path: a smaller saved size opens at it, and a window made smaller by another program grows back. At that size a sidebar row stays on one line with its shortcut aside, and the search strip shows only its icon and shortcut, and only its icon under 4rem ([ADR 0047](adr/0047-holding-the-smallest-window-size.md)). Under 12rem wide, as at a zoom over about 170% in the smallest window, the session view is narrow: a tool call or a file change puts its name on one line and the rest on the next, and nothing runs off a side ([ADR 0106](adr/0106-the-narrow-session-view.md)). The other pages keep that too: their rows of buttons and their facts wrap (#408).

### 6.2 Title bar and Snap Layouts

- **Custom title bar**, the only one on Windows and on Linux ([ADR 0107](adr/0107-the-app-always-draws-its-title-bar.md)):
  - drag area, the logo included; double-click to maximize
  - the logo is only the logo; the Window menu button beside it opens the system menu, as Alt+Space and a right click on the drag area do ([ADR 0034](adr/0034-the-logo-and-the-window-menu.md))
  - window buttons with accessible names
  - hover and pressed states that match Windows (Close turns red)
  - the layout controls before the window buttons
- **Snap Layouts:** Windows 11 shows its layout picker when the pointer rests on Maximize, but only if the window reports that spot as a maximize button (`WM_NCHITTEST` returning `HTMAXBUTTON`).
  - Tauri doesn't support this yet ([tauri#4531](https://github.com/tauri-apps/tauri/issues/4531)).
  - So `arden-windows` places a small native overlay over our Maximize button. We write it ourselves rather than depend on a lightly used plugin.
- **No Mica or Acrylic:** the flat, opaque theme is intentional.

### 6.3 Settings

Settings is a full page at `/settings/<tab>`, with search across every setting. Changes apply instantly, with inline validation, and each setting can be reset on its own.

On a settings page the sidebar shows Back, the settings search and the tabs instead of the projects, so there is one sidebar; Back returns to the last page outside Settings. The page scrolls by itself, and the tabs stay put. Each tab is the pages' centered column (§6.1) under its title, with every setting as one row of a list: name and description, then the control at the end of the row. Appearance, the longest, has its rows in groups, each under a heading. A choice of a few options is a row of joined buttons, and on or off is a switch. A number is a slider with the number beside it, and keys change it at once. A drag of the Code font size shows its code sample as it goes; a drag of the Zoom changes only its number, and the zoom follows when it is let go, as it would move the slider under the pointer (#431). A setting that takes a restart says so in a strip across the foot of its row, with Restart now, until Arden Code starts again ([ADR 0048](adr/0048-the-restart-note-across-a-settings-row.md)).

| Tab | Settings and actions (default in brackets) |
|---|---|
| General | On startup: restore last session [default] or start fresh · Regional format: follow the system [default] or English (US) · Check for updates automatically [on] |
| Appearance | **Theme:** Theme: system [default], light, dark or black (§7.1) · Corner radius: none, small, default [default] or large (§7.1) · **Text:** Zoom 80–200% [100%] · Follow the system text size [on] · Code font size 11–20 px [13] · Code ligatures [off] · **Motion:** Reduce motion: follow the system [default], on or off · Smooth scrolling [on] for the mouse wheel and keyboard, immediately on Linux and after a restart on Windows ([ADR 0118](adr/0118-smooth-scrolling-in-the-open-view.md)) · **Window:** Show status bar [on] · **Sessions:** Default transcript view: Normal [default], Thinking or Verbose ([ADR 0051](adr/0051-transcript-views.md)) · Row detail: Title only [default], Status or Details (§6.11) |
| Keyboard | Every command with its shortcut · click to record a new shortcut, with the keys pressed while it has the focus · conflict warnings, and Use it here instead, which moves the shortcut in one change · reset one or all, asking first when another command has a default now ([ADR 0102](adr/0102-one-shortcut-grammar-and-a-shortcut-changes-in-one-go.md)) |
| Notifications | Desktop notifications [on] · Send a test notification |
| Agents | Install status, path and version for Claude Code and Codex, with an install link · for Claude Code, the minimum version, whether it is signed in, and its usage limits with their reset times · Show usage limits [on] · Allow Bypass permissions [off] · Keep awake while agents work: off [default], computer, or computer and screen ([ADR 0111](adr/0111-keeping-the-computer-awake-while-agents-work.md)) · Look again |
| Git | Install status, path and version for Git, with an install link (the same one as Changes' Get Git) · under Code hosts, the same for `gh` and `glab`, whether each is signed in, and how to sign in from a terminal when it is not · every row shown whatever the projects' remotes are · Look again |
| Advanced | Log level [info] · View logs · Open logs folder · Export diagnostics · Developer mode [off], which enables F12 dev tools · Hardware acceleration [on]; turning it off works around GPU glitches and needs a restart · Open `settings.json` · Export or import settings · Reset settings · Reset Arden Code |
| About | Logo, version, build (commit and date), Windows and WebView2 versions · Copy system info · Check for updates · Release notes · Report a bug · Privacy ("Arden Code collects nothing") · MIT license · Open-source licenses: each package with the license and notice files it ships, read the first time the section is opened and shown a hundred at a time · "Not affiliated with Anthropic or OpenAI" |

There is no language picker until a second language exists.

**How settings are stored** (`arden-settings`):
- **Schema:** typed, with defaults. A `settings.schema.json` is generated next to the file so editors can autocomplete it.
- **Versioning:** versioned migrations upgrade old files.
- **Safe writes:** each save writes a temporary file of its own, flushes it to the disk and renames it over the real one. A last-known-good backup is kept.
- **Hand edits:** changes made directly to the file reload live.
- **Order:** changes from the app and hand edits are made one at a time and announced in order; the page lays its unanswered changes over Rust's settings, a failed change takes back only itself, and Restart now waits for the saves. An exported backup keeps what a person added to the file ([ADR 0087](adr/0087-settings-changes-are-made-one-at-a-time.md)).
- **Invalid file:** it never crashes the app.
  - The defaults load instead.
  - The bad file is kept as `settings.invalid-<timestamp>.json` before the defaults replace it; a file that cannot be kept, or is from a newer version, is left as it is and nothing is saved over it until it is fixed ([ADR 0086](adr/0086-settings-json-is-kept-before-anything-replaces-it.md)).
  - A quiet notice appears (`ARD-SET-002`).

### 6.4 Keyboard and commands

A single **command registry** drives the command palette, menus, tooltips, the cheat sheet and the Keyboard settings tab. Each entry has an id, a translated label, an icon, a group (Session, Go to or View), a default shortcut, a rule for when it applies, and a handler.

The command palette is a wide panel high on the screen: a large search line, the commands in their groups with their shortcuts drawn as keys, and the keys that drive it written along the bottom. After the commands, it lists the five sessions used last, and while typing every session whose name or project matches, with matching archived sessions apart ([ADR 0040](adr/0040-finding-sessions-and-removing-projects.md)). A screen reader hears how many results there are and the first of them, then each row the arrow keys go to (#404).

The cheat sheet lists the commands that have a shortcut, in the same groups, with a search that finds one by its name or by its keys ("ctrl+b", "alt left"). A link leads to Keyboard settings, where any other command can be given one (#410).

| Action | Default |
|---|---|
| Command palette | Ctrl+K (also Ctrl+Shift+P) |
| New session | Ctrl+N |
| New linked session | Ctrl+Shift+N |
| Open folder | Ctrl+O |
| Rename session | F2 |
| Next permission mode (Claude sessions) | Ctrl+Shift+M |
| Pin, unpin, archive, unarchive or delete the session | none (menus, command palette) |
| Go to the next session that waits for an answer | none (command palette) |
| Settings | Ctrl+, |
| Plugins | none (sidebar, command palette) |
| Toggle sidebar / inspector | Ctrl+B / Ctrl+J |
| Toggle status bar | none (title bar, command palette) |
| Focus the message box | Ctrl+L |
| Send / new line | Enter / Shift+Enter |
| Stop the reply / close a dialog | Esc |
| Move between areas | F6 / Shift+F6 |
| Back / forward | Alt+← / Alt+→, and the mouse side buttons |
| Zoom in / out / reset | Ctrl+= / Ctrl+− / Ctrl+0 |
| Shortcut cheat sheet | Ctrl+/ |
| Full screen | F11 |
| Dev tools (developer mode only) | F12 |

**Rules:**
- **One grammar:** Rust and the UI read a shortcut by the same rules, tested against one file, and Rust holds the defaults above, checks every change against every command's shortcuts, and makes it in one go ([ADR 0102](adr/0102-one-shortcut-grammar-and-a-shortcut-changes-in-one-go.md)).
- **Matching:** shortcuts match the typed character first. They fall back to the physical key position only when a non-Latin keyboard layout is active. A command bound to exactly the keys pressed wins over one they only stand for, such as zoom in for Ctrl and the plus sign, and a key a control already handled is left to it.
- **No Ctrl+Alt+letter:** on Windows that combination is AltGr, which types characters on many keyboard layouts.
- **Windows keys stay untouched:** Alt+F4, Alt+Space and Win+… keep their Windows meaning.
- **Context menus** open with Shift+F10 and the Menu key, as well as right-click. One opens at the pointer, or under what has the focus, and a right click elsewhere moves it there. An item that cannot be chosen now can still be reached with the arrow keys. Cut and Paste edit the field the menu was opened on, at the selection it had then, even when the clipboard answers after the focus has moved; if that text changed meanwhile, nothing is edited and a notice says so. A clipboard that cannot be read or written is said in a notice too. A field that does not say what is selected in it (an email address, a number) has Paste and Select all only.

### 6.5 The session view and the Demo agent

- **Layout:** the turns sit in a centered reading column, at most 45rem wide. The person's message is a filled block at the end of the line; the reply follows under the agent's name with no box. Tool calls, file changes and thinking are quiet lines along a rule, each as high as the other, and turns are separated by space. A reply has one space, 1rem, between its paragraphs, above and under its tool calls, and between everything else in it (#409). How much of them shows is the session's transcript view: Normal folds the thinking and each tool's output, Thinking opens the thinking, Verbose opens everything; a session's menu changes its own ([ADR 0051](adr/0051-transcript-views.md)).
- **Message box:**
  - A bordered block, at least two lines tall, with the agent and the project under the text, and Send at the end of that line. While the session is empty they are menus (§6.12). While a reply runs, Send becomes Stop. Send has no fill while there is nothing to send ([ADR 0045](adr/0045-the-message-box-on-one-row.md)). The menus wrap among themselves when narrow, and Send keeps the end of their last row, never on a row of its own ([ADR 0046](adr/0046-the-message-box-keeps-its-draft.md)).
  - Each message box keeps its draft (the text and the Ultrathink switch; on the welcome state, its menus too) while the person is away, until it is sent or Arden Code closes ([ADR 0046](adr/0046-the-message-box-keeps-its-draft.md)).
  - Enter sends; Shift+Enter adds a line.
  - Enter never sends while a character is still being composed (accent keys, input methods for other scripts).
  - Spellcheck is on.
- **A calmer transcript** (#409):
  - A message says when it was sent in short: the time today, the day before that. Its full date is in a tooltip and read to a screen reader, and shows while the message has the keyboard's focus.
  - What scrolls under the message box fades out. Away from the end, the fade is as high as Jump to latest, so the button covers no words.
  - Under 32rem wide, the header leaves out the project's name, which a screen reader still reads.
- **Demo agent:** a local preview beside Claude, clearly labeled as one. It runs no program and changes no file.
  - It streams markdown, code blocks, thinking, tool-call cards, file-change cards and errors.
  - Everything goes through the real pipeline: Rust driver → channel → store → virtualized list → Streamdown.
- **Streaming:** a reply's text is shown at a steady pace, a few characters on every frame, and the view keeps its end in view in the frame it grows ([ADR 0049](adr/0049-a-reply-streams-at-a-steady-pace.md)).
- **What it proves:**
  - Scroll anchoring and "jump to latest" work.
  - Esc stops a reply.
  - 10,000 messages still scroll at 60 fps, in the component tests in Chromium (§11).
  - Screen-reader announcements are polite and throttled.
  - Error and empty states look right.
- **Components:** our own, on TanStack Virtual (ADR 0027), with Streamdown for the reply's markdown.

### 6.6 First launch

There is no setup wizard. The session view shows the welcome state:
- the mark and a question naming the chosen agent: "What should Claude work on?"
- the message box, with the agent and project menus: sending from it starts a session and sends the message. The agent is Claude when Claude Code is installed, else the Demo agent (§6.12)
- three shortcut hints under it: Ctrl+K, Ctrl+N and Ctrl+,

The theme follows the system.

### 6.7 Updates

- **Checking:** 10 seconds after launch, then every 6 hours.
- **Downloading:** quietly in the background.
- **Installing:** the status bar shows "Update ready: restart". The update installs on the next restart, or immediately when that notice is clicked.
- **Never interrupts.** Automatic checks can be turned off in General.
- **Channel:** stable only for now.

### 6.8 Errors, empty states and recovery

- **Error messages** say what happened, why, and what to do. They show a code such as `ARD-SET-002`, which also appears in the logs.
- **Code format:** `ARD-<AREA>-<NNN>`. Areas: `APP`, `SET`, `IPC`, `LOG`, `PROC`, `AGT`, `UPD`, `WIN`, `FS`.
- **Page error screens** offer Copy details, Reload and Open logs.
- **Crashes** leave a report. On the next start, a dialog offers to export diagnostics.
- **Web engine failure:** if the WebView2 process fails, the UI reloads and shows a notice; after three reloads in a minute it stops and offers to restart or close ([ADR 0088](adr/0088-crash-and-web-engine-recovery-say-what-happened.md)).
- **Reset Arden Code** (in Advanced) wipes settings, sessions, logs and caches after a confirmation. The uninstaller offers the same. A reset that another program stops says whether it kept the settings, and finishes at the next start (ADR 0031). Only the start that holds the app's folders resets them, and only folders that carry the app's mark (ADR 0084).

### 6.9 Quality-of-life details

- **Menus:** custom context menus. The browser's default menu is disabled in release builds.
- **Links:** they open in the default browser. Unusual link types ask first.
- **Code blocks and tables:** each has one frame and a Copy button. Copy is on the line with the code's language and stays in view as long code scrolls by; a table's is at the end of its first row (#409).
- **Memory:** the last settings tab and pane sizes are remembered.
- **Tooltips:** they show the shortcut.

### 6.10 Design system page (development builds only)

A hidden page shows every design token, the type scale, colors, each component in every state, icons and brand assets. It has theme and zoom toggles.

It replaces a Figma library, stays in sync with the code, and is the target for screenshot (visual regression) tests.

### 6.11 Managing sessions

The decisions and the options turned down are in [ADR 0036](adr/0036-managing-sessions.md).

- **One menu per session:** from the "…" button at the end of its row in the sidebar, a right click, Shift+F10 or the Menu key on the row, and the "…" button in the open session's header. Each action is also a command for the open session.
- **Rename** opens a small dialog (F2). A name has 1 to 100 characters, counted in Unicode code points, as the count under the name shows, so an emoji drawn from several counts as several. A save that failed says why until the name is changed. A renamed session keeps its name after its first message ([ADR 0097](adr/0097-a-session-name-records-who-chose-it-and-counts-code-points.md)).
- **Names from Claude:** a Claude session is named after its first message, then by Claude Code, which writes a short title from that message (`generate_session_title` on replay or at the result, [ADR 0116](adr/0116-ask-for-a-name-on-replay.md)). A session the person named keeps their name, whatever its text: the file records that they chose it ([ADR 0050](adr/0050-claude-names-its-sessions.md), [ADR 0097](adr/0097-a-session-name-records-who-chose-it-and-counts-code-points.md)).
- **Pin** keeps a session under Pinned at the top of the sidebar, across projects, in the order it was pinned.
- **Archive** puts a session away: off the sidebar's lists, listed on the Archived sessions page, and read-only until it is unarchived. While background work runs, it asks first ([ADR 0094](adr/0094-archiving-asks-before-it-stops-background-work.md)). A notice offers Undo, which puts the session back where it was, pinned in its place if it was; unarchived later, it stays unpinned.
- **Delete** removes a session for good, after a confirmation. For a Claude session, the confirmation says that Claude Code keeps its own copy of the conversation.
- **New linked session** (Ctrl+Shift+N) starts an empty session in the same project, with the same agent and the same added folders, linked to the open one. Each shows the link to the other.
- **Copy to linked session** (`/branch`) starts a linked session with a copy of the open one's turns so far and opens it; `/fork` copies it and stays ([ADR 0076](adr/0076-copying-a-session.md), §6.12).
- **Move to folder…** moves a Claude session to another project, as `/cd` does (§6.12). Its row moves under that project, keeping its pin and links.
- **Order:** each project's sessions with the most recently used first. A folder project with no sessions in its list is not shown; the Playground always is, and with none it is only its name and a button that starts a session there (#410).
- **Remove project** (a folder project's … button or right click) deletes the project and all its sessions, archived ones too, after a confirmation that says how many. The folder on disk stays; the Playground cannot be removed ([ADR 0040](adr/0040-finding-sessions-and-removing-projects.md)).
- **On startup,** "Restore the last session" opens the session that was opened last, unless it was archived or deleted. A folder opened from the terminal wins.
- **Focus:** when a row leaves a list, the focus moves to the next row, else the previous one, else New session.
- **Row detail** (#239): how much a session's row shows, from Settings › Appearance or the command Next row detail. At every level the title has at its end a spinner while a reply runs or a dot while the agent waits for an answer, so no session waits unseen (#397); the "…" button takes their place on hover and focus. **Title only** adds nothing else. **Status** adds the agent's icon before the title. **Details** adds a second, muted line: the model when one is chosen, when the session was last used ("5 min. ago", then a date after a week) and its number of turns. The row is named by its title alone, and the rest is its description. Its level stays the same at any width or zoom: each line is cut off with "…". Only the spinner moves.

### 6.12 Working with Claude

The decisions and the options turned down are in [ADR 0039](adr/0039-working-with-claude.md).

- **Starting a session:** while a session is empty, the message box's lower line holds an agent menu and a project menu; the project menu ends with Open folder. New session (Ctrl+N) starts nothing while the welcome state or an open session with no turns is on screen, which already is a new session: it goes to that message box (#210). Otherwise it starts in the open session's project, or the Playground, with the agent of that project's latest session, else of the latest session anywhere, else Claude when Claude Code is installed, else the Demo agent. Open folder (Ctrl+O) adds a folder as a project and starts a session in it. Claude may work in the Playground.
- **Choosing ([ADR 0041](adr/0041-choosing-how-a-session-starts.md), [ADR 0042](adr/0042-slash-commands-and-exact-models.md), [ADR 0044](adr/0044-permission-modes-the-context-window-and-the-agents-icon.md), [ADR 0045](adr/0045-the-message-box-on-one-row.md), [ADR 0046](adr/0046-the-message-box-keeps-its-draft.md)):** the agent, project, model, effort and permission mode are quiet menus with no border in the message box, on the welcome screen too, where the project starts as the latest session's and the box is as wide as a session's. Each has an icon that says what it chooses, at 16 px and the label's color. Model, effort and permission mode are for Claude only, can change between messages, and are inherited by new and linked sessions. The lower line holds only what the next message can change, then Send, and wraps when narrow; once a session has its first message, its agent (with the agent's icon) and its project show in the header, by its title.
  - **Model:** Default (Claude Code's own setting), or any model Claude Code lists: the families first (Opus, Sonnet, Fable, Haiku), then the older versions under "Older models", by full id. A saved model Claude Code no longer lists is kept, shown as it is and marked. Until Claude Code has listed its models, the four families.
  - **Effort:** Default, or the efforts the chosen model takes, Low to Max; a model with none shows only Default and the Ultrathink switch.
  - **Ultrathink:** a switch at the end of the effort menu. The next message gets the word `ultrathink` at its end, once; Claude Code reasons more deeply on that turn only. While the next message will carry the word, switched on or typed, an Ultrathink chip shows in the lower line; with the switch on, it can turn it off.
  - **Permission mode:** Manual, Accept edits, Plan, Auto or Bypass permissions, each with a line saying what it does. It can change at any time, during a reply too, and the session follows what Claude Code reports. A new session never inherits Bypass permissions, which can be chosen only while Allow Bypass permissions (Settings → Agents) is on; then the menu's button takes the destructive color. Next permission mode (Ctrl+Shift+M) moves to the next one, and the digits choose in the open menu.
  - **Plan mode's end:** when Claude asks to leave Plan mode, a plan card shows the plan as Markdown, with Start, accepting edits; Start, asking first; and Keep planning, which sends the person's words back.
- **Slash commands (ADR 0042):** a message of a Claude session that starts with `/` lists the slash commands Claude Code reports (its own, plugins', skills' and MCP prompts'), filtered as Claude Code's menu filters, with arrow keys, Tab (fill in), Enter (send a command with no arguments, else fill in) and Esc (close). The list comes from Claude Code's answer to `initialize` and its `commands_changed` frames; one Claude Code started in the Playground per start of Arden Code, with no message, hears them before a session has one. `/model`, `/effort`, `/rename` and `/clear` (also `/reset`, `/new`) are run by Arden Code, since they change what it holds. So are eleven that Claude Code keeps to its own terminal and does not report, each with what Arden Code has for it, listed after Claude Code's: `/plan`, `/plugin`, `/resume`, `/status`, `/keybindings`, `/theme`, `/help`, `/copy`, `/export`, `/release-notes` and `/upgrade` ([ADR 0069](adr/0069-slash-commands-claude-code-keeps-to-its-terminal.md)), `/diff`, which opens Changes ([ADR 0070](adr/0070-changes-in-the-inspector.md)), `/add-dir` and `/cd`, below ([ADR 0074](adr/0074-more-folders-or-another-folder-for-a-session.md)), `/btw`, below ([ADR 0075](adr/0075-side-questions.md)), and `/branch` and `/fork`, below ([ADR 0076](adr/0076-copying-a-session.md)). The rest of them ([ADR 0072](adr/0072-the-rest-of-claude-codes-terminal-only-commands.md)): `/restart` (also `/update`) ends the session's Claude Code, which the next message starts again with any update; `/privacy-settings`, `/rate-limit-options` and `/artifacts` open claude.ai; `/login`, `/logout`, `/sandbox`, `/advisor`, `/chrome`, `/setup-bedrock`, `/setup-vertex`, `/import`, `/feedback`, `/bug`, `/teleport` (also `/tp`), `/autofix-pr`, `/web-setup`, `/install-github-app`, `/install-slack-app` and `/remote-env`, typed in full, say to run them in `claude` in a terminal, and are not listed. `/subtask <task>` is listed: Claude is asked to start a forked subagent in the background for the task (the Agent tool with `subagent_type: "fork"` and `run_in_background: true`) and not to wait for it, which it may refuse in its own words, while the session shows the command as typed; the subagent's result comes back in a turn Claude Code starts by itself, below. With no task, Enter does nothing. `/tasks` (also `/bashes`) and `/workflows` are listed and open the background work popover, below. `/memory`, `/permissions`, `/hooks` and `/skills` are listed and open the Memory, Permissions, Hooks and Skills tabs of the Claude Code page, below, on the session's project, sending nothing to Claude Code ([ADR 0079](adr/0079-claude-codes-configuration-on-a-page-of-its-own.md)). So is `/skill-doctor`, which Claude Code would send to Claude as a message: it opens Skills sorted by tokens, largest first. `/background` (also `/bg`) and `/stop` are not listed, are sent as typed, and Claude Code's own answer stays ([ADR 0077](adr/0077-background-work.md)). The menu lists only what does something here. Arden Code uses no undocumented control request to run any of them. **Rewind** (`/rewind`, and Rewind to here… in each message's menu, opened from its "…" button, a right click, Shift+F10 or the Menu key on the message) takes a Claude session back to just before one of the person's messages: its turns since, the files Claude edited since, or both, chosen in its dialog as Turns and files, Turns only or Files only ([ADR 0071](adr/0071-rewinding-a-claude-session.md), [the research](research/rewind.md)). The session takes no message while its Claude Code works out the dialog's dry run; a rewind of the files Claude Code does not answer in time ends that Claude Code and says the files may be partly back, and Changes is read again whenever the files may have moved ([ADR 0099](adr/0099-a-rewind-is-settled-before-it-is-reported.md)). Everything else is sent as typed.
- **Several slash commands and file mentions ([ADR 0052](adr/0052-several-slash-commands-and-file-mentions.md)):** the list opens at the word under the cursor, wherever a word starts with `/` or `@`, and never sends while open, except a command with no arguments as the first word. A later `/` word lists only skills: Claude Code runs up to six skills stacked at the start of a message, and a skill named after text is permission to use it. `@` lists the files and folders of the project, which Arden Code lists itself in Rust (respecting `.gitignore`, at most 15 matches), and fills in `@path`, or `@"path"` with a space; Claude Code reads the file with the message. A folder's contents are those of the folder spelled exactly as typed, where Linux holds two that differ only in case, and of every spelling only when none is exact. While the answer to the latest letters is on its way, the list keeps the last one, marked busy, and none of it can be taken; a listing that fails says so, with Try again. The highlighted row stays in view, and only the main button's click takes a row. Rust keeps the listings of the eight folders asked about last, and lists a folder once however many ask at the same time. Plain text: no chips. Attachments come later.
- **More folders, or another folder ([ADR 0074](adr/0074-more-folders-or-another-folder-for-a-session.md), [the research](research/add-dir-and-cd.md)):** `/add-dir <path>` (Add folder…) gives the session an added folder, which Claude may also read and edit; `/cd <path>` (Move to folder…) moves the session to that folder's project, which it becomes if it is not one, keeping the conversation and the added folders. The path is absolute or relative to the project folder, `~` is the home folder, and with none the folder picker opens. Each is refused while a reply runs, Claude waits for an answer, or in an archived session: Add folder… and Move to folder… in the menus, and Remove in the popover, then say why, and the palette leaves them out; otherwise the session's Claude Code ends, and the next message starts it with `--add-dir` for each added folder, in the project folder, with `--resume`. The header shows "+2 folders" after the project; its popover lists them, each with Remove, and marks one that is missing "Not found". A folder that is not a trusted project asks for trust first, kept on its project. An approval request's Allow and add folder also adds one, below. Claude sessions only; `@` mentions and Changes stay with the project.
- **Side questions ([ADR 0075](adr/0075-side-questions.md), [the research](research/btw.md)):** `/btw <question>` asks Claude about the session without adding to it. A second Claude Code, started with the session's own flags and `--resume --fork-session --no-session-persistence`, answers from the conversation so far, with every tool denied by a `PreToolUse` hook registered in `initialize`. The answer streams as Markdown in an overlay above the message box, with Copy, Clear earlier, Close, and Previous and Next; Escape closes it, and stops an answer still streaming. Earlier side questions are kept in memory while Arden Code runs, and the newest 20 are sent ahead of each new one. One at a time per session. It can be asked during a reply and while Claude waits; not before Claude has answered a message. `/btw` alone opens the latest answer again. Claude sessions only. Rust numbers each side question as it takes it, and Stop names the number, so a late Stop never ends a newer one; a stopped question is never sent, even while its Claude Code starts. Archiving or deleting the session, or removing its project, stops its side question, which then says so ([ADR 0100](adr/0100-a-side-question-is-numbered-and-ends-with-its-session.md)). At most 64 KiB of earlier side questions are sent. Clear earlier forgets those before the one shown, and keeps the newer ones. An empty answer says "Claude gave no answer."
- **Copying a session ([ADR 0076](adr/0076-copying-a-session.md), [the research](research/fork-and-branch.md)):** `/branch [name]` (Copy to linked session) starts a linked session with a copy of the open session's turns so far, in the same project with the same added folders, model, effort and permission mode (never Bypass permissions), named as asked, as a rename names a session (1 to 100 characters), or "{title} (copy)", the title cut short with "…" to fit, and opens it. `/fork [prompt]` makes the same copy and stays; with a prompt, it is sent in the copy at once and its reply runs meanwhile; a prompt that is not sent waits in the copy's message box, and the notice says so, with Open. A copy is saved whole, with its turns, or not at all. Claude Code makes the copy at its first message, started with `--resume <original> --resume-session-at <entry> --fork-session --session-id <new id>`, the entry being that of the last answer Claude gave in the conversation the original carries on, so a turn stopped before Claude answered is passed over and the copy never sees what the original says later ([ADR 0096](adr/0096-a-copy-is-cut-at-the-last-answer-and-kept-whole.md)); the original is untouched. Refused while a reply runs, Claude waits or the session is rewound; before Claude has answered a message in that conversation, a notice says there is nothing to copy yet. Claude sessions only.
- **Trust:** before Claude first runs in a project, the person is asked once whether they trust it, because Claude Code then runs the project's own hooks, MCP servers and environment. Cancel keeps the message in the box. The Playground needs no trust.
- **What a reply shows:** text and thinking as they stream, tool calls with their results, and file changes with the lines added and removed, each opening to the lines of its own edit ([ADR 0073](adr/0073-each-file-change-keeps-its-lines.md)). A subagent's inner steps are not shown; its tool call is.
- **A turn Claude starts by itself ([ADR 0077](adr/0077-background-work.md)):** when background work Claude started finishes and Claude Code starts a turn by itself, the session shows it as a turn of its own, headed by a line that says "Background work finished" in place of the person's message, with the summary of each piece of background work that finished under it. It is a reply in every way: it streams, the sidebar and the status bar show it running, Stop stops it, its approval requests and questions wait for the person and notify as any reply's do, and its start is announced. A `result` Claude Code sends with nothing before it shows no turn. It cannot be rewound to, as it has no message to go back before: it has no menu, `/rewind` does not list it, and a rewind to an earlier message names it among the turns that go.
- **Approval requests:** a card under the tool call says what Claude wants to do and shows the command, the file and its change, or the address. Allow, Always allow (only when Claude Code suggests a rule) and Deny, which stops the reply. When Claude asks about a path outside the session's folders (`decision_reason_type: "workingDir"`), the card also offers Allow and add folder, naming the folder: the one the path is, or the nearest one that holds it and is there; never a network path ([ADR 0078](adr/0078-allow-and-add-the-folder.md)). A folder that is not a trusted project asks for trust first, and Cancel keeps the card waiting. The answer hands back `addDirectories`, so Claude works in the folder at once, and the folder joins the session's added folders with no restart and no "Added" line; later starts pass it with `--add-dir`. Once answered, it folds to a line. Stop, archiving and deleting deny it.
- **Questions:** a card with each question's options (radio buttons, or check boxes when several may be chosen), an Other field, and Send answers. Stop cancels it.
- **While Claude waits:** the request is announced, the status bar says Claude is waiting for an answer, and a notification is sent when the window is not focused. With the window focused, a request that starts waiting in a session not on screen is told in a notice, "Claude is waiting for your answer in “Fix the build”.", with Show, which opens that session ([ADR 0095](adr/0095-a-request-waiting-in-a-session-not-on-screen-is-told-in-the-window.md)).
- **The figures ([ADR 0044](adr/0044-permission-modes-the-context-window-and-the-agents-icon.md), [ADR 0045](adr/0045-the-message-box-on-one-row.md)):** one quiet button at the end of a line under the message box of a Claude session and of the welcome screen reads "Context 13% · 5-hour 42% · Weekly 18%", each part only when known, and opens a popover with the details.
  - **Context window:** how full the session's context window is, as Claude Code reports it when a reply ends, kept with the session. The popover gives the tokens used of the window, where Claude Code compacts the conversation, and the breakdown. From 80% of that point, the figure is emphasized.
- **Usage limits ([ADR 0043](adr/0043-usage-limits.md)):** the 5-hour and weekly limits Claude Code reports, the same whatever session is open, with their reset times in the popover. From 80%, or Claude Code's warning, a figure is emphasized; at the limit it says when the window resets. Settings → Agents shows both with their reset times. Arden Code asks Claude Code at start, when a Claude reply ends, on Look again, and on focus when the figures are more than 5 minutes old, never more than once a minute. Nothing shows for an API key, a cloud provider or a signed-out Claude Code. Show usage limits [on] turns both the asking and the showing off.
- **Background work ([ADR 0077](adr/0077-background-work.md), [ADR 0080](adr/0080-removing-an-added-folder-asks-first-too.md)):** a quiet button on the line under a Claude session's message box, before the figures, reads "2 in the background", or "1 finished in the background" once nothing runs, and shows only while there is something to list. Its popover lists the work Claude Code reports running in the background, without foreground commands or Claude Code's ambient tasks, each with its description, its kind (command, subagent, workflow, MCP call), how long it has run, and its own Stop; then, under "Finished", the newest 20 pieces that ended, each with how it ended (completed, failed or stopped, or "Outcome unknown" when Claude Code does not say) and its summary. Each piece that ends is listed once, and only background work the person sees joins the summaries of a turn Claude Code starts by itself. A command moved to the background joins the list. Stop says "Stopping…" until the work ends: one Claude Code does not take comes back at once and says the work may still run (ARD-AGT-043), and one it takes comes back after 15 seconds if the work still runs. The list is kept in memory and starts empty when the session's Claude Code starts again. `/tasks`, `/bashes` and `/workflows` open it; with nothing to list, a notice says so. Stop stops background subagents and workflows with the reply, and its tooltip says so; background commands keep running. A Claude Code with background work running is never ended for being idle. What starts it again stops that work, so `/add-dir`, `/cd`, Remove in the added folders' popover, a rewind of the turns, `/restart`, and a message after a change of model, effort or Bypass permissions first ask "Start Claude Code again?", saying "This stops 2 background tasks.", with Continue and Cancel; Cancel keeps the message or command in the box, and the folder in its popover, which stays open. Add folder… and Move to folder… ask too, from the menus and the palette. Archiving asks "Archive this session?", with Archive and Cancel ([ADR 0094](adr/0094-archiving-asks-before-it-stops-background-work.md)). How much runs is asked of Rust each time, and asked again after Continue, so an answer stops only what it said. Deleting and quitting still end it with no question.
- **Keeping the computer awake ([ADR 0111](adr/0111-keeping-the-computer-awake-while-agents-work.md)):** Settings → Agents can keep the computer, or the computer and its screen, from going to sleep by itself while an agent works: during a reply, except while it waits for the person's answer, and while a subagent, a workflow or an MCP call runs in the background, not a command. It lets go half a minute after the last agent stopped. Off by default; nothing outside Settings shows it.
- **When Claude cannot start:** the reply says why, with a code, and what to do: install Claude Code, run `claude update`, or sign in with `claude` and `/login` in a terminal. Arden Code never offers a sign-in of its own.

### 6.13 Plugins

The decisions and the options turned down are in [ADR 0053](adr/0053-plugins-through-the-agent-cli.md) and [the councils](research/plugins-and-mentions-councils.md).

- **The page:** a full page like Settings, from the sidebar row Plugins (above Settings) or the palette's Plugins command, with no default shortcut. While it is open, the sidebar shows Back, its search and its tabs: Discover, Installed and Marketplaces.
- **Discover:** every plugin the person's marketplaces offer, from `claude plugin list --json --available`, read when the page first opens in a run and after each change or Refresh, searched by name and description, the most installed first. A plugin's details show its marketplace, description, version, install count and source, and say that a plugin can run programs through its hooks and servers. When Anthropic's official marketplace is missing, Discover offers to add it.
- **Install:** For you, in every project (the default); For you, in this project; or For everyone in this project, which says it changes the project's shared `.claude/settings.json`. The two project choices take a trusted folder project, asking for trust first. A command a marketplace declares is shown in full and runs only after the person accepts it.
- **Installed:** each plugin with its scope, version, an on/off switch, Update, Uninstall and its load errors. Synced plugins can be turned off, and are removed on claude.ai; an organization's show no actions.
- **Marketplaces:** Add (GitHub `owner/repo`, a git address, a folder or a `marketplace.json` address), Update and Remove, which says how many plugins it uninstalls.
- **After a change,** running sessions reload their plugins unless that would cost the conversation's prompt cache; then they get it when their Claude Code next starts, and the result says so.
- **Not here:** skills that are not in a plugin, which the Claude Code page's Skills tab turns on and off (6.14); later, Codex's plugins, which come with its driver.

### 6.14 The Claude Code page

The decisions and the options turned down are in [ADR 0079](adr/0079-claude-codes-configuration-on-a-page-of-its-own.md) and [the research](research/configuration-dialogs.md).

- **The page:** Claude Code's own configuration, one project at a time, shaped like Plugins: a `/claude` route with a child route per tab. It opens from the sidebar row Claude Code (under Plugins), the palette's Open Claude Code page, with no default shortcut, and `/memory`, `/permissions`, `/hooks`, `/skills` and `/skill-doctor` in a Claude session, which open Memory, Permissions, Hooks and Skills on the session's project, `/skill-doctor` Skills sorted by tokens. While it is open, the sidebar shows Back, its search and its tabs: Memory, Permissions, Hooks and Skills. Under the title, the message box's project menu, with the Playground and Open folder, starts at the project of the session the person came from, else the latest session's project, else the Playground.
- **Memory:** the memory files Claude Code loads in the project, each with its kind (Managed, User, Project, Local, Auto memory), its path and the tokens it costs, and Open. The user `CLAUDE.md`, the project `CLAUDE.md` and `CLAUDE.local.md` that are not there show as Not created; a project that keeps its `CLAUDE.md` in `.claude/` shows that one instead, and a `.claude/rules/` file lists as Project, by its own path. Open opens the file in the program the system uses for it, creating it, with its folder, first when it is not there; in a project with an `AGENTS.md`, it first asks, since Claude Code stops reading `AGENTS.md` once a `CLAUDE.md` or `CLAUDE.local.md` is there. Open auto memory folder opens the folder where Claude keeps its notes for the project, created when missing. A line says edits reach a session when its Claude Code next starts, or after `/restart`. The search filters the rows by kind and path. A failure to create or open says so in a notice, `ARD-AGT-035`.
- **Tokens:** from Claude Code's `get_context_usage` (its `memoryFiles`), asked of a session's Claude Code running in the project, or else of one started there with no message (`initialize`, then `get_context_usage`) and ended, as the Playground listing does. A project not trusted starts none: it shows the person's own files, with a note that the project's own are read once it is trusted. Without Claude Code, the files show without tokens, and a line says how to install it.
- **Settings files:** Claude Code's settings files for the project, found where Claude Code finds them and read by Arden Code itself, with no Claude Code started; Hooks, Permissions and Skills read them. User: `settings.json` in the folder `CLAUDE_CONFIG_DIR` names, else in `~/.claude`. Project: the project's `.claude/settings.json`. Local: `.claude/settings.local.json`, on Linux at the root of the project's git repository (of its main checkout, in a worktree), but beside the project file on Windows, outside git, when that root is the home folder, and when the root, its `.git` or its `.claude` belongs to another user; on Linux, a local file an earlier Claude Code left beside the project file is read too, after the root's. Managed: `managed-settings.json` in `C:\Program Files\ClaudeCode\` on Windows and `/etc/claude-code/` on Linux, then each `.json` file in its `managed-settings.d`, by name, leaving out hidden ones. The Playground has only the user and managed files. A file that is not there, or is empty, holds no settings; one that does not parse, or holds no JSON object, is broken.
- **Writing a settings file:** Arden Code changes only the one list it adds to or takes from, or the one skill's value, keeping every other key and its order, and writes two-space JSON to a temporary file beside the file, renamed over it; a file that is not there is created, with its folder. A managed file is never written, nor a broken one, nor one whose `permissions`, or the list in it, or whose `skillOverrides`, is not in the shape Claude Code reads: that says why, `ARD-AGT-036`. A file that could not be written says so, `ARD-AGT-038`. Claude Code reads a changed file again by itself, and its running sessions follow it.
- **Permissions:** as Claude Code's own `/permissions`: the rules of the settings files' `permissions.allow`, `ask` and `deny` lists, under Allow, Ask and Deny, each from the user, project, local and managed files in turn, in the order its file gives, with its scope and its file's path; a rule a list has twice is listed once. An allow rule of the project file says it applies once the folder is trusted in `claude` in a terminal. **Add rule** takes the rule, its list and where it goes: For you, in this project (the local file, the default); For you, in every project (the user file); or For everyone in this project (the project file), which says it changes a file shared with the project. The Playground offers only the user file. The project and local files take a trusted folder project, asking for trust first, as Plugins' install does. A rule is `Tool` or `Tool(content)`, the content closed by the last `)` and not empty, the tool's name of letters, digits, `_`, `-`, `:` and `*` ([ADR 0081](adr/0081-a-permission-rules-tool-name-may-have-a-hyphen.md)); whether the tool exists is not checked. A malformed rule is refused with why; one already in that list and file is not added twice, and says so. **Remove** takes a rule out of its file, asking for trust first for the project and local files; a managed rule has no actions. A settings file that does not parse is listed as broken, as in Hooks, with Open file. The search filters the rules by their text, scope and path.
- **Hooks:** read only, as Claude Code's own `/hooks` is: the hooks of the settings files and of the installed plugins Claude Code loads in the project, by event, in the order of Claude Code's documentation, each with its type (Command, HTTP, MCP tool, Prompt, Agent, or the name of another), what it runs, its matcher when it has one, and where it comes from: User, Project, Local or Managed with the file's path, or the plugin's name. A hook from a settings file has Open file, which opens the file in the program the system uses for it; a failure says so in a notice, `ARD-AGT-037`. A settings file that does not parse is listed as broken, with why, `ARD-AGT-036`, and Open file, and the other files' hooks still list. A plugin's hooks are those of its `hooks/hooks.json` and of the `hooks` in its `plugin.json`. Which plugins Claude Code loads comes from `claude plugin list --json`, run in the project's folder when it is trusted, else in the Playground; when that fails, a line says the plugins' hooks aren't shown. Arden Code's own hook, for side questions, is passed to Claude Code when it starts, in no file, and is not listed. A setting that stops hooks is named above them, with which hooks it stops, its scope, its file and Open file: `disableAllHooks: true`, from the file whose value applies (the last managed file that sets it, else the first local one, then the project's, then the user's; a value that is not a boolean is none), which from managed settings stops every hook and from another file all but the managed ones and those of plugins managed settings turn on (by their `name@marketplace` in `enabledPlugins`); and `allowManagedHooksOnly: true`, read only in managed settings, which stops the same as the latter. Each hook it stops is still listed, marked Not run. A line says that to change a hook, the person opens its settings file, which Claude Code reads again by itself. The search filters the hooks by event, matcher, type, what they run and where they come from.
- **Skills:** as Claude Code's own `/skills`: the skills Claude Code lists to Claude in the project, from its `get_context_usage` (its `skills`), asked as Memory's tokens are, each with where it comes from (Personal, Project, a plugin by its name, or Built-in) and the tokens its entry in the listing costs; then what the whole listing costs on every turn, and how many skills are listed without their description because they didn't fit. Claude Code leaves a skill that is Off out of its listing, so a skill whose `skillOverrides` value is `off` or `user-invocable-only` is listed too, as Not listed, from Personal or Project by where its `SKILL.md` is, else Built-in. Each skill but a plugin's has **On**, **Name only** and **Off**, showing the value that applies: that of the last managed file that sets it, else of the first local file, then the project's, then the user's; none is On. A skill set to `user-invocable-only` in a terminal says User only: Claude doesn't see it, and the person can run it as `/name`; none of the three is chosen, and choosing one replaces it. A choice writes its value, On too, so it stands over another file's, to the local file; in the Playground, which has none, to the user file, and a line says it is for every project. Then each running Claude Code of the project gets `reload_skills`: Claude Code applies the change by itself, and the request makes sure. A skill managed settings set says Set by your organization, and its three are disabled. A plugin's skill has no switch: it says it goes with its plugin, and links to the Plugins page. A project not trusted lists no skills, since no Claude Code starts there, and a line says they are listed once it is trusted; when Claude Code could not be asked, a line says so. Without Claude Code, the tab says how to install it, as Plugins does. A settings file that does not parse is listed as broken, with Open file, and a choice that could not be written says why in a notice. The search filters the skills by name and source. `/skill-doctor` opens the tab with the skills by tokens, largest first, those not listed last; Claude Code's own also counts how often each skill is used, which nothing documented gives, so the tab shows no counts.
- **Refresh:** each tab reads again when it opens, on a project change and on window focus, Memory also after Open, Permissions after Add rule and Remove, and Skills after On, Name only or Off. No file watcher.

## 7. Visual design

### 7.1 Theme tokens

This is the maintainer's neutral OKLCH theme, as supplied and weighed by [the councils](research/ui-and-accessibility-councils.md) ([ADR 0056](adr/0056-the-stock-theme-and-a-lighter-accessibility-bar.md)), with the dark sidebar kept neutral and five tokens corrected for contrast (`--muted-foreground`, `--input` in both themes, `--ring`, `--sidebar-ring`; [ADR 0067](adr/0067-accessibility-comes-back.md)), plus three brand tokens: the logo's orange and brown, and a warm tint behind selected text. Corners are rounded from `--radius`: `sm`, `md`, `lg` and `xl` are the radius less 4px, less 2px, itself and plus 4px.

```css
:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.205 0 0);
  --primary-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.97 0 0);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.546 0 0); /* corrected from 0.556: 4.5:1 on --muted */
  --accent: oklch(0.97 0 0);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --border: oklch(0.922 0 0);
  --input: oklch(0.646 0 0); /* corrected from 0.922: control borders 3:1 */
  --ring: oklch(0.646 0 0); /* corrected from 0.708: focus outline 3:1 */
  --chart-1: oklch(0.87 0 0);
  --chart-2: oklch(0.556 0 0);
  --chart-3: oklch(0.439 0 0);
  --chart-4: oklch(0.371 0 0);
  --chart-5: oklch(0.269 0 0);
  --radius: 0.45rem;
  --sidebar: oklch(0.985 0 0);
  --sidebar-foreground: oklch(0.145 0 0);
  --sidebar-primary: oklch(0.205 0 0);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.97 0 0);
  --sidebar-accent-foreground: oklch(0.205 0 0);
  --sidebar-selected: oklch(0.92 0 0); /* the open page's row: 1.2:1 on --sidebar */
  --sidebar-selected-muted: oklch(0.5 0 0);
  --sidebar-border: oklch(0.922 0 0);
  --sidebar-ring: oklch(0.646 0 0); /* corrected from 0.708 */
  --brand: oklch(0.737 0.126 47.7); /* the logo's orange: graphics only, never text */
  --brand-wordmark: oklch(0.375 0.051 42.9); /* the logo's brown */
  --selection: oklch(0.737 0.126 47.7 / 25%); /* warm tint behind selected text */
}

.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.205 0 0);
  --popover-foreground: oklch(0.985 0 0);
  --primary: oklch(0.922 0 0);
  --primary-foreground: oklch(0.205 0 0);
  --secondary: oklch(0.269 0 0);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --accent: oklch(0.269 0 0);
  --accent-foreground: oklch(0.985 0 0);
  --destructive: oklch(0.704 0.191 22.216);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 34%); /* corrected from 15%: control borders 3:1 */
  --ring: oklch(0.556 0 0);
  --chart-1: oklch(0.87 0 0);
  --chart-2: oklch(0.556 0 0);
  --chart-3: oklch(0.439 0 0);
  --chart-4: oklch(0.371 0 0);
  --chart-5: oklch(0.269 0 0);
  --sidebar: oklch(0.205 0 0);
  --sidebar-foreground: oklch(0.985 0 0);
  --sidebar-primary: oklch(0.922 0 0); /* neutral, not shadcn's stock blue (ADR 0056) */
  --sidebar-primary-foreground: oklch(0.205 0 0);
  --sidebar-accent: oklch(0.269 0 0);
  --sidebar-accent-foreground: oklch(0.985 0 0);
  --sidebar-selected: oklch(0.285 0 0);
  --sidebar-selected-muted: oklch(0.708 0 0);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.556 0 0);
  --brand: oklch(0.737 0.126 47.7);
  --brand-wordmark: oklch(0.937 0.014 57.6); /* warm off-white, #F2E8E1 */
  --selection: oklch(0.737 0.126 47.7 / 35%);
}

.black {
  --background: oklch(0 0 0);
  --card: oklch(0 0 0);
  --popover: oklch(0 0 0);
  --secondary: oklch(0.235 0 0);
  --muted: oklch(0.235 0 0);
  --accent: oklch(0.235 0 0);
  --border: oklch(1 0 0 / 18%);
  --input: oklch(1 0 0 / 38%);
  --sidebar: oklch(0 0 0);
  --sidebar-accent: oklch(0.235 0 0);
  --sidebar-selected: oklch(0.25 0 0);
  --sidebar-border: oklch(1 0 0 / 18%);
}
```

- **The Black theme** ([ADR 0109](adr/0109-black-the-corner-radius-and-one-page-layout.md)), for OLED screens, is a layer over Dark: the page has both classes. Every surface is pure black, so borders, a little stronger than Dark's, are what parts one from the next, and an overlay's edge is drawn in the border color too. A hovered or selected row is a very dark grey. Following the system never gives it, and to the system the window is a dark one.
- **Corner radius** (ADR 0109): every corner is a part of one radius, `--radius`, so None makes each of them square. Small is 0.25rem, Default 0.45rem and Large 0.75rem. At Default, `xs`, `sm`, `md`, `lg` and `xl` are 2, 3.2, 5.2, 7.2 and 11.2 px, and at the other choices they keep those proportions, so a corner inside another still fits it. What is round by its meaning (a switch, a radio button, a status dot) stays round at every choice. A slider follows the setting: square at None, and its thumb a circle at Large ([ADR 0114](adr/0114-sliders-follow-the-corner-radius.md)). No component gives a corner in pixels: a test looks for one on every page.

- **Form controls** (inputs, selects, checkboxes, switches) use `--input`. Cards and dividers use `--border`.
- **Buttons** take shadcn's rounded shapes, with two adjustments for contrast (ADR 0067): the destructive button is outlined in red at rest and filled on hover, and the link button is underlined at rest.
- **A choice from a list** (the filters on Logs, the project to install a plugin for) opens a list that looks like a menu. Typing on the control chooses without opening it, as on the system's own ([ADR 0108](adr/0108-base-ui-under-the-components.md)).
- **Windows contrast themes** (`forced-colors: active`) switch the tokens to system colors. Borders and focus outlines stay visible, a selected item is underlined and the menu row the keyboard is on is outlined in the theme's highlight color, since fills are not available.

### 7.2 Typography

- **UI:** Inter Variable. Fallbacks: Segoe UI Variable, Segoe UI, system-ui.
- **Code:** Cascadia Code Variable, with ligatures off by default. Fallbacks: Cascadia Mono, Consolas, monospace.
- **Brand serif:** Lora appears only inside the outlined logo, so it isn't shipped with the app.
- **Loading:** all fonts are bundled through Fontsource, never loaded from the network. Each character subset loads only when those characters appear on screen.
- **Scale:** 11 / 12 / **13 (the UI default)** / 14 (message text) / 16 / 20 / 24 px. A reply's headings are at most as large as a page's title: 20, 16, 14, 14 in grey, 13 and 13 px in grey, by level (#409). Tables and the status bar use tabular numbers.

### 7.3 Color use

- **The UI stays neutral.**
- **Brand orange appears only** in the logo, the app icon, the welcome state and About, plus a subtle tint on selected text.
- **No agent colors yet.**

### 7.4 Focus, motion and density

- **Focus:** shown for keyboard focus only, as a 1px `--ring` outline with a 1px offset that follows the corners, or 1px inside a button as tall as the title bar or status bar it is in, where the window's edge would cut it off (#400). No glow, no animation. What moved the focus decides, not the web engine's `:focus-visible` guess alone: a click, or the app focusing the message box at launch, never shows a ring, and typing does not bring one in. A menu's rows never show it; their highlight marks them (#209).
- **Motion** ([ADR 0110](adr/0110-motion-where-it-says-something.md)): something moves when that shows where a thing came from or went, that a control heard the person, or that a state changed.
  - Three paces, from tokens: **answer** 100 ms (hover, press, a color that changes), **open and close** 160 ms and 120 ms (overlays, disclosures, items, pages, small marks) and **travel** 240 ms (a panel, the message box, the mark of a choice).
  - Controls answer: buttons, links and rows change color and go down 1px when pressed; a switch's thumb and the mark of the chosen option or the open tab slide; a chevron turns with what it opens; Copy becomes a check for two seconds, and Send becomes Stop where it was.
  - Menus, popovers and tooltips fade and slide 0.25rem from their anchor; dialogs fade and scale from 98%; closing is a fade, for every dialog and confirmation, and one closed while it opens turns round where it is. Nothing behind an overlay is blurred; its scrim is a flat tint. A disclosure opens to its height and closes when the person opens or closes it. Dialogs, menus, popovers, tooltips and Jump to latest rest on whole pixels. Margins center dialogs and Jump to latest because WebKitGTK blurs what a transform leaves between pixels (#437, #443).
  - The sidebar and the inspector slide in and out when the person opens or closes them, and the session view with them. A panel's width changes once, in one step, and only transforms move after it; toggled again halfway, it turns round. A drag of its edge, a change of the window's size and a panel that comes or goes with its session are not animated.
  - A page fades in and rises 4 px, as does what another tab of it shows, and it takes clicks and keys all the while; a session shows at once. The sidebar's content slides in from the right with a page's tabs, and from the left with the sessions.
  - A sidebar row moves to its new place when its session is pinned, unpinned or moved up by use; comes in when it is created or unarchived; and fades out when it is archived or deleted, or its project removed.
  - A row of a page's list (archived sessions, installed plugins, marketplaces, permission rules, skills) and of the Changes pane opens to its height when it comes and closes when it leaves, and it takes no clicks or keys from the moment it leaves; the focus goes to the row that takes its place. Searching, filtering, sorting and a refresh that changes nothing move no row, and a list shown with more than 200 rows moves none.
  - An error note opens in place and is announced at once. The percentages of the context window and the usage limits count to their new value.
  - In an open session what arrives comes in as a page does: a message and its reply, and each new item, question, approval and plan of the reply. A card that was answered folds into its line. What the session opened with is there at once, and text streams steadily (ADR 0049).
  - The message box travels from the welcome state to its place in the session started there, with the focus, the cursor and what was written since; the session asks for no message while the first one is on its way.
  - Jump to latest fades in and out, and so do the status bar's words about the open session and an update when they change.
  - Never moves: the focus outline, the highlight the arrow keys move, text as it is typed or streamed, the window buttons, a drag, the first paint, and a change of theme, zoom or corners.
  - All motion stops when Windows "Animation effects" is off or Reduce motion is on, except a spinner, which keeps turning while something is waited on. The choice that turns Reduce motion on lets its own mark slide to it first (ADR 0115).
- **Cursor:** every enabled button, link and control shows the pointer, except the window buttons (Minimize, Maximize or Restore, Close), which keep the arrow (ADR 0037).
- **Density:** compact. Menus, lists and the command palette inset their rows, so a highlighted row shows its rounded corners. The minimum pointer target is 24×24 px.

### 7.5 Icons

Lucide icons are 16 px with a 1.5 stroke in the UI, and 20 px in the title bar, at the color of the text beside them. Every icon-only button has a name, which its tooltip shows. The message box's menus use Claude's own symbol for Claude, as supplied and never recolored (a flask for the Demo agent), a folder, a brain, rising bars and a shield for the permission mode; Ultrathink is a lightbulb. Vendor artwork identifies an agent only, beside its name ([ADR 0064](adr/0064-vendor-logos-for-agent-identification.md)).

## 8. Brand

### 8.1 Logo construction

**The mark** is a 3 × 5 checkerboard of rounded cells:

```text
row 0   · ■ ·
row 1   ■ · ■
row 2   · ■ ·
row 3   ■ · ■
row 4   · ■ ·
```

| Parameter | Value (H = cell height) |
|---|---|
| Cell proportions | width : height = 1.6 : 1 |
| Outer corners | radius ≈ 0.28 H |
| Diagonal joins | cells touching at a corner are joined by a curve of radius ≈ 0.2 H |
| Open join | the top-right join, between row 0 and row 1 on the right, stays open; every other join is closed |
| Finish | flat color, no texture |

**The wordmark** is "Arden Code" in **Lora Regular**. Both words use the same ink, letter-spacing is −1%, and the text is converted to outlines.

**Lockups:** horizontal (mark + wordmark), stacked, and mark only. The app icon is the mark on a dark rounded tile, `#1C1C1C`; the tray icons and the favicon are the mark alone ([ADR 0068](adr/0068-the-app-icon-on-a-dark-tile.md)).

### 8.2 Colors

| Role | Light | Dark |
|---|---|---|
| Mark | `#EA9061` · `oklch(0.737 0.126 47.7)` | same |
| Wordmark | `#58382B` · `oklch(0.375 0.051 42.9)` | `#F2E8E1` · `oklch(0.937 0.014 57.6)` |

The mark is a graphic, not text. It contrasts 2.4:1 against white and 8.2:1 against the dark background. Never use the brand orange for text.

### 8.3 Asset pipeline

`pnpm brand:build` (package `@arden/brand`) generates every asset from code. The outputs are committed. `pnpm brand:check`, which CI runs, builds them again in a temporary folder and fails when a file differs, is missing, or is no longer built; it writes nothing.

1. **The mark** is generated from the parameters above and merged into a single clean vector shape. A pixel test compares it against the reference image and requires at least 0.95 overlap.
2. **The wordmark:** "Arden Code" set in Lora Regular (OFL) and converted to outlines with opentype.js.
3. **Lockups** are composed in every color variant and saved as SVG masters.
4. **PNGs** are rendered with resvg. At 32 px and below, the grid snaps to whole pixels so small icons stay sharp.
5. **App icons:** the master is the mark on its tile, snapped to whole pixels at 32 px and below. `pnpm brand:build` runs Tauri's icon generator on the 1024 px master for Tauri's icon set, then replaces `icon.ico` with a hand-tuned multi-size version. To run Tauri's generator by hand from the repository's root: `pnpm --filter @arden/desktop exec tauri icon <png>`.
6. **Everything else** comes from the same script: installer images, README headers, the social preview, and the React components.

### 8.4 Asset checklist

- **SVG masters:** mark, horizontal logo, stacked logo and wordmark. Each comes in color-on-light, color-on-dark, black and white.
- **App icons:** Tauri's icon set, plus a hand-tuned `icon.ico` with 16, 20, 24, 32, 40, 48, 64 and 256 px images, each the mark on its dark tile.
- **Installer images:** NSIS header (150 × 57) and sidebar (164 × 314) bitmaps.
- **Tray icons:** 16–32 px, made now and used later.
- **App components:** `<Logo />`, `<Mark />` and `<Wordmark />`, which follow the theme, plus `favicon.svg`.
- **GitHub:** a README header in light and dark, and a 1280 × 640 social preview.
- **Usage rules:** `brand/README.md` covers clear space, minimum sizes, colors and don'ts.

### 8.5 Affinity library (a sketchbook, not the source of truth)

- **What it is:** an editable Affinity 3.3 document with one artboard per asset (the small icons drawn on their own pixel grid included), color swatches and a type sample.
- **How it's built:** through Affinity's MCP server. That's enabled in Affinity under Settings → Model Context Protocol, and it listens on `http://[::1]:6767/sse` (IPv6 localhost).
- **Tools used:** `execute_script`, `render_spread` (to check the result visually) and `save_script_to_library`.
- **Saved scripts:** they go to Affinity's Scripts Library with titles starting "Arden Code:" (Window › Scripting › Scripts Library); the library has no categories. Click a script there to run it. The brand library is `brand/assets/affinity/build-brand-library.js`, written by `pnpm brand:build`.
- **File access:** Affinity's MCP can only reach the Desktop, so exports go there first and are then copied into `brand/`.
- **The rule:** changes made in Affinity are carried back into the generator's parameters. The code stays the source of truth.

## 9. Internationalization and input

- **Language:** English (US) only, in `apps/desktop/src/i18n/locales/en-US.json`, bundled with the app.
- **No hard-coded UI text:** every string goes through i18next. `i18next-cli` extracts strings, generates typed keys, and fails CI on hard-coded text.
- **Native text too:** what Rust shows outside the page (desktop notifications, file type names in file dialogs, the dialog when the web engine keeps failing) comes from the same catalog, under `native`. Only the product's name and what the system writes itself are left out ([ADR 0103](adr/0103-dates-and-numbers-apart-and-native-text-from-the-catalog.md)).
- **Pseudo-language (development builds only):** accented text about 35% longer than English. It catches cut-off labels and missed strings.
- **Formats:** dates, numbers and relative times use `Intl` with the system's regional format, which the Rust side reads.
  - Without this, the web engine would format by UI language.
  - On Linux, dates follow `LC_TIME` and numbers `LC_NUMERIC` (each after `LC_ALL`, before `LANG`); Windows has one format for both.
  - Rust only filters the tags; the UI checks each with `Intl` and falls back to English (US).
  - Users can override the format in General.
- **Layout:** the shared controls (`components/ui`) use start and end rather than left and right, and one right-to-left test checks a dialog and a menu, so right-to-left languages stay cheap to add later. Left and right remain only for centering and for side-named animations.
- **Scaling:** sizes in rem follow the zoom and the text size; sizes in pixels do not, so a virtual list multiplies its row height by the interface scale.
- **Input:** the message box handles character composition safely. The keyboard-layout rules are in §6.4.

## 10. Accessibility

These are release gates: no release ships unless they all pass ([ADR 0067](adr/0067-accessibility-comes-back.md)).

- **Standard:** WCAG 2.2 AA.

- **Keyboard:** everything works by keyboard, in a logical focus order, and F6 moves between areas.
- **Focus:** visible for the keyboard, quiet (§7.4).
- **Windows settings honored:** contrast themes (forced colors), "Animation effects: off" (only spinners keep turning), and the text-size setting.
- **Zoom:** 80% to 200% without breaking the layout.
- **Names:** every control has a name, role and state, every icon-only button has a name, and a name holds the control's visible text. The tests find controls by them.
- **Pointer targets:** at least 24×24 px.
- **Contrast:** 4.5:1 for text, and 3:1 for control borders, focus outlines, scrollbar thumbs and slider tracks. A test checks the token pairs that meet in the app (text on its surface, a border or outline on its surface), and component tests check the thumb, the track, the outline and a highlighted menu row as drawn, in both themes.
- **Screen readers:** tested with NVDA and Narrator. A streaming reply is announced politely, in whole sentences ([ADR 0027](adr/0027-long-sessions-and-announcements.md)): its Markdown is parsed to plain words, so names in code stay whole; sentences end by the rules of the app's language (a 。 or a । ends one, the dot of `main.rs` does not); the last sentence waits until something follows it, as it may go on; and the same words said twice are said twice.
- **Checks:** axe runs in the component tests, the jsx-a11y rules in the linter, and the contrast tests over the token pairs and the drawn controls. A manual checklist ([accessibility-checklist.md](accessibility-checklist.md)) runs before each release.

## 11. Performance targets

These are the product's targets, for the release build on a Windows 11 machine of the kind Arden Code is made
for. There is no installer size limit. The script the window starts with, the entry chunk, has a budget of 600 kB
of minified code, and a release ships no source maps ([ADR 0104](adr/0104-the-page-ships-what-it-uses-and-its-entry-chunk-has-a-budget.md)).

CI cannot measure on such a machine. It measures on a shared GitHub runner, which is slower and noisier, and fails
the check only past a target times a margin (2.5 on CI). So a target is what the app should do, and a gate is what
fails a pull request. [performance.md](performance.md) has the margins, which rows have a gate, and the numbers.

| Metric | Target | Measured by | Where it runs |
|---|---|---|---|
| Cold start to a usable window | ≤ 1.0 s, with no white frame | [`e2e/performance.spec.ts`](../apps/desktop/e2e/performance.spec.ts), on the release build. Nothing measures the white frame. | The Windows CI job |
| Warm start | ≤ 0.4 s | The same; the gate is on the page's share of it ([ADR 0055](adr/0055-the-warm-start-gate-is-on-the-pages-share.md)) | The Windows CI job |
| Idle memory (WebView2 included) | ≤ 200 MB | The same | The Windows CI job |
| Idle CPU | ≈ 0% (no polling timers) | The same, reported only | The Windows CI job |
| Demo agent streaming, and a side panel opening or closing | 60 fps with 10,000 messages in a session | [`src/app/longSessions.test.tsx`](../apps/desktop/src/app/longSessions.test.tsx), a component test in Chromium, not the release build | Both CI jobs, in `pnpm test` |
| Applying a settings change | < 50 ms | [`src/app/settingsChange.test.tsx`](../apps/desktop/src/app/settingsChange.test.tsx), a component test in Chromium, not the release build | Both CI jobs, in `pnpm test` |

Nothing measures the release build on Linux.

## 12. Security

- **Content Security Policy:** strict. No remote scripts, styles or fonts; everything is bundled.
- **Least privilege:** each window gets only the Tauri capabilities it needs, and Tauri's isolation pattern validates calls from the UI to Rust.
- **Untrusted output:** agent output is treated as untrusted.
  - Markdown renders without raw HTML.
  - Remote images are blocked by default.
  - Links open in the default browser, and unusual link types need confirmation.
- **Child processes:** started safely (§5.8). Arguments are never built from untrusted strings through shell wrappers.
- **Release builds:** browser shortcuts (reload, print, find) and the default context menu are disabled. Dev tools are available only in developer mode.
- **Secrets:** the foundation stores none. When the app ever does, they go into Windows Credential Manager, never into `settings.json`.
- **Supply chain** (details in §16):
  - pnpm refuses package releases younger than 2 days, and install scripts need explicit approval.
  - `cargo-deny` checks for security advisories and license problems.
  - Renovate waits 2 days before proposing updates.
  - CI builds carry provenance attestations.
- **Reporting vulnerabilities:** through GitHub's private vulnerability reporting. `SECURITY.md` arrives in M0.

## 13. Privacy

- **Nothing is collected:** no telemetry, no analytics, no crash uploads.
- **`PRIVACY.md` says it for the person,** in three parts: the files Arden Code keeps, the requests it makes itself, and what the agent programs it runs send to their vendors. It changes with this section.
- **Arden Code's own automatic network access:** only the update check to GitHub Releases, which exposes your IP address to GitHub. It can be turned off.
- **Automatic requests through installed programs:** finding the programs runs `claude auth status`, `gh auth status` and `glab auth status` after start and on Look again, which can reach the vendor or host; one Claude Code starts in the Playground at start to report its slash commands (§6.11), and reaches Anthropic as it does in a terminal; and the usage limits ask Claude Code, which asks Anthropic (below). Show usage limits turns the second off.
- **Everything else is user-initiated**, such as opening a link, or sending a message, which the agent program sends to its vendor.
- **Sessions stay on this computer,** in `sessions.db` in the local data folder, and hold the conversation: messages, replies, tool calls and their output. They are kept until the person deletes them, and a deleted session is overwritten in the file. They are never part of a diagnostics bundle. Reset Arden Code, and on Windows the uninstaller's "Also delete my settings, sessions and logs", delete them; removing a Linux package does not.
- **Logs never leave the machine.** "Export diagnostics" creates a local zip, and you decide whether to share it.
- **Redaction:** logs strip the user folder path, tokens and email addresses.
- **Usage limits:** when Arden Code asks Claude Code for the person's usage limits, Claude Code asks Anthropic with its own sign-in. Arden Code reads only the percentages and reset times, keeps them in memory, and never sees a token. Show usage limits turns this off.
- **Context window:** Claude Code answers from its own figures, with no call to Anthropic. Arden Code keeps the token counts and the breakdown's category names with the session, never the names of skills, memory files or tools.
- **Claude Code keeps its own transcripts** in its own folder. Arden Code never reads or changes Claude Code's credentials, transcripts or `~/.claude.json`, and Claude Code's standard output (the conversation) is not copied to the logs.
- **The Claude Code page** reads Claude Code's memory files and settings files, and changes them only at the person's action: it creates a memory file to open it, and writes a settings file's permission rules and skill overrides, keeping every other key (ADR 0079). Managed files are only read. Nothing on the page is kept or logged.
- **Plugins:** Arden Code changes Claude's plugins only by running Claude Code's own `claude plugin` commands, which write Claude Code's files themselves. Opening the Plugins page, installing, updating and adding a marketplace are the person's actions; Claude Code then reaches the marketplace's host, such as GitHub. Nothing runs in the background.
- **File mentions:** the `@` list reads the names of the project's files, never their contents; the agent reads a mentioned file.

## 14. Diagnostics and error handling

- **Logs:** `tracing` writes JSON lines to `%LOCALAPPDATA%\io.github.valasme.arden\logs\`.
  - One file per day, which goes on in numbered parts of at most 10 MB; a line longer than 16 KB is cut and says so. The last 14 days are kept, capped at 100 MB in all; only the part being written is never deleted.
  - Levels: error, warn, info (the default), debug and trace.
  - UI logs are sent to Rust and written to the same files.
- **Log viewer:** in Settings → Advanced, with filters for level, source and text. Rust reads the newest 5,000 entries off the main thread, from the end of the newest file back, within 32 MB, a line at a time (a damaged line or one whose time is not a time costs only itself), and counts files it could not read. The page shows 200 entries at a time, with Newer and Older, and says when it is reading, when it could not read, and when only the newest entries were read.
- **Export diagnostics:** a zip with recent logs, the redacted `settings.json`, system information (Windows build, WebView2 version, app version, commit and build date), and crash reports. It is written whole to a temporary file beside the chosen one and read back before it takes that file's place, so a failed export leaves the file that was there.
- **Report a bug:** opens a pre-filled GitHub issue with the system information. It never includes the logs.
- **Error model:**
  - The Rust `AppError` (built with thiserror) carries codes that become TypeScript types through the generated bindings.
  - Each page has an error boundary, plus global handlers for errors and unhandled promise rejections. All of them log the error and show its code.
  - A Rust panic hook writes a crash report, one file per crash; the newest 20 are kept, and only the reports the person was shown are marked as seen ([ADR 0088](adr/0088-crash-and-web-engine-recovery-say-what-happened.md)).

## 15. Testing and quality gates

| Layer | Tools |
|---|---|
| Rust unit and integration | `cargo test` (see the addendum to ADR 0019) |
| TypeScript unit | Vitest 5 (Node) |
| Components | Vitest browser mode on Chromium (the same engine family as WebView2) + Testing Library |
| UI flows with a mocked backend | The same Vitest browser mode, with the calls to Rust answered by `mockIPC` |
| End to end (the real app, Linux) | WebDriver through `tauri-driver` and `WebKitWebDriver`, under a virtual X server, with Playwright as the runner (debug builds only, [ADR 0063](adr/0063-the-linux-end-to-end-test.md)) |
| End to end (the real app) | Playwright attached to the app's WebView2 over CDP (debug builds only). Input that must take the real path goes through Windows instead: key presses for the web engine's own shortcuts, and clicks, with Playwright detached, where timing matters (clicks while CDP is attached hid a bug that real clicks hit) |
| Visual regression | Playwright screenshots of the design system page in light, dark, black, high contrast, 200% zoom, and a corner radius of none and large |
| Contracts | Bindings drift check; hard-coded-text lint; brand outputs up to date |

Every change must pass formatting, linting, type-checking and tests. Test coverage is not measured ([ADR 0083](adr/0083-test-coverage-is-not-measured.md)).

## 16. Tooling, CI and releases

- **Toolchains:** Node 24 LTS; pnpm 12, pinned through `packageManager`; Rust, pinned through `rust-toolchain.toml`.
- **pnpm settings** (in `pnpm-workspace.yaml`):
  - `minimumReleaseAge: 2880`, meaning package releases must be at least 2 days old.
  - An `allowBuilds` list of packages allowed to run install scripts.
  - Catalogs for shared versions.
- **Linting:** Oxlint in type-aware mode, with rules for TypeScript, React, React hooks, the React Compiler, imports, unicorn and Vitest.
- **Formatting:** oxfmt, which also sorts Tailwind classes.
- **Other checks:** knip (unused code) and typos (spelling).
- **Rust:** rustfmt, clippy and cargo-deny.
- **Why no ESLint:** typescript-eslint cannot type-check against TypeScript 7 until TypeScript 7.1.
- **Git hooks and commits:**
  - lefthook runs formatting and linting on staged files before each commit.
  - Commit messages follow Conventional Commits, checked by commitlint.
- **CI** (GitHub Actions, Windows x64): format → lint → type-check → unused code → hard-coded UI text → UI tests → screenshot tests → Rust tests → bindings, brand and license checks → build → end-to-end tests on the real app → performance of the release build ([performance.md](performance.md)). A `Check (Linux)` job on Ubuntu runs the same checks, but for the screenshots and the performance gates, with the Linux end-to-end test, and gates a merge as the Windows job does. A third job checks spelling, advisories and licenses. The release trial builds the installer and the Linux packages when a file that shapes a release changes.
- **Releases** (built now, switched on later):
  - release-please handles versions and the changelog.
  - tauri-action builds the installer, update signatures and `latest.json`.
  - Build provenance attestations, a winget manifest template, and the optional code-signing step.
- **Dependencies:** Renovate, batched weekly, waiting 2 days after each release.
- **Repository settings:** public; private vulnerability reporting, Dependabot alerts, secret scanning and push protection all on.

## 17. Milestones

The foundation is built in this order. Each milestone ends with green CI and a commit.

| # | Milestone | Done when |
|---|---|---|
| M0 | **Tooling:** workspaces, toolchain pins, Oxlint and oxfmt, TypeScript 7, lefthook, commitlint, CI, Renovate, `SECURITY.md` / `CONTRIBUTING.md` / `PRIVACY.md`, issue templates | An empty app builds and passes CI |
| M1 | **Brand:** the `@arden/brand` pipeline, every asset in §8.4, the pixel test, the Affinity library | `pnpm brand:build` gives identical output on every run, and the Affinity document exists |
| M2 | **Shell:** Tauri 2.12 app with the identifier and per-user installer config, security policy, capabilities, isolation, single instance, window memory, custom title bar with Snap Layouts, no-flash startup, theme and fonts, layout and routing | The window behaves like a native Windows 11 app, and the theme passes the contrast checks |
| M3 | **Rust services:** settings, logging and redaction, error codes, diagnostics bundle, crash handling, process supervisor and CLI detection, notifications, updater wiring, regional format and text scale, the `arden-code` launcher and argument forwarding | Every service has tests, and the bindings are generated |
| M4 | **Settings UI:** all seven tabs, search, instant apply, reset, shortcut rebinding | Every setting in §6.3 works and survives a restart |
| M5 | **Commands:** command registry, palette, default shortcuts, F6 areas, context menus, cheat sheet | Everything is reachable by keyboard |
| M6 | **Session view placeholder:** domain model, Demo agent, streaming pipeline, virtualized list, safe markdown, message box, welcome state | The Demo agent streams at 60 fps with 10,000 messages |
| M7 | **Quality:** design system page, Playwright end-to-end tests, performance checks, pseudo-language | Every gate in §11 and §15 is automated or on a checklist |
| M8 | **Release pipeline (switched off):** update-signing keys, release-please, tauri-action, winget template, signing hook, installer PATH option | A dry-run release produces an installer and `latest.json` |

## 18. Risks and watch list

| Risk | Mitigation |
|---|---|
| typescript-eslint can't use TypeScript 7 yet | Oxlint's type-aware rules; revisit with TypeScript 7.1 |
| tauri-specta 2 is still a release candidate | Pin the version; check for binding drift; keep the Rust–UI layer small |
| TanStack Hotkeys (alpha), oxfmt (beta) and Oxlint JS plugins (alpha) aren't at 1.0 | Wrap them behind our own registry; Prettier is the fallback formatter |
| Tauri 3 will bring breaking changes | Stay on 2.x until 3.0 is stable; keep runtime-specific code isolated |
| The Snap Layouts overlay is custom Win32 code | Isolated in `arden-windows`, with a manual test checklist; without the overlay, Maximize still works, without the picker |
| Anthropic's rules for programmatic use keep changing | Only ever launch the user's own CLI; keep [vendors.md](vendors.md) current; never handle credentials |
| Claude Code's control protocol changes | A minimum version, parsing that ignores what it does not know, recorded frames in the tests |
| Claude Code makes `--bare` the default for `-p` | Opt out in the driver; otherwise the person's sign-in stops working |
| Under `-p`, Claude Code shows no trust dialog | Arden Code asks once per project before Claude runs there (ADR 0039) |
| Unsigned installers trigger SmartScreen warnings | Acceptable during development; sign before the first public release |
| Affinity's MCP is in beta | Affinity is optional; the code pipeline is the source of truth |

## 19. References

- [Tauri 2](https://v2.tauri.app) · [Snap Layouts with custom title bars (tauri#4531)](https://github.com/tauri-apps/tauri/issues/4531)
- [shadcn/ui changelog](https://ui.shadcn.com/docs/changelog): Base UI default, chat components, typeset
- [TanStack](https://tanstack.com) · [Oxc: Oxlint and oxfmt](https://oxc.rs)
- [Codex app-server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) · [Claude Code headless mode](https://code.claude.com/docs/en/headless) · [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) · [the Claude research](research/claude-agent.md)
- [Playwright with WebView2](https://playwright.dev/docs/webview2)
- [SignPath Foundation terms](https://signpath.org/terms.html)
