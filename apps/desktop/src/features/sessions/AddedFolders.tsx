import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { addedFoldersQuery } from "@/ipc/queries";

interface AddedFoldersProps {
  sessionId: string;
  /** The session's added folders, by their full paths. */
  folders: readonly string[];
  /** Takes one away, by its full path, settling once it did or the person kept it. */
  onRemove: (folder: string) => Promise<unknown>;
}

/**
 * "+2 folders" in a session's header, after its project, opening to the added folders, each with
 * Remove, and marked when it is not there (ADR 0074). Nothing for a session with none. The list
 * stays open while a Remove waits for an answer, such as whether to stop background work, so that
 * Cancel brings the person back to the folder (ADR 0080).
 */
export function AddedFolders({ sessionId, folders, onRemove }: AddedFoldersProps) {
  const { t } = useTranslation();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  // Whether each is there is asked each time the list opens, as a drive can come and go.
  const { data: states = [] } = useQuery({ ...addedFoldersQuery(sessionId), enabled: open });
  if (folders.length === 0) return null;
  const found = (folder: string) => states.find((state) => state.path === folder)?.found ?? true;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next || !removing) setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0 font-normal text-muted-foreground tabular-nums"
        >
          {t("sessions.folders.count", { count: folders.length })}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-labelledby={listId} className="flex w-96 flex-col gap-2">
        <h2 id={listId} className="text-xs font-semibold">
          {t("sessions.folders.list")}
        </h2>
        <ul aria-labelledby={listId} className="flex flex-col gap-1">
          {folders.map((folder) => (
            <li key={folder} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 break-all">{folder}</span>
              {found(folder) ? null : (
                <span className="shrink-0 text-destructive">{t("sessions.folders.notFound")}</span>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("sessions.folders.remove", { folder })}
                onClick={() => {
                  setRemoving(true);
                  void onRemove(folder).finally(() => {
                    setRemoving(false);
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
