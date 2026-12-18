import { useEffect, type ReactNode } from "react";
import { FileIcon, FolderIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import type { FileMatch, SlashCommand } from "@/ipc/bindings";
import { cn } from "@/lib/utils";

import { sourceOf } from "./slashCommands";

/** The id of the option at a position of the list, for the text box to name as its active one. */
export const optionId = (listId: string, index: number) => `${listId}-${index}`;

/**
 * The list above the message box, for the word under the cursor (ADR 0042, ADR 0052): the slash
 * commands or the files that match it. The text box stays focused and names the active option, so
 * a click takes an option without moving the focus, and the active option is kept in view. While
 * the first answer is on its way, the list is empty and says nothing; while a newer one is, it is
 * marked busy (#308).
 */
export function MessageBoxList({
  id,
  label,
  none,
  options,
  active,
  updating = false,
  failed,
  onTake,
  onHover,
}: {
  id: string;
  /** What the list holds, for a screen reader. */
  label: string;
  /** What the list says when nothing matches. */
  none: string;
  /** Each option's key and what it shows, or null while the matches are on their way. */
  options: readonly { key: string; content: ReactNode }[] | null;
  /** The position of the highlighted option. */
  active: number;
  /** The options answer what was typed before, and the answer to what is typed now is coming. */
  updating?: boolean;
  /** The options could not be found: what to say, and how to ask again. */
  failed?: { said: string; retry: () => void } | undefined;
  onTake: (index: number) => void;
  onHover: (index: number) => void;
}) {
  const { t } = useTranslation();
  const activeId = optionId(id, active);
  // The arrow keys can move past the rows on screen: the list scrolls to the one they reach.
  useEffect(() => {
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const frame =
    "absolute inset-x-0 bottom-full z-10 max-h-64 overflow-auto rounded-lg border border-input bg-popover p-1 text-popover-foreground";
  if (failed) {
    return (
      <div id={id} data-message-box-list className={cn(frame, "flex items-center gap-2 px-3 py-1")}>
        <span className="text-xs text-muted-foreground">{failed.said}</span>
        <Button
          size="xs"
          variant="outline"
          className="ms-auto"
          // The text box keeps the focus.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={failed.retry}
        >
          {t("sessions.files.retry")}
        </Button>
      </div>
    );
  }
  return (
    <div
      id={id}
      data-message-box-list
      // The list a text box controls, which a native select cannot be.
      role="listbox"
      aria-label={label}
      aria-busy={updating || undefined}
      className={cn(frame, updating && "opacity-60")}
    >
      {options === null ? null : options.length === 0 ? (
        <div role="presentation" className="px-3 py-1.5 text-xs text-muted-foreground">
          {none}
        </div>
      ) : (
        options.map((option, index) => (
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the text box takes the keys for its options, which it names as active
          <div
            key={option.key}
            id={optionId(id, index)}
            role="option"
            aria-selected={index === active}
            // Marked as a menu library marks its highlighted row, for a contrast theme's outline.
            data-highlighted={index === active ? "" : undefined}
            // The text box keeps the focus and names the chosen option; a click never moves it.
            tabIndex={-1}
            className={cn(
              "flex cursor-pointer flex-col gap-0.5 px-3 py-1.5 text-sm",
              index === active && "bg-accent text-accent-foreground",
            )}
            onMouseDown={(event) => {
              // The box keeps the focus, whichever button goes down on a row.
              event.preventDefault();
            }}
            // Only the main button's click takes the row: a right or middle click does not (#308).
            onClick={() => {
              onTake(index);
            }}
            onMouseMove={() => {
              onHover(index);
            }}
          >
            {option.content}
          </div>
        ))
      )}
    </div>
  );
}

/** A slash command's row: its name, what it takes, where it comes from and what it does. */
export function SlashCommandRow({ command }: { command: SlashCommand }) {
  const { t } = useTranslation();
  // Each name has its own key, so the translations can be found and checked.
  const sourceNames = {
    builtin: t("sessions.slash.source.builtin"),
    mcp: t("sessions.slash.source.mcp"),
    skill: t("sessions.slash.source.skill"),
  };
  const source = sourceOf(command);
  return (
    <>
      <span className="flex items-baseline gap-2">
        <span className="font-mono text-xs">/{command.name}</span>
        {command.argumentHint ? (
          <span className="truncate font-mono text-xs text-muted-foreground">
            {command.argumentHint}
          </span>
        ) : null}
        <span className="ms-auto shrink-0 text-xs text-muted-foreground">
          {source.kind === "plugin" ? source.name : sourceNames[source.kind]}
        </span>
      </span>
      {command.description ? (
        <span className="line-clamp-2 text-xs text-muted-foreground">{command.description}</span>
      ) : null}
    </>
  );
}

/** A file's or folder's row: its path in the project, a folder marked as one. */
export function FileRow({ file }: { file: FileMatch }) {
  const { t } = useTranslation();
  const Icon = file.folder ? FolderIcon : FileIcon;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
      <span className="truncate font-mono text-xs">{file.path}</span>
      {file.folder ? <span className="sr-only"> {t("sessions.files.folder")}</span> : null}
    </span>
  );
}
