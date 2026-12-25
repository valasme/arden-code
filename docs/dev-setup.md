# Development setup (Windows 11 and Linux)

This page sets up a machine, which needs doing once, then has the commands to [build and run](#build-and-run) the
app and its [checks](#checks-and-tools). On Linux, read [Linux](#linux) for what differs.

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Windows | 11, x64 | Or Linux: see [Linux](#linux) |
| Visual Studio Build Tools | 2026 | Workload: "Desktop development with C++" |
| Rust | pinned in `rust-toolchain.toml` | Install via rustup, MSVC toolchain |
| Node.js | 24, at least the version in `.node-version` | `package.json`'s `engines` accepts `>=24.21.0 <25`; a version manager that reads `.node-version` picks the right one |
| pnpm | 12 | Pinned in `package.json` (`packageManager`) |
| Git for Windows | recent | |
| GitHub CLI | recent | Optional, used for releases and repo tasks |

WebView2 comes preinstalled on Windows 11.

## Clone to a short path

Clone to a short path such as `%USERPROFILE%\Projects\arden-code`. Deeply nested paths can
exceed Windows' 260-character limit and break some build tools.

## One-time machine setup (administrator PowerShell)

Leave Microsoft Defender's real-time scanning on: nothing here needs it off.

Enable long paths for Win32 applications:

```powershell
New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force
```

### Optional: faster Rust builds

Defender scans every file a build writes, which makes Rust builds a good deal slower. If you choose to trade that,
exclude only this clone's `target` folder, which holds nothing but what the build writes:

```powershell
Add-MpPreference -ExclusionPath "$env:USERPROFILE\Projects\arden-code\target"
```

Never exclude the Cargo home (`%USERPROFILE%\.cargo`), which holds the crates downloaded from crates.io and the
tools Cargo installs, nor `node_modules` or the pnpm store: Defender should keep scanning what is downloaded. With
the exclusion, `pnpm test:perf` may measure a faster start than a person's machine gives, as Defender no longer looks
at the app's own files ([performance.md](performance.md)). To see what is excluded, and to undo it:

```powershell
(Get-MpPreference).ExclusionPath
Remove-MpPreference -ExclusionPath "$env:USERPROFILE\Projects\arden-code\target"
```

## Repository-local Git settings (run after cloning)

```powershell
git config core.longpaths true
git config core.autocrlf false
```

Line endings are enforced by `.gitattributes` (LF everywhere, CRLF for `.cmd` and `.bat`).
Commit with your GitHub noreply address if you don't want your email in public history:

```powershell
git config user.email "<id>+<username>@users.noreply.github.com"
```

## Build and run

Install dependencies once, then use the root scripts:

```powershell
pnpm install
pnpm dev          # the app with hot reload
pnpm build        # release build without an installer
pnpm check        # the fast checks: format, lint, types, tests and more (see below)
pnpm bindings     # regenerate apps/desktop/src/ipc/bindings.ts after changing a Rust command
```

The Tauri CLI rejects `CI=1`. If your shell sets it, you need do nothing: `pnpm dev`, `pnpm build` and
`pnpm build:debug` pass the Tauri CLI `CI=true` instead (`scripts/ci-flag.ts`). Playwright reads `CI` too: `true`
means to it what `1` did, so a shell with `CI` set runs the end-to-end tests with the retry and the early stop that CI
has. Run `Remove-Item Env:CI` to run them as on a bare machine.

In `pnpm dev`, the `arden-code.exe` that `tauri dev` runs is a restarter: it shows no window, runs the app as its
child, and runs it again when the app restarts itself (a reset, or a setting that needs it). So the dev server
keeps serving the new start, and `pnpm dev` ends when you close the app (ADR 0031). Task Manager shows two
`arden-code.exe` processes for it.

## Checks and tools

`pnpm check` runs, in this order: the formatting check (`pnpm format:check`), the linter (`pnpm lint`), the type
check (`pnpm typecheck`), unused code and dependencies (`pnpm knip`), hard-coded UI text (`pnpm i18n:lint`),
spelling (`pnpm typos`, which needs `typos-cli`, installed as below), the brand files (`pnpm brand:check`), the list of open-source licenses (`pnpm licenses:check`), the UI tests
(`pnpm test`; component tests run in a real Chromium, install it once with
`pnpm --filter @arden/desktop exec playwright install chromium-headless-shell`), then Rust's formatting check, its
linter and its tests (`pnpm format:rust:check`, `pnpm lint:rust`, `pnpm test:rust`). The Rust tests include the
bindings check: they fail when `apps/desktop/src/ipc/bindings.ts` is not what `pnpm bindings` writes.

The open-source licenses on the About page are generated. `pnpm licenses:build` lists the packages the app ships
(the interface's production dependencies, and the crates of both platforms) in `licenses.gen.json`, and the
license, copying and notice files each package ships, word for word and each text once, in `notices.gen.json`, both
in `apps/desktop/src/features/settings`. Run it after changing a dependency; `pnpm licenses:check` fails when either
file is out of date. It lists the packages with the pnpm that `package.json` pins (`packageManager`), as another
version lists them differently, and stops when the pnpm on `PATH` is another one. Corepack runs the pinned one:

```sh
corepack pnpm licenses:build
```

CI runs `pnpm check`'s steps on Windows and on Linux, and these as well, which take longer or need more tools:

| Check | Command | Windows | Linux |
|---|---|---|---|
| The app builds | `pnpm build` | Yes | Yes |
| End-to-end tests against the real app | `pnpm test:e2e` on Windows, `pnpm test:e2e:linux` on Linux | Yes | Yes |
| Design system screenshots and interaction tests | `pnpm test:visual` | Yes | The interaction tests: the screenshots' baselines are Windows' |
| Performance gates on the release build | `pnpm test:perf` | Yes | No: the targets are Windows' |
| The release build behaves like an app, not like a browser: its keys, menus and developer tools. It is built again with the `debug-endpoint` feature, which opens the debugging endpoint the tests attach to | `pnpm build:release-tests`, then `pnpm test:e2e:release` | Yes | No: it drives WebView2 |
| Security advisories and licenses of the Rust crates | `pnpm deny` | Once, on Linux | |
| Security advisories of the JavaScript packages, with dated exceptions in `js-advisories.json` | `pnpm advisories:js` | Once, on Linux | |
| Spelling | `pnpm typos` | Once, on Linux | |
| The pull request's `## Review` section is ticked | | Once, on Linux | |

The last three run in their own jobs, whatever the platform. `pnpm deny` and `pnpm typos` need tools installed
with Cargo:

```powershell
cargo install cargo-deny typos-cli --locked
pnpm deny     # security advisories and licenses
pnpm typos    # spelling
```

`pnpm test:e2e` builds a debug app and drives it through WebView2 with Playwright. On Linux, `pnpm test:e2e:linux`
drives it through WebDriver (see [Linux](#linux)).

A new or changed end-to-end test runs ten times before it is merged (CLAUDE.md). Locally, add `--repeat-each 10`
to either command. On CI, start the CI workflow by hand on the branch with how many times to run each test:
`gh workflow run CI --ref <branch> -f repeat-each=10`. It runs the end-to-end tests on Windows and on Linux that many
times (about 12 minutes a time on Windows), and the design system tests as many times on each.

`pnpm check:dev-restart` runs `pnpm dev` through a restart and a reset, and checks that it keeps serving the app, and
ends when the app is closed. It runs on Windows only. CI cannot run it; run it after changing how the app restarts.
It builds the app in `target\dev-check` (a few minutes the first time), on a dev server port of its own, so your
own `pnpm dev` can keep running; Arden Code itself must be closed. It ends only the processes it started. On Linux,
`cargo test -p arden-desktop restart` checks what a restart hands the new start and the restarter's loop, which
`pnpm test:rust` runs too.

`pnpm test:perf` builds the release app and measures start-up time, idle memory and CPU, and how long a
settings change takes, against the plan's targets: see [performance.md](performance.md).

`pnpm test:visual` runs screenshot and interaction tests of the design system page
(`/dev/design-system`, development builds only). After an intended visual change, update the baselines with
`pnpm test:visual:update` and look at the new images before committing them. A shot passes within 1% of its
pixels, so rewrite the baselines of the tests the change touches with `--update-snapshots=all`: see
[visual/README.md](../apps/desktop/visual/README.md).

Tests do not follow the regional format of the machine that runs them. Component tests run in a browser set to
English (US) (`vite.config.ts`), and the end-to-end tests give the app a stand-in for Windows' settings
(`e2e/standIn.ts`) unless a test names its own, so a Greek or German machine sees what CI sees.

## Linux

Linux x64 is the second platform (ADR 0057). It is meant for any current desktop, Wayland or X11; the desktops it
has been checked on, and the smoke test before a release, are in [linux-desktops.md](linux-desktops.md). On Ubuntu or Debian,
install the system libraries Tauri builds against (WebKitGTK 4.1 version 2.42 or newer), then Rust (rustup), Node.js (the version in `.node-version`) and pnpm as above:

```sh
sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libxdo-dev libssl-dev build-essential
```

The root scripts work the same. A few things differ:

- **Files** follow the XDG base directories (ADR 0059): settings in `~/.config/io.github.valasme.arden`, and
  sessions, logs and crash reports in `~/.local/share/io.github.valasme.arden`.
- **The terminal command** is the app itself: `target/debug/arden-code .` opens this folder in the running copy.
- **The Rust tests** start a D-Bus daemon of their own, so they need the `dbus-daemon` program. Most systems have
  it; where they do not, it is in the package of that name.
- **The end-to-end test** drives the real window through WebDriver (ADR 0063). Install WebKitGTK's driver and
  Tauri's, then run it; without a desktop, wrap it in a virtual X server:

  ```sh
  sudo apt-get install webkitgtk-webdriver xvfb x11-utils xdotool # webkit2gtk-driver before Ubuntu 26.04
  cargo install tauri-driver --version 2.1.0 --locked
  pnpm test:e2e:linux                                    # on a desktop
  xvfb-run dbus-run-session -- pnpm test:e2e:linux       # without one
  ```

- **Packages:** `pnpm --filter @arden/desktop exec tauri build` makes a `.deb`, an `.rpm` and an AppImage in
  `target/release/bundle` (ADR 0062). Signing the update needs `TAURI_SIGNING_PRIVATE_KEY`; a throwaway key from
  `tauri signer generate` does for a try.
- The screenshot tests, the performance gates and the installer test are Windows' own.

## Keeping test data separate

Set `ARDEN_CODE_DATA_DIR` to a folder and Arden Code keeps all its own files (settings, window position, sessions,
logs, crash reports and the web engine's cache) inside it, in `config` and `local`, instead of in the folders a real
install uses (`%APPDATA%` and `%LOCALAPPDATA%` on Windows, `~/.config` and `~/.local/share` on Linux).

- **It is read once, by the process it is set for.** Set it in the terminal that starts the app, not for your whole
  account, or your everyday copy uses it too:

  ```powershell
  $env:ARDEN_CODE_DATA_DIR = "$env:TEMP\arden-try"; pnpm dev
  ```

  ```sh
  ARDEN_CODE_DATA_DIR=/tmp/arden-try pnpm dev
  ```

- **A relative folder** is inside the folder the program is in, whatever folder it was started from; an empty value
  is ignored. Point it at a new or empty folder: a reset removes only folders the app made or found empty (ADR 0084).
- **It covers Arden Code's files only.** The programs Arden Code starts keep theirs: Claude Code still uses its own
  configuration folder (`~/.claude`, or `%USERPROFILE%\.claude`), its sign-in and its transcripts, and the Claude
  Code page reads and changes that folder.
- **The end-to-end tests** set it for each launch, so they never touch your Arden Code data. They never start your
  Claude Code either: they take the folders that hold `claude` and `codex` off the app's `PATH`, and a test that needs
  Claude puts a stand-in first, `claude-stand-in`, built with the app into `target/debug` (ADR
  0038). It answers as Claude Code does, with made-up replies, and never talks to Anthropic.
- **To try the real Claude Code without touching your own profile,** give it a profile of its own too: set
  `CLAUDE_CONFIG_DIR` to a new folder in the same terminal, start Arden Code from there, and sign in to that profile
  with `claude` and `/login` in that terminal. Arden Code passes the variable on to Claude Code, and its Claude Code
  page reads that folder.

Only one Arden Code can run at a time, so close your own copy before running `pnpm test:e2e`.

## Logs and crash reports

Arden Code writes JSON-lines logs, one file per day (UTC), to `%LOCALAPPDATA%\io.github.valasme.arden\logs`
(`~/.local/share/io.github.valasme.arden/logs` on Linux).
It keeps 14 days and at most 100 MB. Every line is redacted before it is written: your user folder, email
addresses and secrets such as API keys and tokens are replaced. Messages from the UI land in the same files.

- **More detail:** set `ARDEN_LOG=debug` (or `trace`, or any `tracing` filter) before starting the app. It stands over the Log level setting for the whole run, even when the setting changes.
- **Crash reports:** a Rust panic writes `crash-<date>-<time>-<pid>.json` to the `crashes` folder beside `logs`.
- **Try it:** in a debug build (`pnpm build:debug`) or `pnpm dev`, open `/dev/errors` to make each kind of failure happen on purpose.

## Settings

Settings live in `%APPDATA%\io.github.valasme.arden\settings.json` (`~/.config/io.github.valasme.arden/settings.json`
on Linux), next to a generated `settings.schema.json` (add
`"$schema": "./settings.schema.json"`, which the app writes for you, and editors autocomplete the file). You can edit the
file by hand while the app runs: changes apply at once. If the file cannot be read, Arden Code keeps it as
`settings.invalid-<date>.json`, uses the defaults, and shows a notice with the code `ARD-SET-002`. The file being
replaced by each save is kept as `settings.backup.json`.

Every change to the file's shape needs a new version in `crates/arden-settings/src/settings.rs`, a migration in
`migrate.rs`, and a test.
