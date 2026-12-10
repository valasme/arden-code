# 0082. The start-up gates take the median round

- Status: Accepted
- Date: 2026-12-10
- Changes how the start-up gates of [0019](0019-testing-and-quality-gates.md) and
  [0055](0055-the-warm-start-gate-is-on-the-pages-share.md) read their rounds (issue #351).

## Context

The performance check starts the release build 4 times, cold and then warm, and its gates took the best
of those rounds: the best cold start, and the best warm start's page share. A slow start then never
failed the check, which was the intent, as the virus scanner on the Windows runner slows starts unevenly.
But it also meant that one lucky start could hide that the typical start had become slow (audit finding
F-429): three slow rounds and one fast one passed.

On recent green runs of `main`, the median cold start was 1,377 to 1,737 ms against a limit of 2,500 ms
on CI (1,000 ms times 2.5), and the median warm page share about 300 to 350 ms against a limit of 500 ms
(200 ms times 2.5).

## Decision

- The gated start-up measurements are the **median** of the rounds: the cold start, and the warm start's
  page share. The margins stay as they are; the medians fit within them with 30% or more to spare.
- The best of the rounds is still measured and reported next to each median, without a gate.
- Every round is written to `target/performance.json` with the results, so a run's spread can be seen.

## Consequences

- One start slowed by the machine still does not fail the check: with 4 rounds, the median moves only
  when at least two starts are slow.
- A change that slows the typical start fails the check even when one start stays fast.
- If the runner gets slower across the board, the medians reach the limits sooner than the best starts
  did; the margin, not the statistic, is what to revisit then.
