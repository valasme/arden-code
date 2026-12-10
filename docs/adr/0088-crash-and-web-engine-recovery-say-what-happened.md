# 0088. Crash and web-engine recovery say what happened

- Status: Accepted
- Date: 2026-12-10
- Adds to [0025](0025-diagnostics.md) (issue #313).

## Context

ADR 0025 writes a crash report per panic, asks once after a crash, and reloads a web engine that stops. Several of
its paths lost reports or hid failures:

- Reports were named to the second, so two panics in the same second kept one report, and reports were never removed.
- Acknowledging marked every report on disk as seen, including one written after the person was asked. Answering
  Export marked them twice, and a failure to write the note was only logged.
- A web engine that kept failing was reloaded for ever.
- On the error screen, Copy details and Open logs failed without a word, and the copy used the browser's clipboard,
  which can refuse.

## Decision

- **One file per crash report**, named with the time to the nanosecond, the process and a count, and created only if
  no file has that name. The newest 20 are kept.
- **Only the reports the person was shown are marked as seen**, once per answer, and the note is replaced whole. When
  it cannot be written, the person is told (`ARD-LOG-003`) and asked no more until the next start, which asks again.
- **The page is reloaded at most three times a minute** after the web engine fails. One more failure in that minute
  stops the reloading, and a native dialog offers to restart or close Arden Code.
- **The error screen says what its actions came to.** Copy details goes through Rust's clipboard; when it fails, the
  screen says so and shows the redacted details to select by hand. A failure to open the logs folder is said with its
  code and the next thing to try. Open logs is shown only inside the app. Copy details in a toast says when it fails.

## Consequences

- A crash that repeats at every start keeps at most 20 reports on disk.
- The native dialog's words are English: the page that holds the translations is the thing that failed.
