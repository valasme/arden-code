import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { ArrivesWhole } from "@/components/OpensInPlace";
import { RowList } from "@/components/RowList";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useTrustGate } from "@/features/sessions/useTrustGate";
import { commands, type Project } from "@/ipc/bindings";
import { sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useRepliesStore } from "@/state/replies";

import { ChangedFileRow } from "./ChangedFileRow";
import { changesQuery, useChanges } from "./useChanges";

/**
 * The project of the open session, once it has been read: whether it is still being read, and what
 * went wrong reading it.
 */
function useOpenProject(): { project?: Project | undefined; reading: boolean; error: unknown } {
  const sessionId = useRepliesStore((state) => state.sessionId);
  const session = useQuery({
    ...sessionQuery(sessionId ?? ""),
    enabled: sessionId !== undefined,
  });
  const list = useQuery(sessionListQuery);
  if (sessionId === undefined) return { reading: false, error: null };
  const error = session.error ?? list.error;
  if (session.data === undefined || list.data === undefined) {
    return { reading: error === null, error };
  }
  const project = list.data.projects.find(
    (entry) => entry.project.id === session.data.projectId,
  )?.project;
  return { project, reading: false, error: null };
}

/**
 * Changes, the inspector's view of the open session's project as Git sees it (ADR 0070): each
 * changed file, opening to its lines, with Refresh. It only shows; nothing is staged or undone. With
 * `onClose`, its header closes the inspector too.
 */
export function ChangesPane({
  shown,
  onClose,
}: {
  shown: boolean;
  onClose?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const { project, reading, error } = useOpenProject();
  const changes = useChanges(project?.id, shown);
  useReadAgain(changes.refetch, shown && project !== undefined);
  const refresh = useRef<HTMLButtonElement>(null);

  return (
    <>
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{t("changes.title")}</h2>
        <TooltipProvider delay={500}>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  ref={refresh}
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("changes.refresh")}
                  disabled={project === undefined}
                  onClick={() => {
                    void changes.refetch();
                  }}
                />
              }
            >
              <RefreshCwIcon
                aria-hidden
                className={cn("size-3.5", changes.isFetching && "animate-spin")}
                strokeWidth={1.5}
              />
            </TooltipTrigger>
            <TooltipContent>{t("changes.refresh")}</TooltipContent>
          </Tooltip>
          {onClose ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("regions.closeInspector")}
                    onClick={onClose}
                  />
                }
              >
                <XIcon aria-hidden className="size-3.5" strokeWidth={1.5} />
              </TooltipTrigger>
              <TooltipContent>{t("regions.closeInspector")}</TooltipContent>
            </Tooltip>
          ) : null}
        </TooltipProvider>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={reading || changes.isFetching}>
        {error ? (
          <PaneError error={error} />
        ) : project === undefined ? null : changes.error ? (
          <PaneError error={changes.error} />
        ) : changes.data === undefined ? null : changes.data.state === "files" ? (
          <>
            <RowList
              // Another project's files are another list, where a row open in this one is not open.
              key={project.id}
              label={t("changes.list")}
              rows={changes.data.files}
              keyOf={(file) => file.path}
              whenGone={() => refresh.current}
              inPane
            >
              {(file) => <ChangedFileRow file={file} />}
            </RowList>
            {changes.data.files.length === 0 ? (
              <Quiet className="peer-not-empty:hidden">{t("changes.empty.none")}</Quiet>
            ) : null}
          </>
        ) : changes.data.state === "notARepository" ? (
          <Quiet>{t("changes.empty.notARepository")}</Quiet>
        ) : changes.data.state === "gitMissing" ? (
          <GitMissing installUrl={changes.data.installUrl} />
        ) : (
          <Untrusted project={project} />
        )}
      </div>
    </>
  );
}

/**
 * Reads Changes again, while `active`, when a reply in the open session ends and when the window
 * gets the focus back (ADR 0070). Nothing watches the folder.
 */
function useReadAgain(refetch: () => Promise<unknown>, active: boolean) {
  const busy = useRepliesStore((state) => state.busy);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && active) void refetch();
    wasBusy.current = busy;
  }, [busy, active, refetch]);

  useEffect(() => {
    const readAgain = () => {
      if (active) void refetch();
    };
    globalThis.addEventListener("focus", readAgain);
    return () => {
      globalThis.removeEventListener("focus", readAgain);
    };
  }, [active, refetch]);
}

/** Why there is nothing to show. It is all there is in the pane, so it is there at once. */
function PaneError({ error }: { error: unknown }) {
  return (
    <ArrivesWhole>
      <ErrorNote error={toAppError(error)} className="p-4 text-xs" />
    </ArrivesWhole>
  );
}

function Quiet({ className, children }: { className?: string; children: ReactNode }) {
  return <p className={cn("p-4 text-xs text-muted-foreground", className)}>{children}</p>;
}

/** Says Git isn't installed, with a button to `installUrl`, the page Settings → Git links to. */
function GitMissing({ installUrl }: { installUrl: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-start gap-2 p-4">
      <p className="text-xs text-muted-foreground">{t("changes.empty.gitMissing")}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          commands.openLink(installUrl, false).catch((error: unknown) => {
            showErrorToast(toAppError(error));
          });
        }}
      >
        {t("changes.getGit")}
      </Button>
    </div>
  );
}

/** An untrusted project: Trust… asks with the dialog Claude's first message uses (ADR 0039). */
function Untrusted({ project }: { project: Project }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { ask, dialog } = useTrustGate();

  return (
    <div className="flex flex-col items-start gap-2 p-4">
      <p className="text-xs text-muted-foreground">{t("changes.empty.untrusted")}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          void ask(project).then(async (trusted) => {
            if (trusted) {
              await queryClient.invalidateQueries({ queryKey: changesQuery(project.id).queryKey });
            }
          });
        }}
      >
        {t("changes.trust")}
      </Button>
      {dialog}
    </div>
  );
}
