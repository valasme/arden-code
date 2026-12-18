# 0104. The page ships what it uses, and its entry chunk has a budget

- Status: Accepted
- Date: 2026-12-19
- Supersedes "No size budgets" in [0019](0019-testing-and-quality-gates.md), and the highlighting package of
  [0026](0026-markdown-links-and-images.md) (issue #336).

## Context

Every file Vite writes into `dist` is built into the app: Tauri embeds the whole folder in the executable. A
release build wrote a source map beside each script, 378 files and 22 MB, three times the size of the code
itself. `@streamdown/code` imported all of Shiki, so the app carried some 240 grammars, the largest 780 kB, for
languages no reply is likely to use. Nothing noticed when the script the window starts with grew: ADR 0019 had no
size budget, on purpose, as there was nothing to measure against.

## Decision

- **A release ships no source maps.** Vite writes them only in the debug build (`--mode debug`), the one built for
  diagnosing a problem and the one the end-to-end tests drive, so its stack traces still read as the source.
- **A reply's code is highlighted with a chosen set of grammars**: 36 languages, among them the shells, the web's
  languages, the data formats and the common programming languages (`codeHighlighter.ts` lists them, with the
  names a code fence gives them). Code in any other language is shown as plain text. The highlighter is the app's
  own Streamdown plugin over Shiki's core and its JavaScript regex engine; a grammar still loads the first time a
  reply has code in its language. `@streamdown/code` is no longer used.
- **The entry chunk has a budget of 600 kB** of minified code. It was 548 kB when the budget was set. A build whose
  entry chunk is over it fails, with its size and the budget in the message (`src/tooling/entryChunkBudget.ts`).
  The chunks loaded later, by a page or a grammar, have no budget, and neither has the installer.
- **A test builds the page as a release and as a debug build** and reads the files they wrote: no source maps in
  the release, maps in the debug build, and no grammar outside the chosen set and the grammars those embed
  (`src/tooling/rendererBuild.test.ts`). It runs last in `pnpm test`, on its own.

## Consequences

- A language that people ask for is added to the list in `codeHighlighter.ts`; the build test then expects its
  grammar.
- A stack trace from a release build names minified code. To read one, build the same commit as a debug build.
- Raising the budget is a decision, recorded in a new ADR, not a number changed to make a build pass.
