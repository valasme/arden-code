import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { TrustDialog } from "@/features/sessions/TrustDialog";
import { type AppError, commands, type Project } from "@/ipc/bindings";
import { sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useRepliesStore } from "@/state/replies";

import { ChangedFileRow } from "./ChangedFileRow";
import { changesQuery, useChanges } from "./useChanges";

/** Where Git can be had, for a computer without it. */
const gitDownloadUrl = "https://git-scm.com/downloads";

/** The project of the open session, if a session is open. */
function useOpenProject(): Project | undefined {
  const sessionId = useRepliesStore((state) => state.sessionId);
  const { data: session } = useQuery({
    ...sessionQuery(sessionId ?? ""),
    enabled: sessionId !== undefined,
  });
  const { data: list } = useQuery(sessionListQuery);
  if (sessionId === undefined || session === undefined) return undefined;
  return list?.projects.find(({ project }) => project.id === session.projectId)?.project;
}

/**
 * Changes, the inspector's view of the open session's project as Git sees it (ADR 0070): each
 * changed file, opening to its lines, with Refresh. It only shows; nothing is staged or undone.
 */
export function ChangesPane({ shown }: { shown: boolean }) {
  const { t } = useTranslation();
  const project = useOpenProject();
  const changes = useChanges(project?.id, shown);
  useReadAgain(changes.refetch, shown && project !== undefined);

  return (
    <>
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{t("changes.title")}</h2>
        <TooltipProvider delayDuration={500}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("changes.refresh")}
                disabled={project === undefined}
                onClick={() => {
                  void changes.refetch();
                }}
              >
                <RefreshCwIcon
                  aria-hidden
                  className={cn(
                    "size-3.5 motion-reduce:animate-none",
                    changes.isFetching && "animate-spin",
                  )}
                  strokeWidth={1.5}
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("changes.refresh")}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={changes.isFetching}>
        {project === undefined ? (
          <Quiet>{t("changes.empty.noSession")}</Quiet>
        ) : changes.error ? (
          <Problem error={toAppError(changes.error)} />
        ) : changes.data === undefined ? null : changes.data.state === "files" ? (
          changes.data.files.length === 0 ? (
            <Quiet>{t("changes.empty.none")}</Quiet>
          ) : (
            <ul aria-label={t("changes.list")} className="py-1">
              {changes.data.files.map((file) => (
                <ChangedFileRow key={file.path} file={file} />
              ))}
            </ul>
          )
        ) : changes.data.state === "notARepository" ? (
          <Quiet>{t("changes.empty.notARepository")}</Quiet>
        ) : changes.data.state === "gitMissing" ? (
          <GitMissing />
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

function Quiet({ children }: { children: ReactNode }) {
  return <p className="p-4 text-xs text-muted-foreground">{children}</p>;
}

function GitMissing() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-start gap-2 p-4">
      <p className="text-xs text-muted-foreground">{t("changes.empty.gitMissing")}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          commands.openLink(gitDownloadUrl, false).catch((error: unknown) => {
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
  const [asking, setAsking] = useState(false);

  return (
    <div className="flex flex-col items-start gap-2 p-4">
      <p className="text-xs text-muted-foreground">{t("changes.empty.untrusted")}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setAsking(true);
        }}
      >
        {t("changes.trust")}
      </Button>
      {asking ? (
        <TrustDialog
          name={project.name}
          path={project.path}
          onAnswer={(trusted) => {
            setAsking(false);
            if (!trusted) return;
            commands
              .trustProject(project.id)
              .then(async () => {
                await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
                await queryClient.invalidateQueries({
                  queryKey: changesQuery(project.id).queryKey,
                });
              })
              .catch((failure: unknown) => {
                showErrorToast(toAppError(failure));
              });
          }}
        />
      ) : null}
    </div>
  );
}

/** Why Git could not read the project: what happened, what to do, and the code. */
function Problem({ error }: { error: AppError }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex items-start gap-2 p-4 text-xs">
      <CircleAlertIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-destructive"
        strokeWidth={1.5}
      />
      <div className="flex min-w-0 flex-col gap-1 break-words">
        <p className="font-medium">{t(`errors.${error.code}.what`)}</p>
        <p className="text-muted-foreground">{t(`errors.${error.code}.action`)}</p>
        <p className="text-2xs text-muted-foreground">{error.code}</p>
      </div>
    </div>
  );
}
