import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorNote } from "@/components/ErrorNote";
import { Button } from "@/components/ui/button";
import { useUnavailableAgents } from "@/features/sessions/useUnavailableAgents";
import { commands, type MemoryFile } from "@/ipc/bindings";
import { memoryFilesQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useFormatters } from "@/features/settings/useFormatters";
import { matchesSearch } from "@/lib/search";
import { useClaudeCodePageStore } from "@/state/claudeCodePage";

import { useClaudeCodeProject } from "./useClaudeCodeProject";

/** The name of a file, after the last slash of either kind. */
function fileName(path: string): string {
  return path.split(/[\\/]/u).at(-1) ?? path;
}

/** Reads again each time the window gets the focus back: the person may have edited a file. */
function useReadOnFocus(refetch: () => Promise<unknown>) {
  useEffect(() => {
    const readAgain = () => {
      void refetch();
    };
    globalThis.addEventListener("focus", readAgain);
    return () => {
      globalThis.removeEventListener("focus", readAgain);
    };
  }, [refetch]);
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
  const [creating, setCreating] = useState<MemoryFile | null>(null);
  useReadOnFocus(memory.refetch);

  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: memoryFilesQuery(projectId).queryKey });
  const openFile = useMutation({
    mutationFn: (path: string) => commands.openMemoryFile(projectId, path),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
    onSettled: readAgain,
  });
  const openFolder = useMutation({
    mutationFn: (folder: string) => commands.openAutoMemoryFolder(projectId, folder),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
    onSettled: readAgain,
  });

  const untrusted = project?.kind === "folder" && !project.trusted;
  const data = memory.data;
  const kindName = useKindName();
  const shown = (data?.files ?? []).filter((file) =>
    matchesSearch({ label: kindName(file), description: file.path }, search),
  );
  // Creating CLAUDE.md or CLAUDE.local.md stops Claude Code reading the project's AGENTS.md.
  const open = (file: MemoryFile) => {
    const hidesAgentsMd = file.kind === "project" || file.kind === "local";
    if (!file.exists && hidesAgentsMd && data?.agentsMd) setCreating(file);
    else openFile.mutate(file.path);
  };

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
              if (data.autoMemoryFolder) openFolder.mutate(data.autoMemoryFolder);
            }}
          >
            <FolderOpenIcon aria-hidden strokeWidth={1.5} />
            {t("claudeCode.memory.openFolder")}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={creating !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setCreating(null);
        }}
        title={t("claudeCode.memory.agentsMd.title", {
          name: creating ? fileName(creating.path) : "",
        })}
        description={t("claudeCode.memory.agentsMd.description")}
        confirmLabel={t("claudeCode.memory.agentsMd.confirm")}
        onConfirm={() => {
          if (creating) openFile.mutate(creating.path);
          setCreating(null);
        }}
      />
    </div>
  );
}
