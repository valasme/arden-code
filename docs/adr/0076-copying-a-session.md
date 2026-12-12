# 0076. Copying a session

- Status: Accepted; where the copy is cut, its name and the `/fork` notice superseded by
  [0096](0096-a-copy-is-cut-at-the-last-answer-and-kept-whole.md)
- Date: 2026-11-30
- Widens the glossary's Linked session; changes the linked session of
  [0036](0036-managing-sessions.md), which left copying the turns out, and plan sections 6.11 and 6.12.

## Context

Claude Code's `/branch [name]` copies the conversation and switches into the copy; `/fork [prompt]` copies it into a
background session and stays; `/subtask <task>` starts a forked subagent that reports back into the conversation.
Claude Code runs them only in its own terminal: on 2.1.332, typed in Arden Code, each answers "isn't available in this
environment" (#219, left by [0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md)).

[The research](../research/fork-and-branch.md) found:

- `--resume <id> --fork-session --session-id <new id>` copies a conversation under an id Arden Code picks, and
  `--resume-session-at <entry>` cuts the copy at a turn. The original is untouched, and the copy keeps its entry ids.
- No flag or documented request starts a forked subagent. Claude starts one with its own `Agent` tool, may refuse, as
  the maintainer's own instructions made it refuse, and its result comes back as a turn Claude Code starts by itself,
  which the driver does not expect.

## Decision

- **A copy is a linked session** that starts with the other's turns so far. The glossary's Linked session says so; no
  new word. It is in the same project, with the same agent, added folders, model, effort and permission mode, except
  Bypass permissions, which a new session never inherits. It is not pinned. It is named as asked, else "{title}
  (copy)". It links back as any linked session does.
- **`/branch [name]` copies the open session and opens the copy.** The command **Copy to linked session**, in the
  session menu and the command palette, does the same, with no name and no shortcut until one is asked for.
- **`/fork [prompt]` copies it and stays.** With a prompt, the prompt is sent in the copy at once, as its first
  message, and its reply runs while the person stays where they are. A notice says "Copied to “{name}”.", with Open. Claude Code's instruction to make a worktree is
  not given: both sessions work in the same folder, as linked sessions already do.
- **Claude Code makes the copy at the copy's first message,** started with `--resume <original> --resume-session-at
  <the last turn's entry> --fork-session --session-id <new id>`. Nothing runs before. When Claude Code cannot find the
  original, a new conversation starts and the session says so, as a resume does.
- **When it can be done.** Claude sessions only. Not while a reply runs, while Claude waits for an answer, or while
  the session is rewound. Until Claude has answered a message, there is nothing to copy: a notice says "Nothing to
  copy yet. Send a message first." An archived session can be copied from its menu, as it can start a linked session.
- **`/subtask` waits for #220,** which shows background work. Until then, typed in full, it says Claude Code runs it
  only in its own terminal, as [0072](0072-the-rest-of-claude-codes-terminal-only-commands.md)'s explained commands
  do, and is not listed.
- **Listed in the slash menu:** `/branch` and `/fork`.

## Consequences

- The copy's first message starts a Claude Code that reads the original's transcript, so it answers like a resumed
  session, from the cache when it is warm.
- The copy's turns are its own from then on: rewinding, renaming or deleting one session leaves the other as it is.
- A forked copy and its original can edit the same files at once, as two linked sessions can.
- A copy made before the original's later turns does not see them: it stops where the original was.
- If Claude Code reports `/branch`, `/fork` or `/subtask` over the protocol, or documents a way to start a forked
  subagent, they can change.
