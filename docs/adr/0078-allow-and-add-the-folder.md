# 0078. Allow and add the folder

- Status: Accepted
- Date: 2026-12-01
- Supersedes the "Not here" line of [0074](0074-more-folders-or-another-folder-for-a-session.md). Changes plan
  section 6.12 (approval requests, and more folders).

## Context

When Claude asks to work in a file outside the session's folders, Claude Code's approval request says why. Answering
it with the documented `addDirectories` update gives Claude the folder at once, with no restart
([the research](../research/add-dir-and-cd.md), Adding folders). ADR 0074 left this out of `/add-dir` (#248).

Probed on Claude Code 2.1.332:

- Read, Write, Glob and Grep outside the folders carry `decision_reason_type: "workingDir"`. Bash carries only
  `blocked_path`, with no reason type.
- For a Write, Claude Code suggests `addDirectories` itself, naming the file's parent folder even when that folder
  does not exist yet. For a Read, Glob or Grep it suggests only a Read rule.

## Decision

- **When it is offered.** The card offers **Allow and add folder** when the request's reason type is `workingDir` and
  a folder can be read from the tool's input (`file_path`, `notebook_path` or `path`). Never for a network path such
  as `\\server\share`, which `/add-dir` refuses too. Bash has no reason type, so it never gets it.
- **Which folder.** A path that is a folder is that folder. A path that is a file means its parent folder. Then
  Arden Code walks up to the nearest folder that exists, so a new file in a new folder adds the folder that holds
  it. Arden Code does not use Claude Code's own `addDirectories` suggestion, which can name a folder that does not
  exist and would be dropped at the next start.
- **Trust first.** A folder that is not a trusted project asks for trust with the same dialog as `/add-dir`, before
  any answer goes back. The folder becomes a project, which keeps the trust. Cancel changes nothing, and the card
  keeps waiting.
- **The answer** is `allow` with `updatedPermissions: [{"type":"addDirectories","directories":[folder],
  "destination":"session"}]`. Claude works in the folder at once.
- **No restart.** The folder joins the session's added folders while the reply runs, and Claude Code keeps running.
  The next start passes it with `--add-dir`, like every added folder.
- **How it shows.** The folder is in the header's "+N folders" popover, with Remove, which works as ADR 0074 says.
  The next reply does not open with "Added {folder}", because the folder already works in this one. The card names
  the folder under its buttons ("Adds {folder} to this session's folders"), and once answered folds to "Allowed and
  added" with the folder. No notice.
- **Edges.** A folder the session has already, which Claude Code lacks (missing at the last start, back now), is
  still offered and answered, and is not listed twice. A folder that holds the project, such as the parent of
  `../notes.txt`, is offered too: the card shows how wide it is.
- **Claude sessions only.** Only the Claude driver names a folder on an approval request; the Demo agent and Codex
  never do.

## Consequences

- One click gives Claude a folder for the rest of the session, with no restart and no `/add-dir`.
- Always allow and Allow and add folder can both show on one card: one remembers a rule, the other a folder.
- If Claude Code gives Bash requests a reason type, Bash cards can offer it too, from `blocked_path`.
