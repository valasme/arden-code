# 0085. Only a damaged sessions file is set aside

- Status: Accepted
- Date: 2026-12-10
- Supersedes the part of [0035](0035-saving-sessions.md) on a sessions file that cannot be read (issue #284).

## Context

ADR 0035 set aside any sessions file that could not be read and started with an empty one. A file made by a newer
Arden Code, or one another program had locked for a moment, was set aside too, and the newer version then found its
sessions gone. The file was moved first and its log of changes (`-wal`) after, so a move that stopped part way split
them. A turn that could not be read made the whole session unreadable. And a lost or broken count of ids let new
sessions take the ids of saved ones and write over them.

## Decision

- **Only a file SQLite finds damaged is set aside**, into a folder of its own, `sessions.invalid-<date>`, with its
  `-wal` and `-shm`: all of them or none. A move that stops part way puts back what it moved, and when even that fails
  the notice says where each file is (`ARD-AGT-004`).
- **A file made by a newer Arden Code is left as it is.** Sessions are kept in memory, and the notice says to update
  (`ARD-AGT-039`). A file that cannot be opened or holds a value this version does not understand is also left as it
  is, with `ARD-AGT-003`.
- **A turn that cannot be read stands as a failed turn** with the person's message, when it can be read, and a note
  that names the turn (`ARD-AGT-040`). The other turns are read, and the turn's row is left as it is.
- **The count of ids is checked against the file**: the next id is past every id and place the file holds, whatever
  the count says. A new session is inserted, never written over a saved one, and a turn is never written over a turn
  of another session.

## Consequences

- A newer file keeps the sessions it holds for the version that made it; this version saves nothing until it is
  updated or the file is moved away.
- There is no way yet to export or repair an unreadable turn from the app; its row stays in the file for that.
