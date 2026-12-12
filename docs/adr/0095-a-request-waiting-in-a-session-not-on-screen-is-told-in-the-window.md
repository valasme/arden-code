# 0095. A request waiting in a session not on screen is told in the window

- Status: Accepted
- Date: 2026-12-12
- Supersedes, of "While Claude waits" in [0039](0039-working-with-claude.md), that only a window not in front is told
  of a request that starts waiting. Changes plan section 6.

## Context

[0039](0039-working-with-claude.md) sends a desktop notification when an agent starts waiting for the person's answer
and Arden Code's window is not in front. In front, the request is announced and its card shows, but only in the
session on screen. A request that starts waiting in another session, such as one whose reply runs while the person
reads a second, says so only with the dot on its sidebar row, which is hidden when the sidebar is collapsed or its
group is. The audit of #328 found such requests can go unnoticed, and the reply waits as long.

The maintainer decided, on 2026-12-12, to tell it in the window, with a way to go there.

## Decision

- **A notice in the window.** When an agent starts waiting for an answer, an approval request, questions or a plan,
  in a session that is not on screen, and Arden Code's window is in front, a notice says "Claude is waiting for your
  answer in “Fix the build”." with Show, which opens that session. It comes for replies the person started and for
  turns Claude Code started by itself alike, and once for each request, one notice at a time for each session.
  Opening the session, by Show or otherwise, takes its notice away.
- **The desktop notification stays** for a window not in front, as [0039](0039-working-with-claude.md) has it, for
  any session.
- **Nothing more for the session on screen**: its card is announced and the status bar says the agent waits.
- The sidebar row's dot stays.

## Consequences

- The page decides whether to show the notice, as it knows which session is on screen; Rust decides about the desktop
  notification, as it always did. The two never both come for one request in one moment, as one needs the window in
  front and the other needs it not to be.
- A notice comes and goes like any other: a request missed in it is still marked on its row.
