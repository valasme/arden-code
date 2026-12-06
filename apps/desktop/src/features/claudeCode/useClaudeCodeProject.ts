import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";

import {
  latestProjectId,
  PLAYGROUND_ID,
  projectOfSessionAt,
} from "@/features/sessions/sessionList";
import type { Project } from "@/ipc/bindings";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { useSettingsPageStore } from "@/state/settingsPage";

/**
 * The project the Claude Code page shows (ADR 0079): the one it was opened on, as by `/memory`,
 * else the project of the session the person came from, else the latest session's, else the
 * Playground. Choosing another puts it in the page's address, so that Back and Forward keep it.
 */
export function useClaudeCodeProject() {
  const navigate = useNavigate();
  const { project: asked } = useSearch({ from: "/claude" });
  const returnTo = useSettingsPageStore((state) => state.returnTo);
  const { data: list = noSessions } = useQuery(sessionListQuery);
  const listed = (id: string | undefined) =>
    id !== undefined && list.projects.some((listing) => listing.project.id === id) ? id : undefined;
  const projectId =
    listed(asked) ??
    listed(projectOfSessionAt(list, returnTo)) ??
    latestProjectId(list) ??
    PLAYGROUND_ID;
  const project: Project | undefined = list.projects.find(
    (listing) => listing.project.id === projectId,
  )?.project;

  const choose = (id: string) => {
    void navigate({ to: ".", search: (previous) => ({ ...previous, project: id }) });
  };

  return { projectId, project, list, choose };
}
