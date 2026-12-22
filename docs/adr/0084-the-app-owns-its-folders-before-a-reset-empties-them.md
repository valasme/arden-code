# 0084. The app owns its folders before a reset empties them

- Status: Accepted
- Date: 2026-12-10
- Supersedes the parts of [0031](0031-restarts-and-reset.md) on which folders a reset removes and in what order (issue
  #283).
- When a start takes the lock, and what a start that cannot take it does, superseded by
  [0112](0112-a-start-gives-d-bus-a-limit-and-never-shares-the-folders.md).

## Context

ADR 0031 let a reset remove any folder named like one of the app's: `io.github.valasme.arden`, `config` or `local`.
With `ARDEN_CODE_DATA_DIR` pointed at a home folder, `config` and `local` were someone else's folders, and a reset
deleted them. The folder the settings were moved to on their way out, `config.removing`, was removed before the move
even when it was not the app's. Three more things went wrong:

- A second launch applied a pending reset before it handed over to the running app, so it could empty the folders of
  a start that was using them.
- When the settings and local folders were one folder (Linux with `XDG_CONFIG_HOME` and `XDG_DATA_HOME` the same),
  the reset moved the marker away with the settings and then reported a failure.
- `ARD-APP-006` said the settings were kept even when the reset had stopped after removing them.

A relative `ARDEN_CODE_DATA_DIR` also followed the folder the app was started from, so one setup could open different
folders from one start to the next.

## Decision

- **A folder is the app's when it carries the app's mark**, a file `arden-code.owner` that holds the app's identifier.
  The app marks a folder only when nothing of anyone else's can be in it: a folder named after the app, or one it makes
  or finds empty. A folder with someone else's files is used but never marked, and a reset that would reach it removes
  nothing. Asking for that reset says so at once (`ARD-APP-003`).
- **Only the start that holds the folders resets them.** Each start takes a lock on `local/arden-code.lock` before
  anything else and keeps it while it runs. A start that cannot take it, a second launch, leaves a pending reset to the
  start that holds the folders. A start that replaces another takes the lock once the old one has ended.
- **The reset resolves the folders before it removes anything**, so a link cannot lead it elsewhere, and removes a link
  rather than what it leads to.
- **The settings go aside under a name of the app's own**, `.io.github.valasme.arden.reset-<process>-<n>` next to
  them, a name nothing there has. The marker records that name before the move, so a start that stopped is finished
  by the next one, which removes that folder only when it carries the mark. A folder loses its mark last.
- **Folders that are one folder are emptied in place**, settings and all, and the marker, the lock and the mark stay.
- **An unfinished reset says whether the settings were kept**: `ARD-APP-006` before they were moved, `ARD-APP-007`
  after.
- **A relative `ARDEN_CODE_DATA_DIR` is inside the program's folder**, and an empty one counts as none.

## Consequences

- After a reset the folders hold the mark, and `local` the lock, instead of being gone.
- A portable data folder made by an earlier build, with its `config` and `local` already full, is not marked, so it
  cannot be reset from the app. Deleting those folders by hand starts it afresh.
- Leftover `config.removing` folders from earlier builds are no longer removed.
