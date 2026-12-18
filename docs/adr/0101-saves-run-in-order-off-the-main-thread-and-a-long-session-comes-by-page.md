# 0101. Saves run in order off the main thread, and a long session comes by page

- Status: Accepted
- Date: 2026-12-18
- Adds to [0035](0035-saving-sessions.md), [0085](0085-only-a-damaged-sessions-file-is-set-aside.md) and
  [0087](0087-settings-changes-are-made-one-at-a-time.md), and changes
  [0027](0027-long-sessions-and-announcements.md) on how a long session is shown (issue #363).

## Context

Tauri runs a command that is not `async` on the main thread, the thread that draws the window. The session and
settings commands were such commands, so a slow write to `sessions.db` or `settings.json`, or reading the turns of a
long session the first time it opened, froze the window while it lasted.

Making them `async` would free the window but lose their order. Tauri starts each `async` command as a task of its
own, and two tasks can start in either order, while a settings change relies on running after the one sent before it
(ADR 0087), and so does a rename sent after another.

A session's turns were also read from the file while the store held its lock, so every agent that streamed into
another session waited for the read; and the page took all of a session's turns at once, however many there were.

## Decision

- **One worker for the saves.** The session and settings commands that are not `async`, and the commands that reset
  or restart the app, run on one thread of their own, the saving worker, one at a time, in the order they reach
  Rust. The main thread only hands each one over as it arrives, which keeps their order: it is the order the page
  sent them in. ADR 0087's order of settings changes stands, now on the worker.
- **An `async` command that saves** after a dialog, such as importing settings or opening a folder as a project,
  hands its saving step to the same worker and waits for it, so that step too takes its turn after the saves sent
  before it. An answer to an agent and a rewind stay off the worker: they wait for the agent, which would stop every
  save behind them, and the store's lock keeps each of their changes whole.
- **A session's turns are read from the file outside the store's lock**, through a connection that only reads. The
  store takes its lock again to keep them, unless another change read them meanwhile, in which case that reading is
  kept: every change to a session's turns reads them first, under the lock.
- **The page takes a long session by page.** Opening a session sends its latest 50 turns and says how many came
  before them. When the transcript is scrolled to its top, or a key moves past its first turn, the page asks for the
  50 before those, and keeps its place. A session read again keeps as many turns as the page had. Rewind and copying
  the transcript take every turn first.
- **A turn that cannot be read can be saved as it is** (ADR 0085). Its note offers to save the turn's row, each
  column as the file holds it, to a file the person chooses, to keep or to report. The row stays in the sessions
  file: it may be a newer version's, which reads it. A turn with no time no longer stops the session from opening.

## Consequences

- The window keeps drawing while a save waits for the disk or a long session is read.
- A save waits for the ones before it, including the reading of a long session the first time it opens.
- A command on the saving worker must not wait for another command, or the worker stops.
- Nothing that needs the main thread, such as a dialog or the window, may move to the worker.
