# 0069. Slash commands Claude Code keeps to its terminal

- Status: Accepted
- Date: 2026-11-28
- Changes the four commands Arden Code runs itself in [0042](0042-slash-commands-and-exact-models.md), and plan
  section 6.12.

## Context

The maintainer found slash commands missing (#214). Arden Code lists every command Claude Code reports in its
answer to `initialize` and its `commands_changed` frames: on Claude Code 2.1.332, 56, the newest ones included
(`/goal`, `/recap`, `/insights`, `/autocompact`). The missing ones are those Claude Code does not report at all,
because only its own terminal runs them: its commands reference lists 75 more. Typed in Arden Code, they answer
"isn't available in this environment".

## Decision

- **Arden Code runs thirteen of them itself,** each with what it already has, and lists them after Claude Code's
  own, unless Claude Code reports the same name or alias:
  - `/plan [task]`: Plan mode, then the task is sent as the message, if there is one;
  - `/plugin`: the Plugins page; `/resume`: the command palette, which lists the sessions; `/help`: the shortcut
    cheat sheet; `/status`, `/keybindings` and `/theme`: Settings › Agents, Keyboard and Appearance;
  - `/login` and `/logout`: a notice to run them in `claude` in a terminal, as Arden Code never signs in itself
    ([0039](0039-working-with-claude.md));
  - `/copy [N]`: the latest reply, or the Nth latest, to the clipboard; `/export`: the conversation as text to the
    clipboard (Claude Code's own also writes a file, which a typed path would make risky);
  - `/release-notes` and `/upgrade`: Claude Code's changelog and claude.ai's plan page, in the browser.
- **Their optional arguments do not hold up Enter:** `/plan` and `/copy` alone are sent.
- **Removed or terminal-bound ones stay out:** `/vim`, `/pr-comments`, `/ultraplan`, `/tui`, `/scroll-speed`,
  `/terminal-setup`, `/exit`, `/mobile`, `/stickers` and `/radio`.
- **The rest need features of their own,** each with an issue: `/rewind` (#215), `/diff` (#216), `/add-dir` and
  `/cd` (#217), `/btw` (#218), `/fork`, `/branch` and `/subtask` (#219), background work (#220), Claude Code's
  configuration dialogs (#221), and a decision on the others (#222).

## Consequences

- A command Claude Code starts to report itself takes the place of Arden Code's, in the list; typed, Arden Code
  still runs its own.
- The list grows by thirteen, so a few letters match more: `/c` also finds `/copy`.
