# 0019. Testing and quality gates

- Status: Accepted
- Date: 2026-09-29

## Context

The foundation has to be trustworthy before features land on it. Arden Code is Windows-only, and
WebView2 speaks the Chrome DevTools Protocol, which means Playwright can drive the real app.

## Decision

- **Tests:**
  - Rust: cargo-nextest and insta snapshots.
  - TypeScript: Vitest 5, with browser mode on Chromium plus Testing Library and axe for components.
  - Playwright against the Vite dev server with the Rust side mocked.
  - Playwright attached to the real app's WebView2 over CDP (debug builds only).
  - Screenshot tests of the design system page.
- **Contracts:** binding drift, hard-coded text and stale brand outputs all fail CI.
- **Performance gates:**
  - Cold start ≤ 1.0 s with no white frame; warm start ≤ 0.4 s.
  - Idle memory ≤ 200 MB and near-zero idle CPU.
  - 60 fps with 10,000 streamed messages.
  - Settings changes applied in under 50 ms.
- **No size budgets:** there are deliberately no installer or bundle size limits.

## Consequences

- End-to-end tests only run on Windows, which matches the platform. (Linux runs them too since
  [ADR 0063](0063-the-linux-end-to-end-test.md).)
- Coverage is tracked but not enforced. (Superseded: coverage is not measured,
  [ADR 0083](0083-test-coverage-is-not-measured.md).)

## What was built (ticket 28)

- **Rust tests use `cargo test`**, not cargo-nextest, and there are no insta snapshots: the expected values are
  written out in the tests, which reads better for the small outputs the crates produce.
- **UI flows with the Rust side mocked run in Vitest's browser mode**, in a real Chromium, with the calls to Rust
  answered by `mockIPC`. There is no Playwright run against the Vite dev server: it would test the same thing a
  second time. Playwright is used for the real app (`e2e/`), the design system page (`visual/`) and the
  installer (`e2e/installer.spec.ts`).
- **Performance gates** are described in [performance.md](../performance.md). Cold start, idle memory and the
  time a settings change takes fail the check past their target times a margin. Warm start and idle CPU are
  reported: the warm start is about 0.6 s on the machine it was measured on, and no gate is set that the
  app does not meet.

## The warm start is gated (issue #30)

- The warm start is now gated like the cold start: it fails past 0.4 s times the margin. It went from about
  0.65 s to about 0.46 s on the machine it was measured on, as the window no longer waits for two round trips
  through the isolation frame. Rust hands the page its first settings and Windows' text size and regional
  format in an initialization script, and shows the window when the page has first loaded, by which time the
  page has drawn its first frame. [performance.md](../performance.md) has the numbers.

## Linux (ADR 0057)

- A `Check (Linux)` job runs the same checks as the Windows one, except the screenshot baselines and
  the performance gates, and gates a merge as it does. (Until issue #346 it also left out the brand and
  license checks, which do not depend on the platform; [dev-setup.md](../dev-setup.md#checks-and-tools)
  lists what each job runs.)
- End-to-end tests on Linux drive the real app through WebDriver (`tauri-driver` and
  `WebKitWebDriver`), as Playwright cannot attach to WebKitGTK ([0063](0063-the-linux-end-to-end-test.md)).
