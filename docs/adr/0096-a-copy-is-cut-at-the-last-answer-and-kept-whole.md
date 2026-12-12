# 0096. A copy is cut at the last answer, and kept whole

- Status: Accepted
- Date: 2026-12-12
- Supersedes, of [0076](0076-copying-a-session.md), where Claude Code cuts the copy ("the last turn's entry"), the
  copy's name when no name is asked for, and the notice of `/fork [prompt]`. Changes plan section 6.12.

## Context

[0076](0076-copying-a-session.md) cuts the agent's copy of the conversation at the original's last turn, made at the
copy's first message, so that a copy "stops where the original was". The audit of #293 found it does not always:

- A last turn stopped before Claude answered keeps no entry to cut at. The copy was then made of the whole
  conversation at its first message, with whatever the original had said since.
- A copy that could not be written in full left a session with no turns in the list and in the file.
- "{title} (copy)" could be longer than the 100 characters a name may have, so the copy's name could not be saved
  again by Rename, and `/branch [name]` took a name Rename refuses.
- The prompt of `/fork [prompt]` was lost when it could not be sent, after the copy was made.

## Decision

- **The copy is cut at the last answer Claude gave in the conversation the original carries on.** A turn stopped
  before Claude answered is passed over, so the copy stops at the answer before it, which is where the original is
  for Claude. The copy still shows the stopped turn. An answer given in an earlier conversation, before Claude Code
  started a new one, is not used. With no such answer, there is nothing to copy yet, as before Claude has answered a
  message.
- **A copy is saved whole or not at all,** with its turns, and listed only then.
- **A copy is named as a rename names a session:** trimmed, 1 to 100 characters. `/branch` with a name Rename refuses
  says so with Rename's error and keeps the command. With no name, "{title} (copy)" is cut short with "…" before
  " (copy)" when it would be longer, a whole character at a time as the person sees characters.
- **A `/fork` prompt that is not sent waits in the copy's message box.** The error says why, and the notice says
  "Copied to “{name}”. Your message was not sent: it waits in that session's message box.", with Open.

## Consequences

- A copy made after a stopped message does not hold that message for Claude, as the original does not hold an answer
  to it. Sent again in the copy, it reaches Claude.
- A session whose answers were all given before Arden Code kept the entries a rewind needs cannot be copied: there is
  nothing to cut at, as there is nothing to rewind to.
