# 0113. The window is named after a desktop entry

- Status: Accepted
- Date: 2026-12-22
- Decides [#424](https://github.com/valasme/arden-code/issues/424). Adds to
  [0060](0060-the-linux-window-frame.md) and [0062](0062-linux-packages-and-updates.md).

## Context

A window on Wayland has no icon of its own. It has an app ID, and the desktop takes the icon and the name from the
desktop entry with that name, `<app ID>.desktop`. The app chose no app ID, so GTK made it the program's file name,
`arden-code`, and no entry had that name: the packages install `Arden Code.desktop`, as Tauri names it after the
product, the AppImage's entry is inside it, and a development build has none. KDE Plasma then drew its Wayland icon:
in the taskbar for a development build, and in Alt+Tab for every build. Plasma's taskbar found the packages' entry
through its `StartupWMClass`, which KWin does not read.

## Decision

- **The app chooses its app ID, by how it was packaged** (`app_id.rs`): a `.deb` or an `.rpm` uses `Arden Code`, the
  name of the entry it installs. Every other build uses `arden-code`.
- **A build no package installed brings its own entry**, `arden-code.desktop`, in the person's folder of desktop
  entries (`$XDG_DATA_HOME/applications`), written before the window is made and only when it is not right already. It
  starts the AppImage, or the program where it is, and its icon is `icon.png` in the app's `local` folder. It is hidden
  from the app menu (`NoDisplay`): it is there to describe the window.
- **The two names stay different.** A person's entry takes the place of an installed one with the same name, so an entry
  left by an AppImage would hide the app of a package installed later.
- **The packaging decides, not a search for an entry.** An AppImage puts its own folder in `XDG_DATA_DIRS`, so it would
  find the entry inside itself, which the desktop cannot see.
- **With `ARDEN_CODE_DATA_DIR` set, no entry is written:** the app keeps all of its files in that folder.
- **Not Tauri's `enableGTKAppId`.** It also registers the app ID on the session bus, and a second start then ends by
  itself, which a restart (ADR 0031) must not. **Not the identifier either:** GTK tells screen readers the same name, and
  `io.github.valasme.arden` is no name to read out.

## Consequences

- An entry that cannot be written is logged, and costs the icon only.
- Removing an AppImage leaves its hidden entry behind; `PRIVACY.md` lists it. A reset leaves it too, and the next start
  brings back its icon.
- A window rule for an installed package matches `Arden Code` on Wayland, no longer `arden-code`.
- The Linux end-to-end test reads the window's name and the entry with that name under X11, where GTK takes it from the
  same place. No test in CI runs a Wayland desktop; the smoke test before a release looks at the icon.
