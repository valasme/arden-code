# 0094. Archiving asks before it stops background work

- Status: Accepted
- Date: 2026-12-12
- Supersedes the archiving part of "Archiving, deleting, and closing Arden Code still end it" in
  [0077](0077-background-work.md), and the Undo of [0036](0036-managing-sessions.md). Changes plan sections 6.11 and
  6.12.

## Context

[0077](0077-background-work.md) asks before an action starts a session's Claude Code again, since that stops its
background work, and [0080](0080-removing-an-added-folder-asks-first-too.md) added Remove in the added folders'
popover. Archiving was left out: it ends the session's Claude Code at once, and its notice offers Undo. Undo
unarchives the session, but the work it stopped stays stopped, so it undoes less than it seems to. And since archiving
unpins a session ([0036](0036-managing-sessions.md)), so that no hidden pin comes back later, a pinned session undone
at once came back unpinned, out of Pinned.

The audit of #298 also found the question trusted what the page last heard: when no work ran there, it asked nothing,
though Rust may know of work whose news is still on its way. And a question left open while more work started stopped
more than it said.

The maintainer decided, on 2026-12-12, that archiving asks first, and that Undo puts the pin back.

## Decision

- **Archiving asks first while background work runs.** "Archive this session?", saying "This stops 2 background
  tasks.", with Archive and Cancel. Cancel leaves the session as it was. With no background work it archives at once,
  as before. The same from the session's menu, its row's menu and right click, and the command palette.
- **How much runs is asked of Rust each time**, not read from what the page last heard. After Continue, or Archive,
  it is asked again; if more started meanwhile, the question comes back with the new count, so an answer stops only
  what it said. This holds for every question of [0077](0077-background-work.md) and
  [0080](0080-removing-an-added-folder-asks-first-too.md).
- **One question at a time**, for the whole window: wherever it is asked from, such as the menus or the palette, the
  same dialog asks it. Add folder… and Move to folder… in the menus and the palette ask as `/add-dir` and `/cd` do,
  before a folder is chosen.
- **Undo puts the session back where it was.** Undo on "Session archived" unarchives it and pins it again in its
  place in Pinned, if archiving unpinned it. Rust keeps that place in memory, as long as a notice can offer Undo.
  Unarchiving later, from the Archived sessions page or the archived session, still leaves it unpinned.
- Deleting asks already, and quitting still ends background work with no question.

## Consequences

- Undo still cannot bring back stopped work: asking first is what keeps it.
- Undo is a command of its own, `undo_archive_session`, apart from Unarchive.
- Each question asks Rust first, so a message in a Claude session waits for that answer before it is sent; the
  answer is local and quick.
