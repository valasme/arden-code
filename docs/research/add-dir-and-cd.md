# More folders, or another folder, for a Claude session: research

- Date: 2026-11-30
- Question: can Arden Code give a Claude session more folders (`/add-dir`), or move it to another folder (`/cd`), on
  the pipes the driver speaks (ADR 0038)? (#217)
- Read at: Claude Code 2.1.332, run with the driver's flags (`-p --input-format stream-json --output-format
  stream-json --verbose --include-partial-messages --replay-user-messages --permission-prompt-tool stdio
  --permission-mode default`, and `--session-id` or `--resume`), plus `--model haiku`, in scratch folders A, B and C.
  Every `CLAUDE*` variable and `ANTHROPIC_BASE_URL` was removed, then only `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1`
  was set, as the driver sets it. Also read: the strings of its program, and its documentation on that day.
- Marks: [PROBE] seen in a run; [BIN] read in the program's strings; [DOCS] read in Claude Code's documentation.
- How the runs were made: [How to probe Claude Code](how-to-probe-claude-code.md). In Git Bash, set
  `MSYS_NO_PATHCONV=1`, or a message starting with `/` is turned into a path before Claude Code sees it.

## The answer in short

- **Yes, both, with documented flags and a restart of Claude Code.** [PROBE] [DOCS]
  - More folders: start with `--add-dir <folder>` for each one.
  - Another folder: start in the new folder with `--resume <id>`.
- **Neither survives a restart on its own.** Arden Code has to keep a session's added folders and pass them at every
  start. [PROBE]
- **Typed, both commands answer "/add-dir isn't available in this environment."** and the same for `/cd`. [PROBE]

## Adding folders

- **`--add-dir B`** lets Claude read B with no approval request, as in the project folder. The `init` frame lists B
  in `additional_directories`; without it the list is `[]`. [PROBE]
- **The folder is gone after `--resume` without the flag.** Reading in B asked again, with `decision_reason_type:
  "workingDir"` ("Path is outside allowed working directories"). [PROBE]
- **A folder that does not exist is skipped without a word.** With `--add-dir GONE --add-dir B`, Claude Code started,
  answered, wrote nothing to its error output, and `init` listed only B. [PROBE]
- **Answering an approval with `addDirectories` adds the folder at once,** with no restart: `updatedPermissions:
  [{"type":"addDirectories","directories":["B"],"destination":"session"}]`. A second file in B was then read with no
  request. It is lost on `--resume`, like the flag. The update type is documented in the Agent SDK's
  `PermissionUpdate`. [PROBE] [DOCS]
- **Claude Code's own suggestion is a rule, not a folder.** A read outside the folders comes with
  `permission_suggestions: [{"type":"addRules","rules":[{"toolName":"Read","ruleContent":"//c/…/B/**"}],
  "behavior":"allow","destination":"session"}]`. [PROBE]
- **Which requests say why** (2026-12-01, #248). Read, Write, Glob and Grep outside the folders carry
  `decision_reason: "Path is outside allowed working directories"` and `decision_reason_type: "workingDir"`, with no
  `blocked_path`. The Read rule names the file's folder for Read, and the `path` itself for Glob and Grep. A Write of
  `B/deep/new/n.txt`, where `new` did not exist, suggested `setMode` `acceptEdits` and `addDirectories` with
  `B\deep\new`, a folder that does not exist. Bash (`ls "B/deep"`) carried `blocked_path: "B\deep"` and no reason
  type. [PROBE]
- **An added folder brings some of its setup.** Folders added with `--add-dir` load their skills, command files,
  subagents, and the `enabledPlugins` and `extraKnownMarketplaces` keys of their settings. Folders in the
  `permissions.additionalDirectories` setting grant file access only. In a terminal, Claude Code asks for trust before
  adding a folder it does not trust (2.1.326 and later). [DOCS]
- **Network paths** such as `\\server\share` cannot be added. [DOCS]

## Moving to another folder

- **`--resume <id>` started in folder C carries on the conversation begun in A.** `init` reports `cwd` and
  `original_cwd` as C. Asked without tools, Claude quoted C as its primary working directory, and read `c.txt` by a
  relative path. [PROBE]
- **The transcript stays filed under A.** The new entries were appended to the file in A's project folder, each with
  `cwd` C. C's project folder got only a `memory` folder: Claude Code's auto memory follows the new folder. [PROBE]
- **`--resume` with an id searches every project on the machine** since 2.1.223, Arden Code's minimum. Claude Code's
  session picker, in a terminal opened in C, would not list it. [DOCS]
- **Claude Code's own `/cd`** keeps the conversation, applies the new folder's project settings, hooks, `.mcp.json`
  servers, plugins, skills and subagents, asks for trust first, keeps the folders added with `--add-dir` or `/add-dir`,
  and refiles the transcript so `--resume` from the new folder finds it. [DOCS] [BIN]
- **A restart in the new folder loads the same setup,** since Claude Code reads a folder's setup when it starts.

## What Arden Code may not use

- **`set_cwd`** (`path`, `trust_accepted`, `trusted_directory`) does `/cd` in a running Claude Code, refiling the
  transcript and naming the added folders it leaves behind. The bundled SDK client calls it `setCwd`. [BIN]
- **`add_directory`** adds a folder to a running Claude Code. [BIN]
- Neither is in the Agent SDK's documentation, whose `Query` methods change no folder. ADR 0072 rules out undocumented
  control requests. [DOCS]
