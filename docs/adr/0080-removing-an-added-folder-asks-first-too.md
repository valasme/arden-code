# 0080. Removing an added folder asks first too

- Status: Accepted
- Date: 2026-12-05
- Supersedes the list of actions that ask first in [0077](0077-background-work.md). Changes plan section 6.12
  (background work).

## Context

ADR 0077 has an action that would start a session's Claude Code again ask first while background work runs, because
starting it again stops that work. It lists `/add-dir`, `/cd`, a rewind of the turns, `/restart`, and sending after a
change of model, effort or Bypass permissions.

Remove, in the header's "+2 folders" popover ([0074](0074-more-folders-or-another-folder-for-a-session.md)), is not on
the list, yet it applies as an add does: the session's Claude Code ends at once. Removing a folder while a dev server
ran in the background stopped the server with no question (#273).

## Decision

- **Remove asks first too.** While background work runs, Remove shows the same dialog as the other actions: "Start
  Claude Code again?", "This stops {n} background tasks.", with Continue and Cancel. Continue removes the folder, as
  0074 says. Cancel keeps it.
- **The list stays open.** The popover does not close while the dialog asks, so Cancel brings the person back to the
  folder's Remove.
- **The list of actions that ask first** is now `/add-dir`, `/cd`, Remove, a rewind of the turns, `/restart`, and
  sending after a change of model, effort or Bypass permissions. Archiving, deleting and quitting still end Claude
  Code with no question, as 0077 says.

## Consequences

- Every way to change a session's folders asks before it stops background work.
- Removing a folder while nothing runs in the background asks nothing, as before.
