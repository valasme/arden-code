# What a Thinking line can show

Checked 2026-12-25 for [#435](https://github.com/valasme/arden-code/issues/435).
These are published recordings, not a local authenticated run or a capture of the reported session.

## What came through stream-json

T3 Code [records the Agent SDK stream](https://github.com/pingdotgg/t3code/blob/171fe1ac27a7ba7cc0f89db3f9d53c154c66e6c6/apps/server/scripts/record-claude-agent-sdk-replay-fixture.ts).
Two Sonnet 4.6 examples show why the start of a block alone cannot tell the page what to draw.

- [Claude Code 2.1.355](https://github.com/pingdotgg/t3code/blob/171fe1ac27a7ba7cc0f89db3f9d53c154c66e6c6/apps/server/testkit/fixtures/claude_background_mcp_task/claude_transcript.ndjson)
  starts empty, streams words in `thinking_delta` events and repeats the text in the assistant block.
- [Claude Code 2.1.268](https://github.com/pingdotgg/t3code/blob/171fe1ac27a7ba7cc0f89db3f9d53c154c66e6c6/apps/server/testkit/fixtures/tool_call_denied_write/claude_transcript.ndjson)
  also starts empty. Both deltas and the final block have empty text. A token estimate is not text.

These runs used different prompts and settings. They do not isolate version or effort.
[Anthropic's API reference](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration)
distinguishes how much thinking happens from what is returned. A model can skip thinking.
Sonnet 5.6 defaults to omitted, Sonnet 4.6 to summarized. Omitted blocks can carry signatures
without words. Summaries can delay the answer, without changing the amount of thinking billed.

## What to request and what to call it

The [Python SDK changelog](https://github.com/anthropics/claude-agent-sdk-python/blob/main/CHANGELOG.md)
documents forwarding the display choice as `--thinking-display`.
[SDK issue 831](https://github.com/anthropics/claude-agent-sdk-python/issues/831) records CLI support
on 2.1.111, earlier than Arden Code's minimum 2.1.223. Ask for `summarized`, leave effort
and the decision to think alone. Describe Claude's text as a summary. Don't infer private reasoning
from signatures, estimates or empty blocks.

[Claude Code's changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
records the interactive opt-in `showThinkingSummaries` in 2.1.89 and collapsed summaries
with an expanded Ctrl+O transcript in 2.1.152. The desktop app offers transcript views
([ADR 0051](../adr/0051-transcript-views.md)). The launch observed in #435 is evidence for
the flag, not proof of what either app showed on that reply. A side-by-side comparison on
Sonnet 5.6 is still missing.
