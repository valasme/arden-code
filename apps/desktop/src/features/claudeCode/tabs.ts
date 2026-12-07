/**
 * The tabs of the Claude Code page, in the order they are listed (ADR 0079, plan section 6.14).
 * Skills comes with its own issue, after Hooks.
 */
export const claudeCodeTabs = ["memory", "permissions", "hooks"] as const;

export type ClaudeCodeTab = (typeof claudeCodeTabs)[number];

export function isClaudeCodeTab(value: string): value is ClaudeCodeTab {
  return (claudeCodeTabs as readonly string[]).includes(value);
}

/** The tab the page opens at. */
export const firstClaudeCodeTab: ClaudeCodeTab = "memory";
