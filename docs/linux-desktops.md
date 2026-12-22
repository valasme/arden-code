# Linux desktops

Which Linux desktops Arden Code has been checked on, which it is meant for, and the smoke test that checks one
before a release (ADR 0057).

## Checked

The maintainer has run Arden Code on these desktops and sessions:

| Desktop | Session |
|---|---|
| Hyprland | Wayland |
| GNOME | Wayland |
| KDE Plasma | Wayland |
| A desktop on X11 | X11 |

CI runs the end-to-end test on GitHub's Ubuntu runner, under a virtual X server with no desktop (ADR 0063). Nothing
checks a desktop automatically.

## Meant for

Arden Code is meant to work on any current x64 desktop session, Wayland or X11, with WebKitGTK 4.1 and a system at
least as new as Ubuntu 22.04, which the packages are built on (ADR 0062). It names no distribution and no desktop.
That is what it aims at, not a list of what has been checked: a desktop not in the table above may still find a
problem, and a report of one is welcome.

## The Wayland smoke test

Run it before each release, on the release pull request's AppImage, in a Wayland session: on Omarchy (Hyprland), as
ADR 0057 has it. Add a row to the record below. Write down first what it runs on:

```sh
echo "$XDG_SESSION_TYPE"                 # wayland
hyprctl version | head -1                # or the compositor's own version command
pkg-config --modversion webkit2gtk-4.1   # or the package manager's version of WebKitGTK 4.1
```

Then check, in order:

1. The AppImage starts, with no blank or white window, and its window has one title bar, the app's, and
   Arden Code's icon in the desktop's taskbar or dock and in its window switcher, where it has them.
2. The window moves, resizes, maximizes and closes like the desktop's other windows.
3. Open a folder as a project with the folder dialog.
4. Run a Claude session: send a message, see the reply stream, and stop one while it runs.
5. Copy a reply's code and paste it in another program; open a link in a reply in the browser.
6. Open Settings, change the theme and the text size, and see the window follow.
7. Set Settings → Agents → Keep awake while agents work to Computer, send a message, and see the desktop list Arden
   Code as keeping the computer awake while Claude replies: on Hyprland `systemd-inhibit --list` does (ADR 0111).
8. Close Arden Code, and see in the process list that no `claude` it started is left running.

## Record

| Date | Arden Code | Compositor | Session | WebKitGTK | Result |
|---|---|---|---|---|---|
| 2026-12-19 | Development build of `main` | Hyprland 0.57.2 (Omarchy) | Wayland | 2.54.3 | Works, as the maintainer checked it |
