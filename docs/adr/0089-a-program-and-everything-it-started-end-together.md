# 0089. A program and everything it started end together

- Status: Accepted
- Date: 2026-12-11
- Adds to [0028](0028-process-supervisor.md) and [0058](0058-what-replaces-the-job-object-on-linux.md)
  (issue #294).

## Context

The supervisor ended only the program itself when it took too long, so what that program started
lived on and held its output open. On Linux, the job could miss a program started while it ended,
and could kill a later, unrelated process group that got the number of one of its own. A start that
replaced another read the old one's tree only after the old one had ended, when Linux had already
handed what it started to another parent, and read the whole process list every 25 milliseconds to
do so. On both platforms, a later process that got the number of an ended member of a tree was
taken for it, with what it started.

## Decision

- **Each program has a tree**, returned with it by `Job::start`: on Windows a Job Object of its
  own inside the job, on Linux the process group it leads. A program run to its end has its tree
  ended when it takes too long, and also when it has ended but something it started still holds its
  output.
- **On Linux, the job's own thread records each group** before it hands the program back. Ending the
  job stops that thread, waits for it, then kills every group recorded. A group is recorded with
  when its leader started, and is not signalled once a later process has its number: Linux gives
  that number out again only once the group is empty.
- **A start that replaces another is handed the old one's tree**: the old start reads its own
  identity and those of everything it started while it still runs, and the new one waits for each.
  The dev restarter still hands over only the app it ran.
- **Trees are walked by identity.** What a process started is followed only while that process
  still has its number, or, on Windows where an ended process's number stays in its children's
  records, only for what started before a later process took the number. On Linux the whole list is
  read in one pass, then only the members found so far are looked at until they end or a quarter of
  a second has passed.

## Consequences

- A helper that a probe leaves behind is ended with it, so its reader threads end too.
- Between the check of a group's number and the signal there is still a moment in which the group
  could empty and its number be given out; it needs the whole range of process numbers to come round
  in that moment.
- What a program started that left its group on purpose is still not ended on Linux (ADR 0058).
