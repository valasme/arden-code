# 0092. The terminal command says why it did not open a folder

- Status: Accepted
- Date: 2026-12-11
- Adds to [0021](0021-terminal-command.md) and [0057](0057-linux-x64-as-a-second-platform.md) (issue #301).

## Context

The `arden-code` command and the app it starts dropped reasons on the way. A folder that could not
be read was reported as missing, and a terminal whose folder could not be read opened the wrong
one. A folder whose name began with `-` could not be named. On Linux the stand-alone command,
which the package does not install, would start itself again when it looked for the app, and a
name that was not Unicode made the app panic. A folder the running app could not open was dropped
without a word. A new session made for a folder opened from the terminal chose its agent before
the app had looked for Claude Code, so it always seemed missing. Version and sign-in answers were
read from what a program wrote as errors as well as its answer, and a program found on the `PATH`
counted as one this user could run when only its owner could.

## Decision

- **`--` ends the options**: what follows is the one folder to open, whatever it starts with.
- **The command says which of these went wrong**: the folder does not exist, cannot be opened (and
  why), has a name that is not Unicode, or the terminal's own folder could not be told.
- **The app refuses a name that is not Unicode** when it starts, and a running app that cannot open
  a folder handed to it writes why in its log.
- **The stand-alone command never starts itself.** On Windows it looks for the app next to its own
  folder; on Linux, where the app is the command, it starts only the app `ARDEN_CODE_APP` names.
- **A folder opened from the terminal waits for the first look for agent programs** to settle, or
  to fail, before its session's agent is chosen.
- **A program's answer is its standard output**, read only when it ended by itself and all of it
  was kept; what it wrote as errors only says why it failed.
- **On Linux a program on the `PATH` is one this user may run**, checked as the user it runs as.

## Consequences

- A refused folder has an exit code and a reason in the terminal, as before, but now the right
  reason; one the running app refuses is only in its log, without a code shown to the person.
- Opening a folder from the terminal while the app starts waits for the version checks: a few
  seconds as a rule; each check gives up after ten seconds.
