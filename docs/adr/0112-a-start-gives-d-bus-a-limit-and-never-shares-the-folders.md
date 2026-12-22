# 0112. A start gives D-Bus a limit, and never shares the folders

- Status: Accepted
- Date: 2026-12-22
- Supersedes the part of [0084](0084-the-app-owns-its-folders-before-a-reset-empties-them.md) on when a start takes the
  lock on the folders, and what a start that cannot take it does (issue #419).

## Context

On Linux CI, one start of the app gave no answer for 30 seconds, with nothing in its log (issue #419). What happened
in it was never caught. Looking for it turned up three faults, each reproduced:

- **A launch could end without a word.** Tauri's single-instance plugin finds another copy by the name that copy owns
  on D-Bus. A copy that is ending owns it until its process is gone. A launch in that moment handed itself to that
  copy, ignored that nobody took it, and ended with code 0, no window and no log. On one busy core, 2 of 62 starts
  right after an end went this way. It looks exactly like the failure on CI, and is the likeliest cause of it.
- **A start could wait for D-Bus for ever.** A session bus that takes the connection and never answers held the app
  before its window and its log. GTK, Tauri's window library (twice) and the plugin each wait there, with no limit.
- **Two copies could use the same folders.** A start that could not take the lock of ADR 0084 only logged it and
  opened its window. That happened when the app was opened again right after it was closed on a slow machine, and could
  happen where the copies cannot find each other, as in two Windows sessions of one person. Two copies overwrite each
  other's settings and sessions.

## Decision

- **On Linux, the app finds the running copy itself**, in `arden-linux`, before GTK starts. The plugin has no setting
  for a limit, up to its version 2.5.5. The name, the path and the call on D-Bus stay the plugin's, so versions of the
  app on either side of this change reach each other. Windows keeps the plugin, which does not use D-Bus.
- **The session bus has 5 seconds to answer** a start's first connection. When it does not, the app starts itself again
  in the same process (`exec`), with an address of the bus where nothing is. GTK and the rest are then told at once that
  there is no bus, and go on without it. The log says why. A restart from the app tries the real bus again. The process
  is replaced rather than its environment changed, because connecting has started threads, and the environment must not
  change under them.
- **A launch is taken, or it is not over.** The running copy answers once its main thread does, so a window that hangs
  has not taken anything. If that copy is gone, the launch asks for the name again and opens. If it still runs and gives
  no answer within 10 seconds, the launch ends with a message and exit code 1.
- **No window opens without the folders.** The one copy of the app takes the lock before its window is made and before a
  reset, on both platforms. It waits up to 5 seconds for a copy that is ending. If another copy still holds the
  folders then, the start ends with a message and exit code 1.
- **Folders that cannot be locked at all**, such as on a disk without locks, are used only when D-Bus (or on Windows
  the plugin) has said that no other copy runs. The start logs it, as before.

## Consequences

- When D-Bus is silent, the window opens after 5 seconds, and that run has no notifications or anything else that needs
  D-Bus. The programs it starts, such as the agents, go without it too. A second launch cannot reach that copy: it ends
  with the message about the folders.
- The bus is checked once, at the start. A bus that answers that and goes silent within the next moments still holds
  the app: those waits are GTK's and Tauri's, which have no limit.
- One person in two Windows sessions, or with two D-Bus sessions on Linux, has one copy of the app at a time for the
  same folders, where a second window opened before.
- The messages go to the standard error output, which not everyone sees. Started from a menu, that is the desktop's log
  (`journalctl --user`) on Linux, and nowhere on Windows. The terminal command `arden-code <folder>` starts the app
  apart from the terminal (ADR 0021) and drops them.
- The end-to-end tests wait for the whole process of the app to be gone, not only its main thread, before the next one
  starts.
