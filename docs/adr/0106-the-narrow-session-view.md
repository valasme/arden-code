# 0106. The narrow session view

- Status: Accepted
- Date: 2026-12-19
- Adds to "smallest size" in plan section 6.1 and to [0047](0047-holding-the-smallest-window-size.md), which made the
  smallest window tidy at 100% (issue #371).

## Context

The Zoom setting grows every rem (ADR 0023), and the window's smallest width, 500px, does not grow with it. With the
sidebar at its smallest, 180px, the session view is 320px: 20rem at 100%, 13⅓rem at 150% and 10rem at 200%. At 200%,
lines laid out for a wider view ran past its right edge, and the view scrolled sideways: a tool call's status, a file
change's line counts, the joined buttons of a choice, and the design system page's own samples. A tool call's name and
a file's path had already shrunk to nothing before that.

The fix had to leave the layout at 100% and 150% as it is. A rule on the width of each line could not tell the cases
apart: the design system page pads its samples more than the session view does, so a line there at 150% is as narrow
as a line in the session view at 200%.

## Decision

- **The narrow session view is the session view under 12rem wide.** The session area is a size container, `session`,
  and Tailwind's `narrow:` variant (`theme.css`) holds the one threshold. The session view is never under 320px, so it
  is narrow only from a zoom of about 170%, and never at 150% or less; at such a zoom, a wider sidebar or the inspector
  can make a larger window's session view narrow too. The rule is about room, not about the zoom.
- **In the narrow session view, a line wraps rather than run off:**
  - A tool call puts its name on one line and what was asked, with its status at the end, on the next.
  - A file change puts its path on one line, and how it changed and its line counts after it, the counts at the end
    of their line.
  - A choice's joined buttons wrap a label that does not fit the row.
  - The design system page halves its padding and its items sample's padding, puts the colors' text samples in one
    column, and lets its header's buttons, its type scale, its radio buttons and its icons wrap.
- **What can be cut short still is:** a tool's name, what it was asked, a file's path and a menu's label end in an
  ellipsis.
- **Outside the narrow session view nothing moves.** The visual test "nothing runs off a side" covers the smallest
  window at 100%, 150% and 200%, and the screenshot baselines, all wider than narrow, do not change.

## Consequences

- Something new in the session view that sits on one line beside a name follows the same rule, with `narrow:`.
- The inspector is not inside the session area, so `narrow:` never applies there. Its smallest width, 240px, is 7.5rem
  at 200%, which a row of Changes fits.
- On the design system page, at 150% in the smallest window, a tool call's name still shows only its first letter and
  a file change's path none: the page's padding leaves its lines about 6rem. The session view's own lines are wider.
  Changing that would move the layout at 150%, which this decision keeps.
