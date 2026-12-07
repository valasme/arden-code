# 0081. A permission rule's tool name may have a hyphen

- Status: Accepted
- Date: 2026-12-07
- Supersedes the characters of a rule's tool name in [0079](0079-claude-codes-configuration-on-a-page-of-its-own.md)'s
  "Adding a rule". Issue: #264.

## Context

ADR 0079 has Add rule on the Permissions tab check that a rule is `Tool` or `Tool(content)`, the tool's name of
letters, digits, `_`, `:` and `*`.

An MCP tool's name is `mcp__<server>__<tool>`, and a server's name keeps its hyphens, as in
`mcp__desktop-commander__read_file`. Claude Code 2.1.334's own check of a rule, read from its program, takes such a
name. The check of 0079 would refuse a rule Claude Code applies.

## Decision

- **A rule's tool name is letters, digits, `_`, `-`, `:` and `*`.** The rest of 0079's check stays: `Tool` or
  `Tool(content)`, the content closed by the last `)`, and no check that the tool exists.

## Consequences

- A rule for any MCP tool Claude Code names can be added on the page.
- The check is still looser than Claude Code's own, which also refuses, for example, a built-in tool's name in lower
  case. A rule that passes here and that Claude Code skips is skipped with a line on its stderr, as one typed into the
  file would be.
