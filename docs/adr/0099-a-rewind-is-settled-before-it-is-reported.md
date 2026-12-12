# 0099. A rewind is settled before it is reported

- Status: Accepted
- Date: 2026-12-12
- Supersedes, of [0071](0071-rewinding-a-claude-session.md), what a rewind of the files that Claude Code does not
  answer in time reports, and when a session takes no message. Changes plan section 6.12.

## Context

The audit of #325 found three ways a rewind could leave the session and Changes saying what is not so:

- The dry run that fills the Rewind dialog asks the session's Claude Code and waits for its answer among what it
  writes. A message sent meanwhile started a reply whose frames the dry run read and dropped.
- A rewind of the files that Claude Code did not answer within a minute was reported as not done, while Claude Code
  could still finish it after.
- When the files went back but the turns could not be cut back, Changes still showed the files as they were.

## Decision

- **A session takes no message while its Claude Code works out a dry run,** as during a rewind.
- **A rewind of the files that Claude Code does not answer in time ends that Claude Code** before the rewind is done
  with, so nothing changes after, and says so with its own code, `ARD-AGT-044`: some of the files, all or none may
  be back, and the turns stay. The next message starts Claude Code again, as after any end. A dry run that is not
  answered in time changes nothing, and still says only that Claude Code could not be asked.
- **Changes and the session are read again after a rewind that failed once the files may have moved:** the turns
  could not be cut back (`ARD-AGT-029`), or the rewind was not settled (`ARD-AGT-044`).

## Consequences

- A message sent while the Rewind dialog's dry run runs is refused as while a reply runs, for those few seconds.
