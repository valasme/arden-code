# 0067. Accessibility comes back

- Status: Accepted
- Date: 2026-11-28
- Supersedes the accessibility half of [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md): its "What
  goes" list and its consequences for contrast, contrast themes and screen readers. 0056's theme, its radius and its
  rounded component shapes stay. Restores [0015](0015-accessibility-bar.md)'s bar and
  [0022](0022-high-contrast-and-component-adjustments.md)'s high contrast and button adjustments. Changes plan
  sections 2, 3, 7.1, 7.4, 10 and 15.

## Context

ADR 0056 took most of the accessibility bar out because, in the maintainer's words, it got in the way. Six weeks
later the maintainer asked for the removed features back (#211), and in the same request reported accessibility
"ruining user experience": hovering a message box menu's rows after launch outlined each one, and clicking the
message box flashed an outline around it.

Those two complaints did not come from the features 0056 removed. They came from what it kept: the focus outline
followed the web engine's `:focus-visible` guess, which counts any focused text field as keyboard focus and carries
that into the menu a script focuses next (#209). So the bar can come back without bringing that back.

## Decision

- **WCAG 2.2 AA is a release gate again,** as in ADR 0015, with its manual checklist
  ([accessibility-checklist.md](../accessibility-checklist.md)).
- **The contrast corrections return,** on top of the maintainer's theme: `--muted-foreground` 0.546 (4.5:1 on
  `--muted`), `--input` 0.646 in light and 34% white in dark, and `--ring` and `--sidebar-ring` 0.646 (3:1).
  `tokens.test.ts` checks every text pair for 4.5:1 and every control pair for 3:1 in both themes.
- **The destructive button is outlined at rest** and filled on hover, and **the link button is underlined at rest**,
  as in ADR 0022, since the stock red tint reaches only 3.99:1 and a link must not depend on color alone. Corners stay
  rounded.
- **Windows contrast themes are followed:** the tokens become system colors under `forced-colors: active`, selected
  items are underlined, and the components' `forced-colors:` adjustments return. The screenshot tests gain their third
  theme, high contrast.
- **axe runs again** in the component tests, and **the jsx-a11y lint rules** are on, except `prefer-tag-over-role`:
  Arden Code's listboxes are driven by `aria-activedescendant` from a text box or hold thousands of rows, which a
  native `select` cannot be. axe's `target-size` rule checks the 24 × 24 px minimum pointer target.
- **The focus outline stays quiet and keyboard-only,** decided by what moved the focus, not the engine's guess
  alone (#209). A menu's rows never draw it.

## Consequences

- A new color or component is judged against the contrast test and axe, not by eye alone.
- Restoring axe found two problems on its first run, both fixed: the Keyboard tab's per-row Reset button showed
  "Reset {{name}} to its default", and two controls had names that did not hold their visible text (WCAG 2.5.3).
- A release takes the manual checklist again: NVDA, Narrator, the four contrast themes, zoom and motion.
- The light theme's control borders and focus outline are visibly darker than the supplied theme's.
