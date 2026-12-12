import {
  ChevronRightIcon,
  CopyIcon,
  FileMinusIcon,
  FilePenIcon,
  FilePlusIcon,
  FileSymlinkIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import type { ChangedFile, ChangeNote } from "@/ipc/bindings";
import { writeClipboard } from "@/lib/clipboard";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";

import { ChangedLines } from "./ChangedLines";

const icons = {
  created: FilePlusIcon,
  modified: FilePenIcon,
  deleted: FileMinusIcon,
  renamed: FileSymlinkIcon,
} as const;

/**
 * One changed file in Changes: how it changed, its path and the lines added and removed, as a
 * button that opens its changed lines beneath it.
 */
export function ChangedFileRow({
  file,
  defaultOpen = false,
}: {
  file: ChangedFile;
  /** Opened from the start, as the design system page shows one. */
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const regionId = useId();
  const detailsId = useId();
  const Icon = icons[file.kind];

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? regionId : undefined}
        aria-describedby={detailsId}
        onClick={() => {
          setOpen((was) => !was);
        }}
        className="flex min-h-8 w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-sidebar-accent forced-colors:hover:underline"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 text-muted-foreground", open && "rotate-90")}
          strokeWidth={1.5}
        />
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        <span className="sr-only">{t(`changes.kind.${file.kind}`)}</span>
        <span className="min-w-0 flex-1 truncate font-mono">
          {file.path}
          {file.oldPath === null ? null : (
            <span aria-hidden className="text-muted-foreground">
              {" ← "}
              {file.oldPath}
            </span>
          )}
        </span>
        {file.stagedOnly ? (
          <span
            aria-hidden
            className="shrink-0 rounded-sm border border-border px-1 text-muted-foreground"
          >
            {t("changes.staged")}
          </span>
        ) : null}
        <span aria-hidden className="shrink-0 tabular-nums text-muted-foreground">
          +{file.added ?? "?"} −{file.removed}
        </span>
      </button>
      {/* Read after the name, as the row's description: where it was, and the lines. */}
      <span id={detailsId} hidden>
        {[
          file.oldPath === null ? null : t("changes.from", { path: file.oldPath }),
          file.stagedOnly ? t("changes.stagedOnly") : null,
          file.added === null
            ? t("changes.uncounted")
            : t("items.file.lines", { added: file.added, removed: file.removed }),
        ]
          .filter((part) => part !== null)
          .join(", ")}
      </span>
      {open ? (
        <div
          id={regionId}
          role="region"
          aria-label={file.path}
          className="border-y border-sidebar-border text-xs"
        >
          {/* The row cuts a long path short: here it is whole, and can be copied. */}
          <div className="flex items-start gap-1 py-1 pr-1.5 pl-3">
            <p className="min-w-0 flex-1 py-1 font-mono break-all">
              {file.path}
              {file.oldPath === null ? null : (
                <span className="block text-muted-foreground">
                  {t("changes.from", { path: file.oldPath })}
                </span>
              )}
            </p>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("changes.copyPath")}
              title={t("changes.copyPath")}
              onClick={() => {
                writeClipboard(file.path)
                  .then(() => toast.success(t("changes.pathCopied")))
                  .catch((error: unknown) => {
                    showErrorToast(toAppError(error));
                  });
              }}
            >
              <CopyIcon aria-hidden className="size-3.5" strokeWidth={1.5} />
            </Button>
          </div>
          {file.stagedOnly ? (
            <p className="px-3 pb-1 text-muted-foreground">{t("changes.stagedOnlyNote")}</p>
          ) : null}
          {file.note === null ? null : (
            <p className="px-3 pb-1 text-muted-foreground">
              <NoteText note={file.note} />
            </p>
          )}
          <ChangedLines body={file.body} />
        </div>
      ) : null}
    </li>
  );
}

/** What changed about a file besides its lines, in a sentence. */
function NoteText({ note }: { note: ChangeNote }) {
  const { t } = useTranslation();
  if (note.note === "executable") {
    return note.now ? t("changes.note.executable") : t("changes.note.notExecutable");
  }
  return t("changes.note.typeChanged", {
    from: t(`changes.entry.${note.from}`),
    to: t(`changes.entry.${note.to}`),
  });
}
