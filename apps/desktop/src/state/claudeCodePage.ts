import { create } from "zustand";

interface ClaudeCodePageState {
  /** What is typed in the Claude Code page's search, in the sidebar. Empty lists everything. */
  query: string;
  setQuery: (query: string) => void;
}

/** What the Claude Code page's sidebar and its tabs share (ADR 0079). */
export const useClaudeCodePageStore = create<ClaudeCodePageState>()((set) => ({
  query: "",
  setQuery: (query) => {
    set({ query });
  },
}));

/** Whether a page belongs to the Claude Code page. */
export function isClaudeCodePage(pathname: string): boolean {
  return /^\/claude(?:\/|$)/u.test(pathname);
}
