import { createFileRoute, notFound } from "@tanstack/react-router";

import { HooksTab } from "@/features/claudeCode/HooksTab";
import { MemoryTab } from "@/features/claudeCode/MemoryTab";
import { PermissionsTab } from "@/features/claudeCode/PermissionsTab";
import { SkillsTab } from "@/features/claudeCode/SkillsTab";
import { isClaudeCodeTab } from "@/features/claudeCode/tabs";

export const Route = createFileRoute("/claude/$tab")({
  beforeLoad: ({ params }) => {
    if (!isClaudeCodeTab(params.tab)) throw notFound();
  },
  component: ClaudeCodeTabPage,
});

/** A tab of the Claude Code page. */
function ClaudeCodeTabPage() {
  const { tab } = Route.useParams();
  // beforeLoad has already turned away tabs that do not exist.
  if (!isClaudeCodeTab(tab)) return null;
  switch (tab) {
    case "memory": {
      return <MemoryTab />;
    }
    case "permissions": {
      return <PermissionsTab />;
    }
    case "hooks": {
      return <HooksTab />;
    }
    case "skills": {
      return <SkillsTab />;
    }
  }
  return null;
}
