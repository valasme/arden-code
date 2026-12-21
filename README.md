<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/assets/github/readme-header-dark.png">
    <img src="brand/assets/github/readme-header-light.png" alt="Arden Code" width="640">
  </picture>
</h1>

<p align="center">A desktop cockpit for Claude Code, on Windows and Linux.</p>

> **Status: pre-alpha, work in progress.** There is nothing to install yet.

## What works today

| Agent | Windows 11 x64 | Linux x64 |
|---|---|---|
| **Claude**, through your own Claude Code | Yes | Yes |
| **Codex** | Planned: Settings → Agents finds it, but it cannot run a session yet | Planned, the same |
| **Demo**, built in | Yes: a local preview of what a reply can show, which does no real work | Yes |

- **Windows:** Windows 11 (build 22000 or later), x64.
- **Linux:** checked on Hyprland, GNOME and KDE Plasma on Wayland, and on an X11 session. It is meant for any current
  x64 desktop, Wayland or X11, but only those have been checked. See [Linux desktops](docs/linux-desktops.md).
- **Projects:** a folder you open, or the Playground, a folder Arden Code makes for trying an agent out.

## Where it is going

Arden Code is a desktop app for running and supervising coding agents from one place: Claude Code now, and Codex
next. The goals:

- **Keyboard-first:** a command palette, rebindable shortcuts, and full keyboard navigation.
- **Accessible:** WCAG 2.2 AA, tested with NVDA and Narrator, and it follows Windows contrast themes.
- **Private:** no telemetry. Arden Code's own only automatic request is the update check; [PRIVACY.md](PRIVACY.md)
  lists what the agent programs it runs send to their vendors.
- **Hands off your credentials:** Claude Code and Codex sign in through their own CLIs.
  Arden Code never reads, stores or forwards your tokens.
- **Native to its platform:** Snap Layouts, regional formats, text scaling and keyboard conventions on
  Windows 11; the desktop's frame, locale and text size on Linux.

See [the plan](docs/PLAN.md).

## Tech

Tauri 2 (Rust) · React 19 · TypeScript 7 · TanStack Router and Query · shadcn/ui (Base UI) · Tailwind CSS 4

## Requirements (planned)

- Windows 11, x64, or Linux x64 (`.deb`, `.rpm` or AppImage; see [Linux desktops](docs/linux-desktops.md))
- Claude Code, installed and signed in

## The `arden-code` terminal command

`arden-code .` opens the folder a terminal is in; `arden-code --help` lists the rest.

- **Windows:** the installer asks whether to put the command on your user `PATH` (ticked by default).
  A silent install (`/S`) puts it there without asking unless you add `/NOPATH`. An update leaves
  your `PATH` as it is. Uninstalling takes off only the entry the installer added, and a warning
  says so when the `PATH` could not be changed. Terminals that were already open need a restart.
- **Linux:** the `.deb` and `.rpm` packages put `arden-code` on the `PATH`.

## Development

Setup, build and test instructions are in [docs/dev-setup.md](docs/dev-setup.md). See also [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md).

Design decisions are recorded in [docs/adr](docs/adr/README.md).

## License

[MIT](LICENSE) © 2026 Dimitris Valasellis. Bundled fonts keep their own licenses (SIL Open Font License 1.1).

Arden Code is an independent project. It is not affiliated with, endorsed by, or sponsored by
Anthropic or OpenAI. Claude, Claude Code, Codex and OpenAI are trademarks of their respective owners.
