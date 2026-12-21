import { cn } from "cn";
import { EllipsisIcon, HistoryIcon } from "lucide-react";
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
 * can still be reached by keyboard, so the reason is read with it.
 */
export function TurnMenu({
  prompt,
  blocked,
  onRewind,
  open,
  onFirstItem,
  onOpenChange,
}: {
  prompt: string;
  blocked: RewindBlock | null;
  onRewind: () => void;
  /** Whether the menu is open: it also opens from a right click on the message (#237). */
  open: boolean;
  /** Whether that was from the keyboard, so it starts on its first item. */
  onFirstItem: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const label = t("sessions.turnMenu.label", { message: firstLine(prompt) });

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      {/* An icon-only button shows its name in a tooltip (plan §6). */}
      <TooltipProvider delay={500}>
        <Tooltip>
          <DropdownMenuTrigger
            render={
              <TooltipTrigger
                aria-label={label}
                className="grid size-6 place-items-center rounded-sm text-muted-foreground opacity-0 group-focus-within/turn:opacity-100 group-hover/turn:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 data-popup-open:opacity-100 forced-colors:opacity-100"
              />
            }
          >
            <EllipsisIcon aria-hidden className="size-4" strokeWidth={1.5} />
          </DropdownMenuTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenuContent
        align="end"
        onFirstItem={onFirstItem}
        className="max-w-[min(18rem,var(--available-width))] min-w-48"
      >
        <DropdownMenuItem
          disabled={blocked !== null}
          className="flex-col items-start gap-0.5 data-disabled:pointer-events-auto data-disabled:opacity-100"
          onChoose={onRewind}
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
