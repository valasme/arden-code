# 0100. A side question is numbered, and ends with its session

- Status: Accepted
- Date: 2026-12-12
- Supersedes, in [0075](0075-side-questions.md), how a side question is stopped, how many earlier ones it carries, and
  what Clear earlier forgets. Fixes #311.

## Context

[0075](0075-side-questions.md) answers each side question in a second Claude Code, one at a time per session. The
audit of #311 found that it did not hold together at its edges:

- Asking started a thread that took the question later. A question closed in that moment, or a newer one asked, could
  still be sent, and the threads could take two questions in the wrong order. Stop stopped whatever the session was
  answering, so a late Stop could end the newer one.
- A question stopped while its Claude Code started was still sent once it was ready.
- Archiving or deleting the session left its side question running, and a question asked as it was archived was taken.
- An error after asking was only logged: the overlay said "Claude is answering…" for good.
- All earlier side questions went to Rust, and only Rust cut them to 20, of any length.
- Clear earlier kept only the one shown: it forgot the newer ones, and with them the one still being answered, whose
  Claude Code went on unseen.
- An answer that came back empty still said Claude was answering; a refusal that came late moved the overlay to
  another question; a deleted session's side questions stayed in memory.

## Decision

- **Rust numbers a side question as it takes it,** before any thread starts: the session must exist, not be archived,
  and have something to ask about. A newer number takes the place of an older one, which stops. The command answers the
  number; the thread that answers it first checks the number is still the session's, and sends nothing if not.
- **Stop names the number.** Stopping an older one leaves a newer one alone. The overlay stops by number; closed before
  Rust has said the number, it stops the question once Rust says it.
- **A stopped question is never sent:** not before its Claude Code starts, nor while it starts, which the driver checks
  every 50 ms, nor after.
- **Archiving, deleting, and removing the project stop the session's side question.** One ended this way fails in the
  overlay with what happened, as does one whose session went before its thread started. Every other end of a question
  the person has not dropped sends Finished or Failed.
- **At most 20 earlier ones, and at most 64 KiB of them.** The overlay sends only the newest 20 answered; Rust sends the
  newest that fit both limits and leaves older ones out.
- **Clear earlier forgets what comes before the one shown,** and keeps it and every newer one, the one still being
  answered too. The focus stays in the overlay.
- **The overlay keeps its place.** A refusal or answer that comes for a question no longer kept changes nothing; a
  dropped question moves the overlay only when it is the one shown.
- **An empty answer says "Claude gave no answer."**, on screen and aloud.
- **Deleting a session, or removing its project, forgets its side questions** in the window too.
- **Closing the overlay from inside it gives the focus back to the message box.**

## Consequences

- The `ask_side_question` command answers a number and `stop_side_question` takes it.
- A side question asked as its session is archived is refused with "This session is archived", as a message would be.
- Very long earlier answers no longer all reach Claude: the oldest are left out first.
