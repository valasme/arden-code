# 0073. Each file change keeps its lines

- Status: Accepted
- Date: 2026-11-29
- Settles the last point of [0070](0070-changes-in-the-inspector.md), which left each turn's own edits waiting for
  `/rewind`, and plan section 6.12.

## Context

Claude Code sends each Edit, and each Write over a file that exists, with its hunks (`structuredPatch`); a Write that
creates a file sends its whole text; a NotebookEdit sends only the cell's new text, not what it replaced. Arden Code
kept only how many lines were added and removed, for the "+3 −1" on a file change's line (#228). Changes
([0070](0070-changes-in-the-inspector.md)) shows the project as it is now, not what one turn did.
[0070](0070-changes-in-the-inspector.md) expected `/rewind` to need these lines too; [0071](0071-rewinding-a-claude-session.md)
rewinds with Claude Code's `rewind_files` instead, so they are wanted only to be read.

## Decision

- **A file change's line opens to its lines,** beneath it, drawn as a Changes row draws them: each hunk under its
  header, each line marked +, − or a space as well as tinted. The line keeps its kind, path and counts.
- **Each file change shows its own edit only.** Two edits to one file in a turn are two lines, each with its own
  lines, never merged.
- **The lines are saved with the item** in the sessions file, so they are there after a restart. Items live as JSON in
  each turn's row, so this needs no new table. A file change saved before this has none, and its line does not open.
  Keeping them only for replies seen since Arden Code started was turned down: the same line would open one day and
  not the next.
- **More than 2,000 changed lines,** Changes' own limit, counted per file change: the counts are kept, the lines are
  not saved, and the line opens to "too large to show", in Changes' words. This also keeps the sessions file small
  when Claude writes a large file.
- **A created file** opens to all its text, as added lines under one hunk. **A notebook edit does not open:** Claude
  Code does not send what it replaced, and + lines alone would hide that. **Nor does an edit that changed no line,**
  such as an empty file created, or a file written with the text it had: there is nothing to show.
- **Transcript views** ([0051](0051-transcript-views.md)): the lines are folded in Normal and Thinking, as a tool's
  output is, and open in Verbose. A click opens or closes any one.
- **The Demo agent's file changes** get made-up lines that match their counts, so the design system page and the
  end-to-end test show them without Claude.
- **Changes is still not opened from a file change.** It would show the file as it is now, not what that turn did,
  and the turn's own lines are now a click away.
- **Not here:** showing the lines an approval request for an edit proposes. It still shows the old and new text cut
  short.

## Consequences

- The glossary is unchanged: a file change is still one edit in a reply, and what it opens to is its lines.
- The sessions file grows by up to 2,000 lines per file change Claude makes.
