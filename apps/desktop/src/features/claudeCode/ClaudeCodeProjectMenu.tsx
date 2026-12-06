import { ProjectMenu } from "@/features/sessions/ProjectMenu";
import { projectsByUse } from "@/features/sessions/sessionList";
import { useOpenFolder } from "@/features/sessions/useOpenFolder";

import { useClaudeCodeProject } from "./useClaudeCodeProject";

/**
 * The project whose configuration the Claude Code page shows (ADR 0079): the message box's project
 * menu, with the Playground and Open folder.
 */
export function ClaudeCodeProjectMenu() {
  const { projectId, list, choose } = useClaudeCodeProject();
  const openFolder = useOpenFolder();

  return (
    <ProjectMenu
      projectId={projectId}
      projects={projectsByUse(list)}
      onChoose={choose}
      onOpenFolder={() => {
        void openFolder().then((opened) => {
          if (opened) choose(opened.id);
        });
      }}
    />
  );
}
