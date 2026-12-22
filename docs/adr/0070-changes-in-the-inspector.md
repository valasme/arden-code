# 0070. Changes in the inspector

- Status: Accepted; how Changes reads Git and what a file with no lines to show says superseded by
  [0098](0098-changes-reads-one-diff-and-says-what-else-changed.md), and the inspector without an open session by
  [0109](0109-black-the-corner-radius-and-one-page-layout.md)
- Date: 2026-11-29
- Gives the inspector of plan section 6.1 its first content, and adds `/diff` to the slash commands Arden Code
  runs itself ([0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md)).

## Context

`/diff` is one of the commands Claude Code keeps to its terminal (#216): there it shows Git's uncommitted changes,
and each turn's edits. The inspector has been empty since the foundation. Arden Code receives each edit Claude makes
with its lines (`structuredPatch`), but keeps only how many were added and removed, and misses files changed by a
command Claude ran, or by the person.

## Decision

- **Changes** is the inspector's view of the open session's project folder as Git sees it: what changed since the
  last commit, staged or not, and files Git does not track yet unless they are ignored. A project inside a bigger
  repository shows only its own folder, with paths relative to it. In a repository with no commits, every file is
  created. It is the same for every agent.
- **It only shows.** Nothing is staged, committed, discarded or reverted from it.
- **`/diff` opens it**, and so does Show changes in the command palette. Ctrl+J shows the inspector as before.
- **Each changed file is a row** with its kind (created, modified, deleted or renamed), its path and the lines
  added and removed. A row opens to show its changes beneath it in one column, each line marked + or − as well as
  tinted. A binary file, or one with more than 2,000 changed lines, says so instead.
- **It is read again** when it comes into view, when a reply ends, when the window gets the focus back, and with
  Refresh. Nothing watches the folder.
- **Arden Code runs the person's own `git`,** found on `PATH` as `claude` is, read-only, through the process
  supervisor. Claude Code needs Git for Windows on Windows, so it is there; the person's own Git settings apply.
  A Git library inside Arden Code was turned down: a large dependency that can disagree with those settings.
- **Only in a trusted project.** A repository's own config can make Git run programs, so Rust refuses to read an
  untrusted project, and Changes offers Trust…, which opens the dialog Claude's first message uses. Every `git` runs
  with optional locks off, the filesystem monitor off, and no external diff tool or text conversion, and without
  the `GIT_DIR`-style variables that would point it elsewhere. Untracked files are read by Arden Code itself.
- **Empty states**, one line each: no session is open; the project is not in a Git repository (the Playground);
  nothing changed; Git is not installed; the project is not trusted.
- **Each turn's own edits wait for `/rewind`** (#215), which works turn by turn and needs the same lines kept with
  each file change. So does opening Changes from a reply's file change, which would show the file as it is now,
  not what that turn did.

## Consequences

- The glossary gains **Changes**, apart from a file change.
- Clean filters set by a repository's attributes still run when Git compares a modified file. Trust is the guard,
  as it is for the hooks Claude Code runs.
- Each read starts a few short `git` processes, each with its own log in the agents' log folder.
