# Privacy

**Arden Code collects nothing.** There is no telemetry, no analytics and no crash uploading.

This page says three things apart: the files Arden Code keeps on your computer, the network requests Arden Code
makes itself, and what the agent programs it starts, such as Claude Code, send to their vendors.

## Files on your computer

| What | Windows | Linux |
|---|---|---|
| Settings (`settings.json`) and the window's place | `%APPDATA%\io.github.valasme.arden` | `~/.config/io.github.valasme.arden` |
| Sessions (`sessions.db`), logs, crash reports and caches | `%LOCALAPPDATA%\io.github.valasme.arden` | `~/.local/share/io.github.valasme.arden` |
| The AppImage's desktop entry, which gives its window the icon | | `~/.local/share/applications/arden-code.desktop` |

On Linux, `$XDG_CONFIG_HOME` and `$XDG_DATA_HOME` take the place of `~/.config` and `~/.local/share` when they are
set.

- **Sessions hold your conversations.** `sessions.db` keeps every message you sent and every reply, with the agent's
  tool calls and their output, which can include the contents of your files, commands and anything they printed.
  Treat it as you would the project itself. It is not encrypted, it never leaves your computer, and it is never part
  of a diagnostics bundle.
- **Sessions are kept until you delete them.** Archiving a session keeps it. Deleting a session or a project takes it
  out of the file, and what it held is overwritten there, not only marked as free.
- **Logs** are kept for 14 days, and 100 MB in all. They strip your user folder path, tokens and email addresses, and
  never hold the conversation.
- **Crash reports:** the newest 20 are kept.
- **To delete everything,** use Settings → Advanced → Reset Arden Code. On Windows, the uninstaller also offers
  "Also delete my settings, sessions and logs". On Linux, removing the package leaves the folders above, and deleting the
  AppImage leaves its desktop entry too: delete them yourself.
- **Claude Code keeps its own transcripts** of each session, in its own folder (`~/.claude`, or `%USERPROFILE%\.claude` on Windows). Arden Code never reads,
  changes or deletes them; Claude Code's own settings decide how long they are kept.

## Requests Arden Code makes

- **The update check,** to GitHub Releases, 10 seconds after start and then every 6 hours. It shows your IP address to GitHub. You
  can turn it off in Settings → General.
- **Nothing else is automatic.** Opening a link in your browser or reporting a bug happens only when you do it.

## What the agent programs send

Arden Code runs the agent programs installed on your computer. What they send is between you and their vendor, under
your own agreement with it; Arden Code adds nothing to it and never sees your credentials.

- **Finding the programs,** automatically. After start and on Look again, Arden Code runs `claude --version`,
  `claude auth status` and `codex --version` to see which agents are installed and whether Claude Code is signed in.
  It looks for Git, GitHub's `gh` and GitLab's `glab` the same way, and runs `gh auth status` and `glab auth status`
  to see whether they are signed in, which can check your sign-in with GitHub or GitLab. What they answer about your
  accounts is kept out of the logs.
- **Claude Code at start,** automatically. When Claude Code is installed, Arden Code starts one in the Playground,
  with no message, to learn its slash commands before a session needs them. Claude Code starts as it does in a
  terminal, and reaches Anthropic as it does there.
- **Sessions.** What you send in a Claude session goes to Claude Code, which sends it to Anthropic with its own
  sign-in, as it does in a terminal.
- **Usage limits,** automatically. To show your 5-hour and weekly limits, Arden Code asks Claude Code at start, when a
  Claude reply ends, on Look again, and when you come back to the window and the figures are more than 5 minutes old,
  never more than once a minute. Claude Code asks Anthropic with its own sign-in. Arden Code keeps only the
  percentages and reset times, in memory. Turn off **Show usage limits** in Settings → Agents, and it asks no more.
- **Plugins.** When you open the Plugins page, install, update or add a marketplace, Arden Code runs Claude Code's own
  plugin commands, and Claude Code reaches the marketplace's host, such as GitHub.
- **The Claude Code page** reads Claude Code's memory files and settings files on your computer, and changes them only
  when you do: creating a memory file you open, or adding or removing a permission rule or turning a skill off. It
  never touches Claude Code's credentials.
- **Sign-in.** Claude Code and Codex sign in through their own command-line tools. Arden Code never sees, stores or
  passes on your credentials or tokens.

Arden Code is not affiliated with Anthropic or OpenAI. What those services do with your data is governed by their own
terms.
