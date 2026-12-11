# 0093. The installer takes off only the PATH entry it added

- Status: Accepted
- Date: 2026-12-11
- Adds to [0021](0021-terminal-command.md) (issue #299).

## Context

The uninstaller took the command's folder off the user's `PATH` in any spelling, also when the
person had put it there before installing. Two changes to the `PATH` at once could lose one of
them, a value that grew while it was read failed the change, and a `PATH` that was not Unicode text
was written back with its odd characters replaced. When the command that changes the `PATH` failed,
the installer said nothing. The installer's end-to-end tests put the `PATH` back before the
uninstaller had ended, so it could still change it afterwards, and could not put back a `PATH` that
had not existed. `--add-to-path` was taken on Linux, where it did nothing and said it had worked.

## Decision

- **The entry added is recorded**, spelled as it was added, in the installer's own registry key
  (`HKCU\Software\valasme\Arden Code`, value `TerminalCommandPathEntry`), before the `PATH` is
  written. An entry that was there already is not recorded.
- **Uninstalling takes off only the recorded entry**, spelled as recorded, for this copy's folder,
  then forgets it. An entry in another spelling stays.
- **A change to the `PATH` takes a named lock** (`Local\ArdenCode.UserPath`) and reads the value
  again just before it writes it; when it changed, the change is made again from what it holds now.
  A value that grows while it is read is read again.
- **A `PATH` that is not Unicode text is left exactly as it is**, and the command fails.
- **When the command fails the installer warns** and says how to change the `PATH` by hand; the
  install or uninstall goes on.
- **`--add-to-path` and `--remove-from-path` are refused away from Windows**, with exit code 2.
- **The end-to-end tests wait for the real uninstaller**, also after a failed install, and then put
  the `PATH` and the record back exactly, removing them when they did not exist.

## Consequences

- A copy installed before this change has no record, so uninstalling it leaves its entry on the
  `PATH`, which points at a folder that no longer exists. That harms nothing, and the person can
  take it off.
- The registry has no way to compare and write at once: a change made in the instant between the
  last read and the write can still be lost, but not by another Arden Code command.
- The user-facing description of the command, `/NOPATH` and what an update does is in the README.
