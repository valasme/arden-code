# Copying a Claude session (`/fork`, `/branch`, `/subtask`): research

- Date: 2026-11-30
- Question: can Arden Code carry a session's conversation into another session, as Claude Code's `/fork`, `/branch`
  and `/subtask` do, on the pipes the driver speaks (ADR 0038)? (#219)
- Read at: Claude Code 2.1.332, run with the driver's flags (`-p --input-format stream-json --output-format
  stream-json --verbose --include-partial-messages --replay-user-messages --permission-prompt-tool stdio
  --permission-mode acceptEdits`, and `--session-id` or `--resume`), plus `--model haiku`, in a scratch folder. Every
  name in `HOST_VARIABLES` was removed, then only `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1` was set, as the driver
  sets it. The forked-subagent runs also set `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`
  (see below). Also read: Claude Code's commands, subagents and agent view pages on that day.
- Marks: [PROBE] seen in a run; [DOCS] read in Claude Code's documentation; [BIN] read in the program's strings.
- How the runs were made: [How to probe Claude Code](how-to-probe-claude-code.md).

## The answer in short

- **`/branch` and `/fork`: yes, with documented flags.** `--resume <id> --fork-session --session-id <new id>` copies
  the conversation under an id Arden Code picks, and `--resume-session-at <entry>` cuts the copy at a turn. The
  original is untouched. [PROBE]
- **`/subtask`: only by asking Claude, and not yet.** No flag or documented request starts a forked subagent. Claude
  starts one with its own `Agent` tool, and may refuse. Its result comes back as a turn Claude Code starts by
  itself, which Arden Code does not show yet (#220). [PROBE]
- **Typed, each answers "isn't available in this environment"**, and `initialize` lists none of them. [PROBE]

## What Claude Code's own commands do [DOCS]

- **`/branch [name]`** copies the conversation at this point and switches into the copy. The original is kept, and
  `/resume` goes back to it.
- **`/fork [prompt]`** copies the conversation into a new background session and keeps you where you are. The copy
  carries the model, permission mode, effort, added directories and permission grants. With a prompt, the copy starts
  on it at once; without one, it waits. Unless it edits in place, the copy is told to make its own git worktree
  before changing code. Sessions started with flags the copy would not inherit, such as `--tools`, cannot be forked.
- **`/subtask <task>`** starts a forked subagent: a background subagent with the whole conversation, the same system
  prompt, tools and model, so it shares the prompt cache. Only its final result comes back into the conversation, as
  a message, when it finishes.
- When agent view is turned off, `/subtask` is not available and `/fork` starts the forked subagent instead.

## Copying the conversation

- **`--resume A --fork-session --session-id B` copies A under B.** The copy knew a word set in A's first message, and
  its `result` named B as its session. A's transcript had the same checksum after the copy and after a later turn
  in it. [PROBE]
- **The copy is saved and carries on.** `--resume B` later knew A's word and the copy's own. [PROBE]
- **The copy keeps A's entry ids.** B's transcript starts with the same `user` and `assistant` uuids as A's, under
  B's session id, so a rewind inside the copy can resume at an entry taken from before the copy. [PROBE]
- **`--resume-session-at <entry>` cuts the copy.** Copied at the end of an earlier turn, under a new id, Claude knew
  only the word set before that turn, not one set after it. [PROBE]
- **It is cheap.** A one-turn question in the copy cost $0.007 to $0.009 with Haiku, mostly read from the cache.
  [PROBE]

## The forked subagent

- **The `Agent` tool takes `subagent_type: "fork"`** while fork mode is on, as it is by default since 2.1.302. [BIN]
  [DOCS]
- **Claude follows the person's instructions about it.** With the maintainer's own `CLAUDE.md`, which bans
  subagents, Claude refused twice and ran the task itself. `--setting-sources project,local` did not change that.
  With `CLAUDE.md` turned off, it forked. [PROBE]
- **Over the pipes, a fork runs in the background.** Asked to fork and not wait, Claude called `Agent` with
  `run_in_background: true`, said "STARTED", and its turn ended with a `result`. Then, with no message sent: [PROBE]
  - `system` frames `background_tasks_changed`, `task_started` (with the `tool_use_id`, the prompt and
    `subagent_type: "fork"`), `task_progress`, `task_updated` (`completed`) and `task_notification` (with a
    `summary` of the result);
  - the fork's own `assistant` and `user` frames, each with `parent_tool_use_id` set to the `Agent` call;
  - then a new turn Claude Code started by itself: an `assistant` frame saying what the fork found, and a second
    `result`. No `user` frame came before it.
- **The driver now sets such a turn aside (#220).** It counts the person's messages whose turn has not ended. A
  frame of the main conversation that comes while none waits starts a turn Claude Code started by itself; that
  turn's frames, up to its `result`, never reach a reply, and a tool it asks for is answered no. Before the fix,
  the next reply read them as its own and ended at their `result`.
