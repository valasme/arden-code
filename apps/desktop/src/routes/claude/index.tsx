import { createFileRoute, redirect } from "@tanstack/react-router";

import { firstClaudeCodeTab } from "@/features/claudeCode/tabs";

/** /claude opens the first tab, on the project it was asked for. */
export const Route = createFileRoute("/claude/")({
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/claude/$tab", params: { tab: firstClaudeCodeTab }, search });
  },
});
