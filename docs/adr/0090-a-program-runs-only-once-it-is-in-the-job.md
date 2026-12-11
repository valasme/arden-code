# 0090. A program runs only once it is in the job

- Status: Accepted
- Date: 2026-12-11
- Adds to [0028](0028-process-supervisor.md) and [0089](0089-a-program-and-everything-it-started-end-together.md)
  (issue #302).

## Context

On Windows the supervisor started a program, then put it in the job. In between the program ran: a
program that started another and ended at once could leave that one outside the job, to outlive the
app. A wait for a process that failed was taken for the process having ended, so a new start could
go ahead while the old one still ran. The tests leaned on how long `ping` takes, and the test of a
program's own program never looked at it.

## Decision

- **Every program is started suspended**, with no console window of its own, put in the job and in
  its tree, and only then let run. One that cannot be put in either is ended before it ever runs.
  Windows has a way to name the jobs at creation, but the standard library does not expose it.
- **A wait answers ended, time up, or an error.** Waiting for a start's tree reports the error, and
  the new start logs that it could not tell.
- **The tests use stand-ins**: the test program run again, which says when it runs and runs until
  the test releases it, or writes the number of the program it started so the test can watch that
  one by itself. Only the tests of giving up measure time.

## Consequences

- `command::build` no longer sets Windows creation flags; the job sets them for every program.
- A program is in two jobs, its own inside the app's, which needs Windows 8 or later. Arden Code
  runs on Windows 11 only (ADR 0057).
