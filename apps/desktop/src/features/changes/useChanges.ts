import { queryOptions, useQuery } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";

import { commands } from "@/ipc/bindings";

/** A project's changes as Git sees them (ADR 0070), read again whenever they are asked for. */
export const changesQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["project-changes", projectId],
    queryFn: () => commands.projectChanges(projectId),
    // Git is the source of truth: every look reads it again, and nothing watches the folder.
    staleTime: 0,
    retry: false,
  });

/**
 * The changes of `projectId` while Changes is on screen, read when it comes into view. Nothing
 * while it is hidden or no session is open.
 */
export function useChanges(projectId: string | undefined, shown: boolean) {
  return useQuery({
    ...changesQuery(projectId ?? ""),
    enabled: isTauri() && shown && projectId !== undefined,
    // The window getting the focus back is heard by ChangesPane: the web engine's visibility does
    // not change when the person comes back from another window.
    refetchOnWindowFocus: false,
  });
}
