# 0098. Changes reads one diff, and says what else changed

- Status: Accepted
- Date: 2026-12-12
- Supersedes, of [0070](0070-changes-in-the-inspector.md), how Changes reads Git, what a changed file shows when it
  has no lines to show, and the empty state while a session is still being read. Changes plan section 6.1.

## Context

The audit of #295 found Changes wrong in ways [0070](0070-changes-in-the-inspector.md) did not foresee:

- It listed the files with one `git diff` and read their lines with another, then joined the two by position. A file
  edited between the two could get another file's lines, and a file that became a symbolic link, which Git writes
  as a deletion and a creation, broke the whole view. So did a person's `diff.submodule = log`, which writes a
  submodule's change without the line Changes split the patch at.
- A change that was staged, then undone in the folder, did not show, though committing would commit it.
- Git's answers were read as text, so a Linux file name that is not UTF-8 was changed on the way, and the file Git
  did not track could then not be read, and was called binary. So was any such file that could not be read.
- A file whose mode only changed opened to nothing, and a last line that gained or lost its newline looked
  unchanged.
- Git failing in a repository, or taking too long, showed as "not in a Git repository", and a session still being
  read showed as no session.
- The audit of #333 found that the whole patch was held in memory before a file's 2,000-line limit applied, a file
  Git did not track over 8 MB was read through on every read to count its lines, the + and − of a line were read
  out as "plus" and "minus" or not at all, and a long path was cut short with no way to see it whole.

## Decision

- **One `git diff --patch-with-raw -z` lists the files and writes their lines,** with `--submodule=short` whatever
  the person's settings. Each part of the patch is matched to its listed file by the path on its `diff --git` line,
  so a file whose type changed gets both of its parts. When they do not match, the diff is read once more, then
  given up with an error.
- **Git's answers are read as bytes, as Git writes them,** through the process supervisor without being kept whole.
  A file is read by its name as the system has it; Changes shows a byte that is not UTF-8 as `\xFF`.
- **A change that is staged while the file in the folder is as the last commit has it shows too,** marked Staged,
  and opens to the staged lines, saying so. Everything else stays the folder against the last commit, staged or not.
- **A changed file says what changed besides its lines:** that it can be run now, or no longer, or that it is
  another type of entry (a file, a symbolic link or a submodule) than it was. One with no lines changed says so.
- **"No newline at end of file" shows where Git writes it,** as a line of its own, read out as such.
- **A file's lines are kept only as far as they are shown:** past 2,000 changed lines, or 1 MB of text, which one
  minified line can be, the file is too large to show, and its lines are only counted.
- **A file Git does not track over 8 MB is not read through:** only its first 8,000 bytes, to tell whether it is
  binary. Otherwise it is too large to show, and its lines are not counted: the row shows +?.
- **A line says Added or Removed to a screen reader,** in place of its + or −, which stays on screen.
- **An opened file shows its whole path,** wrapped, with where it was renamed from, and Copy path.
- **A file Git does not track that cannot be read says why,** instead of being called binary.
- **Git failing is an error, unless no folder above the project holds a `.git`:** only then is the project not in a
  repository. Git taking too long, or not starting, is always an error.
- **Changes waits for the open session to be read** before saying none is open, and says when it could not be.
  Its rows are its project's: a row open in one project is not open in another's.

## Consequences

- A read starts one more short `git` than before, listing the staged files, and one more again when some change is
  staged only.
- A changed file carries a note and whether it is staged only to the inspector.
