import { cn } from "cn";
import { EllipsisIcon, HistoryIcon } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import { firstLine, type RewindBlock } from "./rewindBlock";

/**
 * The menu of one of the person's messages, with Rewind to here… (ADR 0071). When the message
 * cannot be rewound to now, the item stays in the menu, dimmed, and says why in its own words: it
 * can still be reached by keyboard, so the reason is read with it. The dialog opens once the menu has closed.
 */
export function TurnMenu({
  prompt,
  blocked,
  onRewind,
  open,
  onOpenChange,
}: {
  prompt: string;
  blocked: RewindBlock | null;
  onRewind: () => void;
  /** Whether the menu is open: it also opens from a right click on the message (#237). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const chosen = useRef(false);
  const label = t("sessions.turnMenu.label", { message: firstLine(prompt) });

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      {/* An icon-only button shows its name in a tooltip (plan §6). */}
      <TooltipProvider delayDuration={500}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={label}
                className="grid size-6 place-items-center rounded-sm text-muted-foreground opacity-0 group-focus-within/turn:opacity-100 group-hover/turn:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100 forced-colors:opacity-100"
              >
                <EllipsisIcon aria-hidden className="size-4" strokeWidth={1.5} />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenuContent
        align="end"
        className="w-auto max-w-72 min-w-48"
        onCloseAutoFocus={() => {
          if (!chosen.current) return;
          chosen.current = false;
          onRewind();
        }}
      >
        <DropdownMenuItem
          aria-disabled={blocked ? true : undefined}
          className="flex-col items-start gap-0.5 aria-disabled:cursor-default"
          onSelect={(event) => {
            if (blocked) {
              event.preventDefault();
              return;
            }
            chosen.current = true;
          }}
        >
          <span className={cn("flex items-center gap-2", blocked && "text-muted-foreground")}>
            <HistoryIcon aria-hidden className="size-4 text-muted-foreground" strokeWidth={1.5} />
            {t("sessions.rewind.menuItem")}
          </span>
          {blocked ? (
            <span className="ps-6 text-xs text-muted-foreground">
              {t(`sessions.rewind.blocked.${blocked}`)}
            </span>
          ) : null}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
