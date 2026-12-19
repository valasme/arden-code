import { FileMinusIcon, FilePenIcon, FilePlusIcon } from "lucide-react";
import { use } from "react";
import { useTranslation } from "react-i18next";

import { ChangedLines } from "@/features/changes/ChangedLines";
import type { ChangeBody, FileChangeKind } from "@/ipc/bindings";
import { useDisclosure } from "@/lib/disclosure";
import { cn } from "@/lib/utils";

import { TranscriptViewContext } from "../transcriptView";
import { DisclosureChevron } from "./DisclosureChevron";
import { itemLine } from "./itemLine";

const icons = { created: FilePlusIcon, modified: FilePenIcon, deleted: FileMinusIcon } as const;

interface FileChangeItemProps {
  path: string;
  change: FileChangeKind;
  added: number;
  removed: number;
  /** What the change opens to. None for a notebook edit, or one saved before lines were kept. */
  body: ChangeBody | null;
}

/**
 * A file the agent created, changed or deleted, with how many lines were added and removed. It
 * opens to the lines of this edit alone, drawn as Changes draws them: folded until the person opens
 * it, and open in the Verbose view, as a tool's output is (ADR 0073).
 */
export function FileChangeItem({ path, change, added, removed, body }: FileChangeItemProps) {
  const { t } = useTranslation();
  const verbose = use(TranscriptViewContext) === "verbose";
  const disclosure = useDisclosure(verbose);
  const Icon = icons[change];

  const line = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
      {/* In a narrow session view the path takes a line, and how it changed and its lines the
          next one (ADR 0106). */}
      <span className="flex min-w-0 flex-1 items-center gap-2 narrow:flex-wrap narrow:gap-y-0">
        <span className="text-muted-foreground">{t(`items.file.${change}`)}</span>
        <code className="min-w-0 flex-1 truncate narrow:order-first narrow:basis-full">{path}</code>
        <span className="shrink-0 tabular-nums text-muted-foreground narrow:ms-auto">
          <span aria-hidden>
            +{added} −{removed}
          </span>
          <span className="sr-only">{t("items.file.lines", { added, removed })}</span>
        </span>
      </span>
    </>
  );

  if (!body) {
    return (
      <div data-item="fileChange" className={cn(itemLine, "flex min-h-8 items-center gap-2")}>
        {line}
      </div>
    );
  }
  return (
    <details {...disclosure} data-item="fileChange" className={cn(itemLine, "group")}>
      <summary className="flex min-h-8 list-none items-center gap-2 select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
        <DisclosureChevron />
        {line}
      </summary>
      <div className="mt-1 mb-0.5 rounded-sm border border-border">
        <ChangedLines body={body} label={path} />
      </div>
    </details>
  );
}
