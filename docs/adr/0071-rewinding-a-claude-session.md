# 0071. Rewinding a Claude session

- Status: Accepted; a rewind of the files not answered in time, and when a session takes no message, superseded
  by [0099](0099-a-rewind-is-settled-before-it-is-reported.md)
- Date: 2026-11-29
- Adds `/rewind` to the slash commands Arden Code runs itself
  ([0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md)), and changes how the Claude driver starts Claude
  Code ([0038](0038-claude-through-its-own-protocol.md)).

## Context

`/rewind` is one of the commands Claude Code keeps to its terminal (#215). [The research](../research/rewind.md) found
that Claude Code's headless mode can do both halves on the pipes Arden Code speaks: `rewind_files` restores the files
its file tools changed since a user message, and `--resume-session-at` resumes the agent conversation with only the
messages up to an entry. Both need ids Arden Code does not keep yet, and file checkpoints need a variable it does not
set.

## Decision

- **Rewind** takes a Claude session back to just before one of the person's messages: its turns since (and its
  agent conversation with them), the files Claude edited since, or both, chosen each time. There is no "summarize
  from here". Claude sessions only.
- **Where:** each of the person's messages has Rewind to here… in its menu, and `/rewind` (also `/checkpoint` and
  `/undo`) opens a list of them in the style of the command palette, newest first, filterable. Both open one dialog.
- **The dialog** offers three choices: turns and files, turns only, and files only (their labels are settled with
  the UI, #232). It says what each does, from a dry run: the turns that go, and the files with their lines added and
  removed. It says only Claude's file edits are restored, not changes from commands it ran or from the person, and
  that a rewind cannot be undone. Without a checkpoint, the choices with files are disabled with the reason.
- **Where it lands:** the chosen message's turn and every later one go from the session, and the message's text comes
  back into the message box. A files-only rewind keeps the turns and says so in a notice. A rewind that touches
  files refreshes Changes ([0070](0070-changes-in-the-inspector.md)).
- **Not offered** while a reply runs or Claude waits for an answer, nor in an archived session.
- **Claude Code is started with `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING` and `--replay-user-messages`.** Each
  Claude turn keeps the id of the person's message and of its last assistant entry, in the sessions file. A turn from
  before this has none, and cannot be rewound to.
- **Files:** `rewind_files` with the message's id, first as a dry run. Paths come back absolute; Arden Code shows them
  relative to the project.
- **Turns:** the turns are dropped from the store, the session's Claude Code is ended, and its next start passes
  `--resume <id> --resume-session-at <the kept turn's last assistant entry>`, or starts a new agent conversation
  when no turn is kept.

## Consequences

- The glossary gains **Rewind**.
- Claude Code keeps file backups for every Claude session Arden Code starts.
- A dropped turn's checkpoint still exists in Claude Code; Arden Code offers only the turns it still holds.
- The build is four tickets: this record and its research (#229), the ids (#230), the rewinding in Rust (#231), and
  the UI (#232).
