# 0075. Side questions

- Status: Accepted; how a side question is stopped, how many earlier ones it carries, and what Clear earlier forgets
  superseded by [0100](0100-a-side-question-is-numbered-and-ends-with-its-session.md)
- Date: 2026-11-30
- Adds the glossary's Side question; changes plan section 6.12.

## Context

`/btw <question>` asks Claude a side question about a session: Claude answers from what the conversation already holds,
with no tools, and the question and answer never enter the conversation. Claude Code runs it only in its own terminal:
on 2.1.332, typed in Arden Code, it answers "isn't available in this environment" (#218, left by
[0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md)).

[The research](../research/btw.md) found:

- `--resume <id> --fork-session --no-session-persistence` carries the conversation into a Claude Code that saves
  nothing: the session's transcript stays byte for byte the same. It works while the session is replying, and with
  `--resume-session-at` after a rewind.
- `--max-turns 1` does not stop a tool from running, and `--tools ""` leaves MCP tools and misses the prompt cache: a
  side question of a short session cost $0.30 instead of about $0.01.
- A `PreToolUse` hook registered in `initialize`, as the Agent SDK registers its `hooks` option, denies every tool,
  read-only ones too, and keeps the tool list, and with it the cache.

## Decision

- **A second, short-lived Claude Code for each side question.** It starts with the session's own flags (model, effort,
  permission mode, added folders, and the rewind point), in the project folder, plus `--resume <id> --fork-session
  --no-session-persistence`. Its `initialize` registers one `PreToolUse` hook, which Arden Code answers with deny,
  every time. A `can_use_tool` request is denied too. It ends when its answer does.
- **No undocumented control request.** [0072](0072-the-rest-of-claude-codes-terminal-only-commands.md)'s rule stands:
  the hook goes in the `initialize` request the driver already sends, in the SDK's own `hooks` field.
- **The question goes in the message,** after a line: "This is a side question; answer only from the conversation so
  far, without tools." No appended system prompt, which would miss the cache.
- **Earlier side questions are replayed.** Arden Code keeps a session's side questions and answers in memory while it
  runs, and sends the newest 20 ahead of the new one, as Claude Code does. Clear earlier forgets all but the one
  shown. They are never saved.
- **The answer shows in an overlay** over the session view, above the message box. It streams as Markdown under its
  question, with Copy, Clear earlier, Close, and Previous and Next through the earlier ones. Escape closes it. Nothing
  goes in the transcript.
- **One at a time.** A new side question stops the one still running in that session. Closing the overlay while the
  answer streams stops it, and drops it. `/btw` with no question opens the overlay on the latest answer; with none, a
  notice says so.
- **When it can be asked.** Claude sessions only, while a reply runs and while Claude waits for an answer: it changes
  nothing. An archived session has no message box, so none is asked there. A rewound session's side question sees the
  turns it kept. Until Claude has answered a message, there is nothing to ask about: a notice says "Ask a side question
  once Claude has answered a message."
- **When it fails,** the overlay says why, as a reply would: install Claude Code, update it, sign in, or wait for a
  usage limit.
- **Listed in the slash menu.** No command palette or session menu entry.
- **Not here:** forking the answer into a subagent with tools, which Claude Code's `f` does, waits for #219. Thinking
  is not shown.

## Consequences

- Each side question starts a Claude Code, so its answer begins a few seconds later than a reply would.
- It runs the person's `SessionStart` and `Stop` hooks, and loads the project's MCP servers again.
- It counts toward the usage limits as a reply does; while the cache is warm, little beyond the answer.
- Side questions are gone when Arden Code ends, as they are when Claude Code's terminal ends.
- If Claude Code reports `/btw` over the protocol, or documents a control request for it, the second Claude Code can
  go.
