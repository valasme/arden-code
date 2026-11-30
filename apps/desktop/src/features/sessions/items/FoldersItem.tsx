import { useTranslation } from "react-i18next";

import type { FolderChange } from "@/ipc/bindings";

/**
 * A line at the start of a reply that says how the session's folders changed since the last
 * message, or that an added folder is not there (ADR 0074). Drawn as a status marker is.
 */
export function FoldersItem({ change }: { change: FolderChange }) {
  const { t } = useTranslation();
  const text =
    change.kind === "moved"
      ? t("items.folders.moved", { project: change.project })
      : t(`items.folders.${change.kind}`, { folder: change.folder });

  return (
    <p className="my-3 flex items-center gap-3 text-xs text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="min-w-0 break-all">{text}</span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </p>
  );
}
