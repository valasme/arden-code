# 0097. A session's name records who chose it, and counts code points

- Status: Accepted
- Date: 2026-12-12
- Adds to how a session is named, from [0036](0036-managing-sessions.md) and
  [0050](0050-claude-names-its-sessions.md): how "the person's name wins" is known, what a name's characters are, and
  what the Rename dialog shows. Changes plan section 6.11.

## Context

The audit of #342 found:

- Whether the person had named a session was read from the name itself: Claude's name was asked for and taken while
  the name was the same text its first message gave. A person who chose that same text, before or after the first
  message, had it replaced by Claude's.
- A save that failed kept saying why in the Rename dialog after the name was changed, over the name in the box.
- "1 to 100 characters" did not say what a character is. The store counts Unicode code points; the dialog's code said
  an emoji is one, which holds for most emoji but not for one drawn from several, such as a family, which is five.
- The limit was written twice, in Rust and in the UI.

## Decision

- **The file records whether the person chose a session's name** (version 13). Rename records it, and so does
  `/branch [name]` for its copy; a copy named "{title} (copy)" has what the original has. Claude's name is asked for,
  and taken, only while the person has not chosen one and the name is still the one the first message gave. A session
  saved before this version has nothing recorded, so its name alone says, as before.
- **A name's characters are Unicode code points,** counted alike by the store and the UI. Most characters and most
  emoji are one; an emoji drawn from several counts as several. Counting characters as the person sees them was turned
  down: the store would need a text segmentation library for a limit few names reach, and the two sides already
  count code points alike.
- **The Rename dialog shows the count,** "{used}/100", under the name, with the limit's message beside it once the
  name is over, which a screen reader says once, as it goes over, not at every key. A save that failed says why in an
  alert until the name is changed.
- **The limit is Rust's:** the UI reads `NAME_LENGTH` from the generated bindings.

## Consequences

- A name with an emoji drawn from several shows a count higher than the characters the person sees, and fits fewer
  of them.
- A file opened by this version is version 13, which an older Arden Code leaves as it is.
