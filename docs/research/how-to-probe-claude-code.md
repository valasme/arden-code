# How to probe Claude Code

Read this before a spike that runs `claude` to see what it does. A probe must see what the driver sees.
Otherwise it answers for the wrong Claude Code.

## Why

The first rewind probe ([rewind.md](rewind.md)) said file checkpoints were on by default. They were not: the probe
inherited `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING` from the Claude Code session it was run from. The rerun, with
the driver's own environment, gave the true answer. A variable set in the session that runs the probe is invisible
in the result, and it changes the result.

## How

- **Start `claude` with the driver's environment, not yours.** Take away every name in `HOST_VARIABLES`
  (`crates/arden-agents/src/claude/launch.rs`), the variables that tie a process to a Claude Code session above
  it. Then set only what the driver sets (`SET_VARIABLES` in the same file). To see what else your shell holds,
  list the names, never the values, which can hold keys and tokens:

  ```powershell
  (Get-ChildItem Env:).Name | Where-Object { $_ -like "CLAUDE*" -or $_ -like "ANTHROPIC*" -or $_ -like "DISABLE_*" }
  ```

- **Use the driver's flags.** Copy them from `arguments()` in the same file: `-p --input-format stream-json
  --output-format stream-json --verbose --include-partial-messages --replay-user-messages --permission-prompt-tool
  stdio --permission-mode <mode>`, and `--session-id` or `--resume`. A probe with other flags tests another program.
- **Run it in a scratch folder** you can throw away, with the cheapest model (`--model haiku`). Not under
  `%TEMP%\claude`, Claude Code's own temporary folder, where the desktop app's scratchpad lives: Claude Code loads no
  memory file from there ([configuration-dialogs.md](configuration-dialogs.md)).
- **Inside a Claude Code session, more variables are set** than `HOST_VARIABLES` names, such as `CLAUDE_CODE_SIMPLE`.
  Arden Code started from the Start menu has none of them: take away every `CLAUDE*`, `ANTHROPIC*`, `DISABLE_*` and
  `MCP_*` variable that is not the user's or the machine's own.
- **To keep your own files out of a probe,** point `CLAUDE_CONFIG_DIR` at a scratch configuration folder, and keep the
  scratch project outside your home folder: walking up from the project, Claude Code also loads
  `<home>\.claude\CLAUDE.md`, as a project file.
- **When a result looks like a default, rerun it with one variable changed at a time.** Say in the write-up which
  variables were set, and which flags were used.
- **Mark where a fact came from**, as the other notes do: `[PROBE]` for a run, `[BIN]` for the program's strings.
