# 0077. Background work

- Status: Accepted; archiving superseded by [0094](0094-archiving-asks-before-it-stops-background-work.md)
- Date: 2026-12-01
- Widens the glossary's Turn and adds Background work; changes the slash commands of
  [0072](0072-the-rest-of-claude-codes-terminal-only-commands.md) and [0076](0076-copying-a-session.md) (`/subtask`), the
  idle end of [0038](0038-claude-through-its-own-protocol.md), and plan sections 5.8 and 6.12.

## Context

Claude can leave work running in the background: a command, a subagent, a workflow. Claude Code's `/tasks`
(`/bashes`) and `/workflows` show it, `/background` and `/stop` detach and stop Claude Code's own background
sessions, and `/subtask` starts a forked subagent. Typed in Arden Code, each answers "isn't available in this
environment" (#220).

[The research](../research/background-work.md) found, on Claude Code 2.1.332:

- Five documented `system` frames report every background task, and the Agent SDK's documented `stopTask(taskId)`,
  the `stop_task` request, stops one.
- When background work ends after a turn, Claude Code starts a turn by itself, with no message, ending in a `result`
  whose `origin` is `task-notification`. The driver took that turn as the next reply's (fixed first in #220).
- A message sent while such a turn runs is answered inside it, with one `result` for both. Sent with the documented
  `priority: "later"`, it waits and gets a turn of its own.
- Work that ends during a reply joins the reply as a replayed `user` frame with that origin.
- Stop (`interrupt`) spares background commands but, the program says, kills background subagents and workflows
  unless the client declares an undocumented capability.
- Ending Claude Code ends its background work.
- A workflow's phases and agents, and pausing, restarting or saving it, are drawn by the terminal only. On the pipes
  a workflow is a task.

## Decision

- **A turn Claude Code starts by itself is a turn of the session.** The glossary's Turn says so. Its top shows
  "Background work finished" with the summary of each task that finished; an empty `result`, which Claude Code sends
  for each task it answers together with a later one, shows nothing. It is a reply in every way: it streams, the
  sidebar shows a reply running, Stop stops it, and its approval requests and questions wait for the person and
  notify as any reply's do. It cannot be rewound to, as it has no message to go back before.
- **Every message is sent with `priority: "later"`,** so that one sent during such a turn waits for it and gets its
  own turn. A replayed frame with a task-notification origin never becomes a turn's message id.
- **Background work** is listed in a popover from a quiet button on the line under the message box, beside the
  figures: "2 in the background". It lists the live work Claude Code reports, without foreground commands or Claude
  Code's ambient tasks, each with its description, its kind, how long it has run, and Stop (`stop_task`); and under
  "Finished", what ended, with its summary and how it ended. It is kept in memory and starts empty when the session's
  Claude Code starts again. The button shows while there is something to list. Claude sessions only.
- **Slash commands:** `/tasks` (also `/bashes`) and `/workflows` open the popover, and are listed; a workflow is one
  of its rows. `/subtask <task>` is listed: Claude is sent "Start a forked subagent in the background (the Agent tool
  with `subagent_type: "fork"` and `run_in_background: true`) to do this task, and don't wait for it: {task}", and
  the transcript shows `/subtask {task}` as typed. Claude may refuse, in its own words. `/background` (also `/bg`)
  and `/stop` join 0072's Out list: Claude Code's own reply stays.
- **A Claude Code with live background work is never idle,** so the 10-minute idle end does not kill it. Archiving,
  deleting, and closing Arden Code still end it.
- **An action that would start Claude Code again asks first while background work runs:** `/add-dir`, `/cd`, a
  rewind of the turns, `/restart`, and sending after a change of model, effort or Bypass permissions. A dialog says
  "This stops {n} background tasks." with Continue and Cancel.
- **Stop stops background subagents and workflows too.** The undocumented capability that would spare them is not
  declared, by 0072's rule. The Stop button's tooltip says so; background commands keep running, and each has its own
  Stop in the popover.

## Consequences

- Claude's words about finished work are on screen, so the next reply never refers to something the person did not
  see.
- A message sent while Claude Code works on finished background work waits a few seconds longer.
- A workflow can be watched only as one row; its phase view stays in the terminal.
- Changing the model or effort mid-work costs a dialog. Applying them without a new Claude Code, with the documented
  `setModel()` and `applyFlagSettings()`, would spare the work: an issue of its own.
- `/subtask` depends on Claude following the instruction. If Claude Code documents a way to start a forked subagent,
  it can change.
