import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { addedFoldersQuery } from "@/ipc/queries";

import type { FoldersBlocked } from "./SessionFolders";

/** Whether an added folder is there, as far as the list knows. */
type Presence = "checking" | "present" | "missing" | "unknown";

/** Says a folder is being looked for, or is not there; nothing when it is, or when unknown. */
function PresenceLabel({ presence }: { presence: Presence }) {
  const { t } = useTranslation();
  if (presence === "checking") {
    return <span className="shrink-0 text-muted-foreground">{t("sessions.folders.checking")}</span>;
  }
  if (presence === "missing") {
    return <span className="shrink-0 text-destructive">{t("sessions.folders.notFound")}</span>;
  }
  return null;
}

interface AddedFoldersProps {
  sessionId: string;
  /** The session's added folders, by their full paths. */
  folders: readonly string[];
  /**
   * Takes one away, by its full path, settling once it did or the person kept it. It says itself
   * what went wrong.
   */
  onRemove: (folder: string) => Promise<unknown>;
  /** Why the folders cannot change now, if they cannot (#298). */
  blocked: FoldersBlocked | null;
}

/**
 * "+2 folders" in a session's header, after its project, opening to the added folders, each with
 * Remove, and marked when it is not there (ADR 0074): while that is being checked each says so, and
 * a check that failed says so once, with Check again, and marks no folder (#314). Nothing for a
 * session with none. One folder is removed at a time: while one is, and while the folders cannot
 * change, Remove does nothing and says why (#298). A click or the focus going elsewhere, such as to the question whether to
 * stop background work, leaves the list open while a Remove waits, so that Cancel brings the
 * person back to the folder (ADR 0080); Escape still closes it.
 */
export function AddedFolders({ sessionId, folders, onRemove, blocked }: AddedFoldersProps) {
  const { t } = useTranslation();
  const listId = useId();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  /** The folder being removed, if one is. */
  const [removing, setRemoving] = useState<string | undefined>(undefined);
  // Whether each is there is asked each time the list opens, as a drive can come and go.
  const states = useQuery({ ...addedFoldersQuery(sessionId), enabled: open });
  if (folders.length === 0) return null;
  /** What the list knows of whether a folder is there: nothing is claimed it does not know (#314). */
  const presence = (folder: string): Presence => {
    if (states.isFetching) return "checking";
    if (states.isError) return "unknown";
    const state = states.data?.find((candidate) => candidate.path === folder);
    if (state === undefined) return "unknown";
    return state.found ? "present" : "missing";
  };
  const checkFailed = states.isError && !states.isFetching;

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        const elsewhere = details.reason === "outside-press" || details.reason === "focus-out";
        if (removing !== undefined && elsewhere) details.cancel();
        else setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0 font-normal text-muted-foreground tabular-nums"
          />
        }
      >
        {t("sessions.folders.count", { count: folders.length })}
      </PopoverTrigger>
      <PopoverContent aria-labelledby={listId} className="flex w-96 flex-col gap-2">
        <h2 id={listId} className="text-xs font-semibold">
          {t("sessions.folders.list")}
        </h2>
        {blocked ? (
          <p id={reasonId} className="text-xs text-muted-foreground">
            {t(`sessions.folders.blocked.${blocked}`)}
          </p>
        ) : null}
        {checkFailed ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1">{t("sessions.folders.checkFailed")}</span>
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                void states.refetch();
              }}
            >
              {t("sessions.folders.checkAgain")}
            </Button>
          </p>
        ) : null}
        <ul aria-labelledby={listId} className="flex flex-col gap-1">
          {folders.map((folder) => (
            <li key={folder} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 break-all">{folder}</span>
              <PresenceLabel presence={presence(folder)} />
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("sessions.folders.remove", { folder })}
                // Not disabled: the focus stays on it while its removal waits (ADR 0080).
                aria-disabled={blocked !== null || removing !== undefined ? true : undefined}
                aria-describedby={blocked ? reasonId : undefined}
                className="aria-disabled:cursor-default aria-disabled:opacity-50"
                onClick={() => {
                  if (blocked !== null || removing !== undefined) return;
                  setRemoving(folder);
                  // It says itself what went wrong.
                  void onRemove(folder).finally(() => {
                    setRemoving(undefined);
                  });
                }}
              >
                <XIcon aria-hidden className="size-3.5" strokeWidth={1.5} />
              </Button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
