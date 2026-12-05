# Privacy

**Arden Code collects nothing.** There is no telemetry, no analytics and no crash uploading.

- **Network:** the only automatic request is the update check to GitHub Releases, which shows your IP
  address to GitHub. You can turn it off in Settings → General.
- **Everything else is your action,** such as opening a link in your browser.
- **Plugins.** When you open the Plugins page, install, update or add a marketplace, Arden Code runs Claude Code's own
  plugin commands, and Claude Code reaches the marketplace's host, such as GitHub. Arden Code itself sends nothing.
- **The Claude Code page** reads Claude Code's memory files and settings files on your computer, and changes them only
  when you do: creating a memory file you open, or adding or removing a permission rule or turning a skill off. It
  never touches Claude Code's credentials.
- **Your data stays on your machine.** Settings live in `%APPDATA%\io.github.valasme.arden`, and your
  sessions and logs in `%LOCALAPPDATA%\io.github.valasme.arden`. Sessions are never part of a diagnostics
  bundle.
- **Logs never leave the machine.** Exporting diagnostics makes a local zip file, and you decide whether to share it.
  Logs strip your user folder path, tokens and email addresses.
- **Sign-in.** Claude Code and Codex sign in through their own command-line tools. Arden Code never sees
  your credentials.

Arden Code is not affiliated with Anthropic or OpenAI. What those services do with your data is governed by their own terms.
