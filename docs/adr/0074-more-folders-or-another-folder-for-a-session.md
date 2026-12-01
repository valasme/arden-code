# 0074. More folders, or another folder, for a session

- Status: Accepted; its "Not here" line is superseded by [0078](0078-allow-and-add-the-folder.md)
- Date: 2026-11-30
- Changes the glossary's Session (one project at a time) and adds Added folder; changes plan sections 6.11 and 6.12.

## Context

`/add-dir` gives a Claude Code session another folder to read and edit; `/cd` moves it to another folder, keeping the
conversation. Claude Code runs both only in its own terminal: on 2.1.332, typed in Arden Code, each answers "isn't
available in this environment" (#217, left by [0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md)).

[The research](../research/add-dir-and-cd.md) found:

- `--add-dir <folder>` at start gives Claude the folder, and `init` lists it. It is lost on `--resume` without the
  flag, and a folder that does not exist is skipped without a word.
- `--resume <id>` started in another folder carries the conversation on there. Claude's environment names the new
  folder. Claude Code keeps the transcript filed under the old one, and finds it by id from anywhere.
- Answering an approval with the documented `addDirectories` update adds a folder at once, but only when Claude asks.
- Claude Code's program holds `set_cwd` and `add_directory` control requests that would do both live. Neither is
  documented.
- An added folder brings its skills, commands, subagents and enabled plugins; a new folder brings all its setup.

## Decision

- **Documented flags only.** [0072](0072-the-rest-of-claude-codes-terminal-only-commands.md)'s rule stands:
  no `set_cwd`, no `add_directory`. Each change ends the session's Claude Code, as `/restart` does, and the next
  message starts it with `--add-dir` for each added folder, in the session's project folder, with `--resume`.
- **Claude sessions only.** Codex gets them with its driver. The Demo agent has no use for them.
- **Arden Code keeps a session's added folders,** and passes them at every start. It never writes Claude Code's
  `permissions.additionalDirectories`, which would change the person's settings for every session.
- **`/cd` moves the session to another project.** A folder that is not a project yet becomes one. The session's row
  moves under it in the sidebar. A session is in one project at a time.
- **`/add-dir <path>` and `/cd <path>`:** the path is absolute, or relative to the project folder, and `~` is the home
  folder. It must exist and be a folder; a network path such as `\\server\share` is refused, as Claude Code refuses it.
  With no path, the folder picker opens. Both are listed in the slash menu.
- **When a change takes effect.** It is refused while a reply runs, Claude waits for an answer, or the session is
  rewound; and in an archived session. Otherwise it is saved, the session's Claude Code ends if one runs, and a notice
  says what changed, and that it applies from the next message. The next reply opens with a line for each change
  since the last message: "Added {folder}", "Removed {folder}" or "Moved to {project}". A folder added and removed
  again before then goes unsaid. Transcript lines live in turns, so the next reply, the first to work with the change,
  holds them.
- **Trust, once per folder.** Both bring a folder's own setup, so a folder that is not a trusted project asks for
  trust first, as a first message does ([0039](0039-working-with-claude.md)). The answer is kept on the folder's
  project, which an added folder gets too; the sidebar does not show a project with no sessions. Cancel changes
  nothing and keeps the command in the message box.
- **What `/cd` keeps:** the added folders (one that is the new project leaves the list), the pin, the links, the
  title, the model, the effort and the permission mode. Moving to the session's own project changes nothing and says
  so. A folder project left with no sessions leaves the sidebar, as before.
- **Where it shows.** The session header shows "+2 folders" after its project; its popover lists the added folders,
  each with Remove, which applies as an add does. The session menu and the command palette have Add folder… and Move
  to folder….
- **A new linked session inherits the added folders;** a new session starts with none.
- **A missing added folder is kept,** marked "Not found" in the popover, and each reply while it is missing opens with
  "{folder} wasn't found, so the agent works without it this time". Arden Code checks each added folder before a
  reply, and leaves a missing one out of `--add-dir`. It works again once the folder is back, such as a drive plugged
  in again.
- **Nothing is added to the person's message.** Claude's environment already names the new folder. The reply's
  folder lines are for the person.
- **Rewind** ([0071](0071-rewinding-a-claude-session.md)) takes back turns and files only, not a move or an added
  folder.
- **Project only:** `@` file mentions and Changes cover the project, not the added folders.
- **Not here:** "Allow and add the folder" on an approval request, with the `addDirectories` answer, is an issue of its
  own.

## Consequences

- Each `/add-dir`, Remove and `/cd` costs a restart of Claude Code at the next message, a few seconds.
- Claude Code keeps a moved session's transcript filed under its first folder, and its auto memory follows the new
  one. In a terminal, `claude --resume <id>` finds the conversation, but the session picker in the new folder does not
  list it.
- An added folder becomes a project: it is offered in the message box's project menu, and its trust is kept.
- If Claude Code documents `set_cwd` or a way to add a folder live, the restart can go.
