import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useFormatters } from "@/features/settings/useFormatters";
import type { Turn } from "@/ipc/bindings";

import { firstLine } from "./rewindBlock";

/**
 * The person's messages to rewind to, opened by `/rewind` in the style of the command palette
 * (ADR 0071): the newest first, each by its first line and time, filtered by what is typed. A
 * message sent before Arden Code kept what a rewind needs is listed, dimmed, with that reason.
 * Left without a choice, it gives the focus back to `returnFocusTo`; a choice leaves the focus to
 * the dialog it opens (#291).
 */
export function RewindList({
  turns,
  returnFocusTo,
  onChoose,
  onClose,
}: {
  turns: readonly Turn[];
  returnFocusTo: Element | null;
  onChoose: (turnId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const chosen = useRef(false);
  const formatters = useFormatters();
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  // A turn the agent started by itself has no message to go back before (ADR 0077).
  const shown = turns
    .toReversed()
    .filter((turn) => turn.origin.kind === "message" && turn.prompt.toLowerCase().includes(wanted));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="top-[20%] translate-y-0 gap-0 overflow-hidden p-0 shadow-lg sm:max-w-[40rem]"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (chosen.current) return;
          if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) {
            returnFocusTo.focus();
          }
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("sessions.rewind.list.title")}</DialogTitle>
          <DialogDescription>{t("sessions.rewind.list.description")}</DialogDescription>
        </DialogHeader>
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={t("sessions.rewind.list.placeholder")}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList aria-label={t("sessions.rewind.list.label")}>
            <CommandEmpty>{t("sessions.rewind.list.empty")}</CommandEmpty>
            {shown.map((turn) => {
              const line = firstLine(turn.prompt);
              const time = formatters.dateTime(new Date(turn.startedAt));
              const usable = turn.canRewind;
              return (
                <CommandItem
                  key={turn.id}
                  value={turn.id}
                  disabled={!usable}
                  // The message and its time, apart; a dimmed row is named by all it shows, its
                  // reason too (WCAG 2.5.3).
                  {...(usable
                    ? { "aria-label": t("sessions.rewind.list.item", { message: line, time }) }
                    : {})}
                  onSelect={() => {
                    chosen.current = true;
                    onChoose(turn.id);
                  }}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{line}</span>
                    {usable ? null : (
                      <span className="text-xs text-muted-foreground">
                        {t("sessions.rewind.blocked.noIds")}
                      </span>
                    )}
                  </span>{" "}
                  <time
                    dateTime={turn.startedAt}
                    className="ms-auto shrink-0 text-xs text-muted-foreground"
                  >
                    {time}
                  </time>
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
