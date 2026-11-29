# Rewinding a Claude session: research

- Date: 2026-11-29
- Question: can Arden Code take a Claude session back to one of the person's messages, its files and its
  conversation, on the pipes the driver speaks (ADR 0038)? (#229, for #215)
- Read at: Claude Code 2.1.332, run with the driver's own headless flags (`-p --input-format stream-json
  --output-format stream-json --verbose --permission-prompt-tool stdio`, Haiku to keep it cheap) in scratch folders,
  with the driver's host variables removed as `launch.rs` removes them; and the strings of its program.
- Marks: [PROBE] seen in a run; [BIN] read in the program's strings.
- How the runs were made, and why the first one misled: [How to probe Claude Code](how-to-probe-claude-code.md).

## The answer in short

- **Yes, both halves work as the help text says.** [PROBE]
  - Files: the `rewind_files` control request restores the files Claude's own file tools changed since a user
    message, with a dry run first.
  - Conversation: `--resume <id> --resume-session-at <entry id>` resumes with only the messages up to that entry. A
    later plain `--resume <id>` continues from where that one went, not from the turns dropped.
- **Arden Code has to start Claude Code with `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING`** for files to be rewindable,
  and messages sent before it was set have no checkpoint, even once a later start sets it. [PROBE]
- **Changes from commands are not restored.** A file written by Bash stayed as it was. [PROBE]

## The ids Arden Code needs

- **`--replay-user-messages`** (which needs stream-json in and out) sends each user message back as a `user` frame
  with `"isReplay": true` and its `uuid`: the id `rewind_files` takes. [PROBE]
- **Every assistant frame has a `uuid`**, and so do the `user` frames that carry tool results and the `result`
  frame. The entry to resume at is a kept turn's last assistant entry: resuming at it kept that turn whole. [PROBE]
  The `result` frame's `uuid` was not tried as a resume point.

## `rewind_files`

- **Request:** `{"type":"control_request","request_id":…,"request":{"subtype":"rewind_files","user_message_id":…,
  "dry_run":true}}`, `dry_run` optional. [BIN] [PROBE]
- **Dry run answer:** `{"canRewind":true,"filesChanged":["C:\\…\\a.txt"],"insertions":1,"deletions":1}`. Paths are
  absolute. A file the turn created counts as `deletions: 1, insertions: 0` when rewound to before that turn. [PROBE]
- **Real answer:** `{"canRewind":true,"skippedLinks":0}`. The files were back as they were before the message. [PROBE]
- **Refusals**, as `canRewind: false` with an `error`: [PROBE] [BIN]
  - `File rewinding is not enabled.`: the process was started without the variable.
  - `No file checkpoint found for this message.`: the message was sent by a process without it.
  - `rewindFiles: no turn received yet` [BIN only].
- **Checkpoints outlive the process.** A resumed process rewound files to a message an earlier process had made a
  checkpoint for. [PROBE]
- **A dropped turn's message still has its checkpoint.** After resuming before it, `rewind_files` on its id answered
  `canRewind: true` with no files. Arden Code should only offer the turns it still holds. [PROBE]

## What gates checkpoints

In the program, file history is off when a setting says `fileCheckpointingEnabled: false` or
`CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING` is set. For a non-interactive (SDK or `-p`) process it is on only with
`CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING`; for the terminal it follows the setting, on by default. [BIN] A first run
here inherited the variable from the Claude Code session it ran in, and wrongly looked as if it were on by default;
with the host's variables removed, it is off. [PROBE]

## The runs

1. New session with the variable: "create a.txt with one" (Write), then "change it to two" (Edit) and
   `echo bash > b.txt` (Bash). Dry run to the second message: `a.txt`, +1 −1. Real rewind: `a.txt` is `one` again,
   `b.txt` still `bash`.
2. `--resume <id> --resume-session-at <the first turn's last assistant entry>`: asked to list the messages sent,
   Claude named the first and the question itself, not the second. Then "reply with just: branch".
3. Plain `--resume <id>`: Claude listed the first message, the list question, "branch" and the new question; the
   dropped turn was gone.
4. New session without the variable, one Write: dry run answered `File rewinding is not enabled.` Resumed with the
   variable, after a new turn: `No file checkpoint found for this message.`
