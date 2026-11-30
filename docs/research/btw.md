# A side question in a Claude session (`/btw`): research

- Date: 2026-11-30
- Question: can Arden Code ask Claude a side question about a session, which stays out of the session's conversation,
  on the pipes the driver speaks (ADR 0038)? (#218)
- Read at: Claude Code 2.1.332, run with the driver's flags (`-p --input-format stream-json --output-format
  stream-json --verbose --include-partial-messages --replay-user-messages --permission-prompt-tool stdio
  --permission-mode acceptEdits`, and `--session-id` or `--resume`), plus `--model haiku`, in a scratch folder. Every
  name in `HOST_VARIABLES` was removed, then only `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1` was set, as the driver
  sets it. Also read: Claude Code's documentation and the Agent SDK for Python on that day.
- Marks: [PROBE] seen in a run; [DOCS] read in Claude Code's documentation; [SDK] read in the Agent SDK's source.
- How the runs were made: [How to probe Claude Code](how-to-probe-claude-code.md).

## The answer in short

- **Yes, with documented flags and a second, short-lived Claude Code.** Start it with the session's own flags, plus
  `--resume <id> --fork-session --no-session-persistence`, and register a `PreToolUse` hook in `initialize` that
  denies every tool. Send the question as its one message. [PROBE]
- **The session is untouched.** Its transcript stayed byte for byte the same, and no other transcript was written.
  [PROBE]
- **It is cheap while the prompt cache is warm,** as long as the side question sends what the session sends: the same
  model, tools and system prompt. [PROBE]
- **Typed, `/btw` answers "isn't available in this environment"**, and `initialize` does not list it (#214). [PROBE]

## What Claude Code's own `/btw` does [DOCS]

From "Side questions with /btw" in Claude Code's interactive mode page:

- It answers from what is already in the conversation: messages, replies and the tool results Claude gathered.
- The question and the answer never enter the conversation's history. The terminal shows them in an overlay that
  Space, Enter or Escape closes.
- It works while Claude is replying, and does not interrupt the reply. It does not see the reply being written.
- No tools: Claude cannot read files, run commands or search. If it writes tool calls as text anyway, the answer ends
  with a note that nothing ran.
- One answer, no follow-up turns. Another `/btw` asks again.
- A later side question sees the earlier ones: Claude Code replays the newest 20 exchanges with each one, until they
  are cleared. The terminal keeps them in memory only, and lists the five newest dimmed above the answer.
- `/btw` with no question opens the overlay again on the latest answer.
- Keys in the overlay: `c` copies the answer as Markdown, `x` clears the earlier exchanges, `f` forks the question and
  answer into a background subagent, and Shift+Left and Shift+Right step through earlier answers.
- Low cost while the conversation's prompt cache is warm.

## Forking the conversation

- **`--resume <id> --fork-session --no-session-persistence` carries the conversation into a new session id and saves
  nothing.** The side question knew a word set in the session's first message. The session's transcript had the same
  checksum after each side question, and the project's transcript folder held only the session's own file. [PROBE]
- **`--resume-session-at <entry>` works with it,** so a rewound session's side question sees only the turns the
  session kept. Asked about a later message's colour, Claude said it had been given none. [PROBE]
- **It works while the session is replying.** With the session in a tool call, a side question saw the message of the
  turn under way, answered in one turn, and the session's reply finished as usual. [PROBE]
- **All flags are in `claude --help`:** `--fork-session` ("When resuming, create a new session ID"),
  `--no-session-persistence` ("only works with --print"), `--tools`, `--max-turns`. [PROBE]

## Blocking tools

- **`--max-turns 1` does not stop a tool.** Asked to create a file, Claude created it, then Claude Code stopped with
  `error_max_turns`. [PROBE]
- **`--tools ""` removes the built-in tools but not MCP tools,** and with ToolSearch gone, every MCP tool loads at
  once. Claude used a claude.ai connector. The changed tool list missed the cache: 275,785 tokens written to it, $0.30,
  on a session of one short turn. [PROBE]
- **A `PreToolUse` hook registered in `initialize` blocks every tool, read-only ones too.** The request was
  `{"subtype":"initialize","hooks":{"PreToolUse":[{"matcher":null,"hookCallbackIds":["block-all"]}]}}`. Each tool
  came back as a `hook_callback` request, answered with `{"hookSpecificOutput":{"hookEventName":"PreToolUse",
  "permissionDecision":"deny","permissionDecisionReason":"…"}}`. Asked to read one file and write another, Claude
  tried `Read` and `Write`, both were denied, no file was written, and Claude said a hook had blocked them. [PROBE]
- **This is how the Agent SDK sends its `hooks` option:** a `matcher` and its `hookCallbackIds` under `hooks` in
  `initialize`, and a `hook_callback` request with the `callback_id`, answered with the hook's output. [SDK]
- **A line ahead of the question keeps Claude from trying.** With "This is a side question; answer only from the
  conversation so far, without tools." ahead of it, Claude answered in one turn, with no tool call. Without it, Claude
  tried the tools first, and answered on the third turn. [PROBE]

## Cost

On a session of two short turns, with `--model haiku`: [PROBE]

| Side question | Cache read | Cache written | Cost |
| :- | -: | -: | -: |
| `--tools ""`, a different tool list | 275,690 | 275,785 | $0.30 |
| The session's own flags, a tool ran | 44,893 | 3,241 | $0.008 |
| The session's own flags and the hook, two tools denied | 93,032 | 12,098 | $0.011 |
| The same, with the line ahead of the question | — | — | $0.008 |

An appended system prompt would change what the cache holds after the tools, so the instruction goes in the message.
