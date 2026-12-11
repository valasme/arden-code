# 0091. A reply belongs to the Claude Code that runs it

- Status: Accepted
- Date: 2026-12-11
- Adds to [0038](0038-claude-through-its-own-protocol.md) and [0039](0039-working-with-claude.md) (issue #310).

## Context

A reply stopped before it began still started Claude Code. A restart, a change of folders or an
archive checked that the session was at rest, let go of the lock, then ended its Claude Code, so a
reply that began in between was ended with it. A Claude Code that had been replaced could still
name the session or change its permission mode. A Claude Code that stopped writing left its reply
running for ever. Answers that came after their waiter gave up stayed in memory, and a result or an
answer that could not be read counted as a success. A capture of a program's output could be cut
short and still look whole.

## Decision

- **A reply that is stopped, or whose session is archived, before it began ends as stopped** under
  the store's lock, and its agent is never asked.
- **A session whose agent is being ended takes no message** until the end is done.
- **What a retired Claude Code says about its session is not told**: a name, a permission mode, a
  turn it started by itself.
- **A reply that hears nothing for ten minutes fails** and its Claude Code is ended, unless a tool
  it called still runs or a request waits for the person. Ending a Claude Code no longer waits for a
  write to it that is blocked.
- **Only answers someone waits for are kept**: each request is expected before it is written, and
  forgotten when its waiter has the answer or gives up.
- **A result is a success only when it says so**, with `is_error` false and the `success` subtype;
  an answer to a request is `success` or `error`, anything else is an error.
- **A capture says whether it is whole**: cut at its limit, still held open when the wait gave up,
  or not readable. Callers that read a program's answer refuse one that is not whole.

## Consequences

- A reply that waits a very long time for the model without a word, ten minutes or more, fails, and
  the next message carries on the conversation in a new Claude Code.
