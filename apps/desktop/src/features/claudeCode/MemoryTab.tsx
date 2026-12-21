import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpenIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorNote } from "@/components/ErrorNote";
import { Button } from "@/components/ui/button";
import { DialogPresence } from "@/components/ui/dialog";
import { useUnavailableAgents } from "@/features/sessions/useUnavailableAgents";
import { commands, type MemoryFile } from "@/ipc/bindings";
import { memoryFilesQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useSettledValue } from "@/lib/useSettledValue";
import { useFormatters } from "@/features/settings/useFormatters";
import { matchesSearch } from "@/lib/search";
import { useClaudeCodePageStore } from "@/state/claudeCodePage";

import { useClaudeCodeProject } from "./useClaudeCodeProject";
import { useReadOnFocus } from "./useReadOnFocus";

/** The name of a file, after the last slash of either kind. */
/** How long the status line waits for the list to settle before it says what is listed. */
const ANNOUNCE_DELAY_MS = 500;

function fileName(path: string): string {
  return path.split(/[\\/]/u).at(-1) ?? path;
}

/** The name of a memory file's kind, as the tab shows it and its search finds it. */
function useKindName() {
  const { t } = useTranslation();
  return (file: MemoryFile) => t(`claudeCode.memory.kinds.${file.kind}`);
}

/** One memory file: its kind, what it costs or that it is not there yet, its path, and Open. */
function MemoryRow({ file, onOpen }: { file: MemoryFile; onOpen: (file: MemoryFile) => void }) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const kindName = useKindName();
  const size = !file.exists
    ? t("claudeCode.memory.notCreated")
    : file.tokens === null
      ? null
      : t("claudeCode.memory.tokens", { tokens: formatters.tokens(file.tokens) });

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium">{kindName(file)}</span>
          {size === null ? null : <span className="text-xs text-muted-foreground">{size}</span>}
        </p>
        <p className="font-mono text-xs break-all text-muted-foreground">{file.path}</p>
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={t("claudeCode.memory.openLabel", { path: file.path })}
        onClick={() => {
          onOpen(file);
        }}
      >
        {t("claudeCode.memory.open")}
      </Button>
    </li>
  );
}

/**
 * The Memory tab (ADR 0079): the memory files Claude Code loads in the project, with their kind
 * and what each costs in tokens, and the user `CLAUDE.md`, the project `CLAUDE.md` and
 * `CLAUDE.local.md` as Not created while they are not there. Open opens a file in the person's
 * editor, creating it first when it is not there; Open auto memory folder opens where Claude keeps
 * its notes. It reads again when it opens, on a project change, on window focus and after Open.
 */
export function MemoryTab() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { projectId, project } = useClaudeCodeProject();
  const search = useClaudeCodePageStore((state) => state.query);
  const notInstalled = useUnavailableAgents().includes("claude");
  const memory = useQuery(memoryFilesQuery(projectId));
  // The file a confirmation asks about, with the project it was asked in: on another project it
  // is no longer asked.
  const [asking, setAsking] = useState<{ file: MemoryFile; projectId: string } | null>(null);
  const creating = asking?.projectId === projectId ? asking.file : null;
  const { refetch } = memory;
  // A read under way is waited for, not started again (ADR 0079).
  const readOnFocus = useCallback(() => refetch({ cancelRefetch: false }), [refetch]);
  useReadOnFocus(readOnFocus);

  // Each read again is of the project the action was taken in, whichever is shown by then.
  const readAgain = (of: { projectId: string }) =>
    queryClient.invalidateQueries({ queryKey: memoryFilesQuery(of.projectId).queryKey });
  const openFile = useMutation({
    mutationFn: (asked: { projectId: string; path: string }) =>
      commands.openMemoryFile(asked.projectId, asked.path),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
    onSettled: (_done, _error, asked) => readAgain(asked),
  });
  const openFolder = useMutation({
    mutationFn: (asked: { projectId: string; folder: string }) =>
      commands.openAutoMemoryFolder(asked.projectId, asked.folder),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
    onSettled: (_done, _error, asked) => readAgain(asked),
  });

  const untrusted = project?.kind === "folder" && !project.trusted;
  const data = memory.data;
  const kindName = useKindName();
  const shown = (data?.files ?? []).filter((file) =>
    matchesSearch({ label: kindName(file), description: file.path }, search),
  );
  // Creating CLAUDE.md or CLAUDE.local.md stops Claude Code reading the project's AGENTS.md, while
  // it reads it.
  const open = (file: MemoryFile) => {
    const hidesAgentsMd = file.kind === "project" || file.kind === "local";
    if (!file.exists && hidesAgentsMd && data?.agentsMd) setAsking({ file, projectId });
    else openFile.mutate({ projectId, path: file.path });
  };

  // What the status line says, once it settles: where the search's typing ended, not each letter.
  const announced = useSettledValue(
    memory.isFetching
      ? t("claudeCode.memory.reading")
      : data
        ? t("claudeCode.memory.count", { count: shown.length })
        : "",
    ANNOUNCE_DELAY_MS,
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t("claudeCode.memory.whenRead")}</p>
      {untrusted ? (
        <p className="text-sm text-muted-foreground">{t("claudeCode.memory.untrusted")}</p>
      ) : data && !data.counted ? (
        <p className="text-sm text-muted-foreground">
          {notInstalled ? t("claudeCode.memory.notInstalled") : t("claudeCode.memory.notCounted")}
        </p>
      ) : null}
      <p role="status" aria-label={t("claudeCode.memory.label")} className="sr-only">
        {announced}
      </p>
      {memory.isError ? <ErrorNote error={toAppError(memory.error)} className="text-sm" /> : null}
      {data === undefined ? (
        memory.isPending ? (
          <p className="text-sm text-muted-foreground">{t("claudeCode.memory.reading")}</p>
        ) : null
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("claudeCode.memory.noMatch")}</p>
      ) : (
        <ul
          aria-label={t("claudeCode.memory.label")}
          aria-busy={memory.isFetching}
          className="divide-y divide-border rounded-lg border border-border"
        >
          {shown.map((file) => (
            <MemoryRow key={file.path} file={file} onOpen={open} />
          ))}
        </ul>
      )}
      {data?.autoMemoryFolder ? (
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (data.autoMemoryFolder) {
                openFolder.mutate({ projectId, folder: data.autoMemoryFolder });
              }
            }}
          >
            <FolderOpenIcon aria-hidden strokeWidth={1.5} />
            {t("claudeCode.memory.openFolder")}
          </Button>
        </div>
      ) : null}
      <DialogPresence>
        {asking && creating ? (
          <ConfirmDialog
            open
            onOpenChange={(isOpen) => {
              if (!isOpen) setAsking(null);
            }}
            title={t("claudeCode.memory.agentsMd.title", {
              name: fileName(creating.path),
            })}
            description={t("claudeCode.memory.agentsMd.description")}
            confirmLabel={t("claudeCode.memory.agentsMd.confirm")}
            onConfirm={() => {
              openFile.mutate({ projectId: asking.projectId, path: creating.path });
            }}
          />
        ) : null}
      </DialogPresence>
    </div>
  );
}
