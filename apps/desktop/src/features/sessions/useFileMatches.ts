import { useQuery } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";

import { commands, type FileMatch } from "@/ipc/bindings";

/** What the list knows of the files that match what was typed after `@` (ADR 0052, #308). */
export interface FileMatches {
  /** The matches, or undefined until the first answer arrives and while there is no query. */
  files: FileMatch[] | undefined;
  /**
   * The matches shown are the answer to what was typed before, in the same project, while the
   * answer to the query now is on its way: they are shown, but none can be taken.
   */
  updating: boolean;
  /** The files could not be listed. */
  failed: boolean;
  /** Asks again, after a failure. */
  retry: () => void;
}

/**
 * The files of a project that match what was typed after `@` (ADR 0052), as Rust matches them,
 * asked for again as the query changes; the answer to the latest query wins.
 */
export function useFileMatches(projectId: string | undefined, query: string | null): FileMatches {
  const { data, isPlaceholderData, isError, refetch } = useQuery({
    queryKey: ["project-files", projectId, query],
    queryFn: () => commands.findFiles(projectId ?? "", query ?? ""),
    enabled: isTauri() && projectId !== undefined && query !== null,
    // Rust keeps the folder's listing and lists it again when it is old, so every opening asks.
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // While the next answer is on its way, the list keeps the last one instead of going blank,
    // but only the same project's: another project's files are never offered (#308).
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === projectId ? previous : undefined,
  });
  if (query === null) return { files: undefined, updating: false, failed: false, retry: () => {} };
  return {
    files: data,
    updating: isPlaceholderData,
    failed: isError,
    retry: () => {
      void refetch();
    },
  };
}
