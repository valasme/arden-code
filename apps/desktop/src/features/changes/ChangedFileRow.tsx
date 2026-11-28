import {
  ChevronRightIcon,
  FileMinusIcon,
  FilePenIcon,
  FilePlusIcon,
  FileSymlinkIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { ChangedFile, ChangeLine } from "@/ipc/bindings";
import { cn } from "@/lib/utils";

const icons = {
  created: FilePlusIcon,
  modified: FilePenIcon,
  deleted: FileMinusIcon,
  renamed: FileSymlinkIcon,
} as const;

/** Each line starts with what it is, so color is never the only sign (ADR 0070). */
const markers = { added: "+", removed: "−", context: " " } as const;

const tints = {
  added: "bg-line-added",
  removed: "bg-line-removed",
  context: "",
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
          className={cn(
            "size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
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
        <span aria-hidden className="shrink-0 tabular-nums text-muted-foreground">
          +{file.added} −{file.removed}
        </span>
      </button>
      {/* Read after the name, as the row's description: where it was, and the lines. */}
      <span id={detailsId} hidden>
        {[
          file.oldPath === null ? null : t("changes.from", { path: file.oldPath }),
          t("items.file.lines", { added: file.added, removed: file.removed }),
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
          <FileBody file={file} />
        </div>
      ) : null}
    </li>
  );
}

function FileBody({ file }: { file: ChangedFile }) {
  const { t } = useTranslation();
  if (file.body.body === "binary") {
    return <p className="px-3 py-2 text-muted-foreground">{t("changes.binary")}</p>;
  }
  if (file.body.body === "tooLarge") {
    return <p className="px-3 py-2 text-muted-foreground">{t("changes.tooLarge")}</p>;
  }
  return (
    <div className="overflow-x-auto py-1 font-mono [font-variant-ligatures:none]">
      {file.body.hunks.map((hunk, index) => (
        // A file's hunks never move, so where each sits is who it is.
        // oxlint-disable-next-line react/no-array-index-key
        <div key={index} className="min-w-max">
          <p className="px-3 py-1 text-muted-foreground">{hunk.header}</p>
          {hunk.lines.map((line, lineIndex) => (
            // oxlint-disable-next-line react/no-array-index-key
            <Line key={lineIndex} line={line} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Line({ line }: { line: ChangeLine }) {
  return (
    <div data-line={line.kind} className={cn("whitespace-pre px-3", tints[line.kind])}>
      <span className="inline-block w-3 select-none">{markers[line.kind]}</span>
      {line.text}
    </div>
  );
}
