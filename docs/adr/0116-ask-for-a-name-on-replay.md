# 0116. Ask for a name when Claude Code accepts the first message

- Status: Accepted
- Date: 2026-12-25

## Context

[ADR 0050](0050-claude-names-its-sessions.md) recorded a title from Claude Code 2.1.292.
In [#436](https://github.com/valasme/arden-code/issues/436), 2.1.355 returned a null title
for both descriptions when asked before any message. That does not establish what it returned in Arden Code.

The [changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) records support
for initial skill prompts in 2.1.314 and fixes for interrupted title requests in 2.1.317.
[SDK traces on 2.1.347](https://github.com/anthropics/claude-code/issues/117437) suggest that
Claude Code may use the accepted conversation even when given a description. A plugin that screens
commands could still prevent a title after the result. [VS Code](https://github.com/anthropics/claude-code/issues/85548)
also asks for a title from the first prompt. We have no authenticated comparison on 2.1.355 or later.

## Decision

Change the timing in ADR 0050. Ask once on the first user replay, or at the result if there was no replay.
Send the original message unchanged. For the title description alone, use the words after a slash command
when present. Keep `persist: false` and [the person's choice](0097-a-session-name-records-who-chose-it-and-counts-code-points.md).

## Consequences

The name can arrive later. If the process ends before either frame, no request goes out.
A rejected request, failed write, empty, missing or null title leaves the first name in place.
Log the failure category only. A second request could cost another model call and may still fail.
