# 0117. Request thinking summaries

- Status: Accepted
- Date: 2026-12-25

## Context

[The recordings and API defaults](../research/claude-thinking.md) explain why a Thinking line
can open to nothing (#435). Even a delta can carry only an estimate.

## Decision

Add `--thinking-display summarized` to the [Claude driver](0038-claude-through-its-own-protocol.md).
The option predates the minimum Claude Code version. Keep effort and thinking policy unchanged.
Keep [the three transcript views](0051-transcript-views.md). Until words arrive, show only a plain
Thinking status for the current block. Hide empty blocks once the reply moves on, including in saved sessions.

## Consequences

The first words of the answer can arrive later. The summary adds no separate billed thinking.
A model can still skip thinking or give no text. The page labels the disclosure as a summary on hover.
