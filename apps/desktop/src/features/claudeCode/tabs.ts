/**
 * The tabs of the Claude Code page, in the order they are listed (ADR 0079, plan section 6.14).
 * Permissions and Skills come with their own issues, before and after Hooks.
 */
export const claudeCodeTabs = ["memory", "hooks"] as const;

export type ClaudeCodeTab = (typeof claudeCodeTabs)[number];

export function isClaudeCodeTab(value: string): value is ClaudeCodeTab {
  return (claudeCodeTabs as readonly string[]).includes(value);
}

/** The tab the page opens at. */
export const firstClaudeCodeTab: ClaudeCodeTab = "memory";
