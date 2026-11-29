# 0072. The rest of Claude Code's terminal-only commands

- Status: Accepted
- Date: 2026-11-29
- Changes the slash menu of [0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md) (`/login` and `/logout`
  leave it), and plan section 6.12.

## Context

[0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md) left 26 of the commands Claude Code keeps to its own
terminal for a decision (#222). On Claude Code 2.1.332, sent as the driver sends a message, each answers "isn't
available in this environment", and none is in the answer to `initialize`. That holds for `/advisor` too, though
Claude Code's docs say it works outside a terminal with an argument.

Claude Code's program holds control requests that would run some of them: `submit_feedback`, `remote_control`,
`get_sandbox_dialog`, `get_chrome_dialog`, `apply_flag_settings` and `update_settings`. None is documented.

Arden Code runs the person's own Claude Code with their settings unchanged ([0038](0038-claude-through-its-own-protocol.md)).
So a setting saved by a command run in `claude` in a terminal, such as `/sandbox`, `/advisor` or `/chrome`'s Enabled
by default, reaches Arden Code's sessions too, when their Claude Code next starts.

## Decision

- **No undocumented control requests.** [0038](0038-claude-through-its-own-protocol.md)'s rule stands. The one exception,
  `get_usage` ([0043](0043-usage-limits.md)), only reads; these would change what Claude Code does, and may change in any
  release without notice.
- **The slash menu lists only what does something here:** the commands Arden Code runs or opens a page for. A command
  that is only explained shows its notice when typed in full, and is not listed. `/login` and `/logout` leave the menu
  and keep their notice.
- **Run: `/restart`** (also `/update`) ends the session's Claude Code, and says it starts again, with any update, at the
  next message, which starts it with `--resume` as after 10 minutes idle. It is refused while a reply runs or Claude
  waits for an answer. With no Claude Code running, or no session, it gives the same notice. Its description says
  "Claude Code", so it is not taken for restarting Arden Code ([0031](0031-restarts-and-reset.md)).
- **Page:** `/privacy-settings`, `/rate-limit-options` and `/artifacts` open claude.ai's privacy settings, its usage
  page and the artifacts gallery, as `/upgrade` opens the plan page.
- **Explain:** a notice, "Claude Code runs {command} only in its own terminal: run claude in a terminal, then {command}
  there.", with one of two endings:
  - settings: `/sandbox`, `/advisor`, `/chrome`, `/setup-bedrock`, `/setup-vertex` and `/import` add that Arden Code's
    sessions use what it saves when their Claude Code next starts, or after `/restart`;
  - reports: `/feedback` and `/bug` add that it reports that terminal's session, not this one;
  - the rest have none: `/teleport` (also `/tp`), `/autofix-pr`, `/web-setup`, `/install-github-app`,
    `/install-slack-app` and `/remote-env`.
- **Out,** with no issue: `/desktop` (and `/app`), `/ide`, `/statusline`, `/powerup`, `/passes`, `/design-login` (the
  standalone Claude Design closes on 2026-12-14), `/voice` (it would need a microphone and speech to text, against
  "Arden Code collects nothing") and `/remote-control` (and `/rc`), which in a terminal would make that terminal's
  session reachable, not this one. Claude Code's own reply stays.
- **The aliases** Claude Code gives (`/update`, `/tp`) do what their command does, as `/rewind`'s do.
- **Bundled skills** that need a feature turned on (`/ship`, `/deep-research` and others) arrive over the protocol when
  they are available, and need nothing.

## Consequences

- Every command Claude Code keeps to its terminal now has an answer here, or an issue of its own (#217 to #221).
- The menu loses `/login` and `/logout` and gains `/restart` and three pages, so `/r` also finds `/restart` and
  `/rate-limit-options`.
- Typed, an explained command says where it works instead of "isn't available in this environment".
- If Claude Code documents a way to run one of these, or starts to report it, its answer can change.
- The advisor stays a setting made in a terminal. A session choice for it, with the documented `--advisor` flag, would
  be an issue of its own.
