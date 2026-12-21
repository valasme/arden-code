# 0107. The app always draws its title bar

- Status: Accepted
- Date: 2026-12-21
- Supersedes the fallback in [0009](0009-custom-title-bar-and-snap-layouts.md) and in
  [0060](0060-the-linux-window-frame.md), the Windows title bar as a live switch in
  [0024](0024-areas-context-menus-and-browser-features.md), and what [0033](0033-layout-controls-in-the-title-bar.md)
  and [0034](0034-the-logo-and-the-window-menu.md) say of the bar with the title bar of Windows.

## Context

Settings → Advanced had "Use the system title bar", off by default. It gave the window the system's own
frame, in case the title bar the app draws did not behave on someone's setup.

- The maintainer has tested the app's title bar on more than 50 Linux distributions, and it works on all of
  them, so no known setup needs the fallback.
- With the setting on, the window had two bars: the system's, and under it the app's, which stayed for back,
  forward, search and the layout controls.
- It cost a second form of the title bar on each platform, to build, test and check by hand.

## Decision

- **The title bar the app draws is the only one**, on Windows and on Linux. The setting is removed, and nothing
  replaces it.
- **The window is made without the system's frame** (`decorations` in `tauri.conf.json`), and nothing changes that
  while the app runs. A contract test holds it.
- **`settings.json` becomes version 3.** The step from version 2 takes `advanced.nativeTitleBar` out. Without it
  the key would stay in every file, because a key the app does not know is kept as one the person added.

## Consequences

- Someone who had the setting on gets the app's title bar at the next start, with no notice.
- An Arden Code from before this decision does not read a version 3 file: it leaves the file as it is and starts
  with the defaults (`ARD-SET-007`, [0086](0086-settings-json-is-kept-before-anything-replaces-it.md)).
- If the Snap Layouts overlay cannot be made, Maximize still works without the picker, as before
  ([0009](0009-custom-title-bar-and-snap-layouts.md)). There is no system title bar to go back to.
- A desktop where the app's title bar misbehaves is now a bug to fix in the title bar.
