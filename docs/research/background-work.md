# Background work (`/tasks`, `/workflows`, `/background`, `/stop`, `/subtask`): research

- Date: 2026-12-01
- Question: which of Claude Code's background-work commands can Arden Code back with what Claude Code sends on the
  pipes the driver speaks (ADR 0038)? (#220)
- Read at: Claude Code 2.1.332, run with the driver's flags (`-p --input-format stream-json --output-format
  stream-json --verbose --include-partial-messages --replay-user-messages --permission-prompt-tool stdio
  --permission-mode acceptEdits --session-id <id>`), plus `--model haiku`, in a scratch folder. Every `CLAUDE*` and
  `ANTHROPIC*` variable was removed, a stricter cut than `HOST_VARIABLES`. Then `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1`
  was set, as the driver sets it, with `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` so the
  maintainer's own instructions did not steer Claude. Also read: Claude Code's commands, workflows and environment
  variables pages, and the Agent SDK's TypeScript reference, on that day.
- Marks: [PROBE] seen in a run; [DOCS] read in Claude Code's documentation; [BIN] read in the program's strings.
- How the runs were made: [How to probe Claude Code](how-to-probe-claude-code.md).

## The answer in short

- **`/tasks` (`/bashes`): yes.** Claude Code reports every background task on the pipes, and a documented request
  stops one. [PROBE] [DOCS]
- **`/workflows`: only as tasks.** A workflow run is a background task like the others. Its phases and agents, and
  pausing, restarting or saving it, are not on the pipes. [DOCS]
- **`/background` and `/stop`: nothing to back.** They detach and stop Claude Code's own background sessions (agent
  view). Arden Code's sessions are not those. [DOCS]
- **`/subtask`: only by asking Claude**, as [fork-and-branch.md](fork-and-branch.md) found. Its result comes back as
  a turn Claude Code starts by itself.
- **Typed, each answers "isn't available in this environment".** [PROBE]

## What Claude Code's own commands do [DOCS]

- **`/tasks`** (also `/bashes`) views and manages background work in the session, including subagents that have
  finished.
- **`/workflows`** opens the workflow progress view: each phase with its agents, and keys to pause, resume, stop an
  agent or the run, restart an agent, and save the script.
- **`/background [prompt]`** (also `/bg`) detaches the session to run as a background agent and frees the terminal;
  `claude agents` watches it.
- **`/stop`** stops the background session you are attached to; its transcript and any worktree are kept.
- **`/subtask <task>`** starts a forked subagent whose result comes back into the conversation.

## What reaches the pipes

- **Five `system` frames describe background work.** [DOCS] [PROBE]
  - `task_started`: `task_id`, `run_id`, `tool_use_id`, `description`, `task_type` (`local_bash`, `local_agent`,
    `mcp_task`, `remote_agent`; a workflow's tool output names `local_workflow`), `is_backgrounded`, and
    `subagent_type` for a subagent. A foreground command is a task too, with `is_backgrounded: false`.
  - `task_progress`: usage so far and, for a subagent, the last tool it used.
  - `task_updated`: a `patch` with the new `status` (`running`, `completed`, `failed`, `killed`) and `end_time`.
  - `task_notification`: the end, with `status` (`completed`, `failed`, `stopped`) and a one-line `summary`.
  - `background_tasks_changed`: the whole live set, each with its `task_id`, `task_type`, `description`, and
    `ambient` for work Claude Code does for itself. The docs say to replace the set with each one. Nothing is sent
    at start.
- **`stop_task` stops one task by its id.** It is the Agent SDK's documented `stopTask(taskId)`; its frame is
  `{"subtype": "stop_task", "task_id": …}` [BIN]. Sent for a running background command, Claude Code answered
  success, marked the task `killed`, sent a `stopped` notification and an empty set, and started no turn. [PROBE]
- **A background task that ends after the turn starts a turn by itself.** About 7 seconds after the turn's
  `result`: `task_updated`, `task_notification`, `background_tasks_changed`, then `assistant` frames and a `result`
  with `origin: {"kind": "task-notification", "runId": …}`. No `user` frame came first. [PROBE] [DOCS]
- **A message sent during that turn is read inside it.** Sent once the turn's first frames had come, the message was
  replayed partway through, Claude answered it, and one `result` ended both, with the task's origin. No second
  `result` came. [PROBE] The docs say a message with no `priority` is read "as soon as the tool calls it is running
  finish". [DOCS]
- **`priority: "later"` keeps them apart.** The same message, sent with it, waited: the turn Claude Code started
  ended with its own `result`, then the message got a turn and a `result` of its own, with no origin. [PROBE] [DOCS]
- **A task that ends during a reply joins the reply.** Claude Code waited for the foreground command, then replayed
  a `user` frame with the task's origin and a `<task-notification>` text, and the reply carried on to one `result`.
  [PROBE] That frame has `isReplay`, like the person's own message.
- **Stop spares background commands.** An `interrupt` during a foreground command stopped the turn; the background
  command kept running and the next message was answered. [PROBE] The program says an interrupt kills running
  background agents and workflows unless the client declares `perTaskStopAffordance` in `initialize`, which is
  undocumented. [BIN]
- **Ending Claude Code ends its background work.** Closing its input killed a running background command. [PROBE]
- **Workflows did not run here.** The `Workflow` tool was not offered to this account in `-p`; the docs say Pro
  turns workflows on in `/config`. A run's progress view is drawn by the terminal only; on the pipes it is a task.
  [PROBE] [DOCS]

## What this means for the driver

- The fix of #220's first commit sets aside a turn Claude Code starts by itself. A message sent while such a turn
  runs would be answered inside it, so its reply would never see a `result` of its own, unless the message is sent
  with `priority: "later"`.
- A notification replayed inside a reply is not the person's message: its id must not become the turn's message id,
  which a rewind uses (ADR 0071).
- A Claude Code ended after 10 minutes idle (ADR 0038) takes its background work with it.
