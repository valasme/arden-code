import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import { useShortcutsOf } from "./CommandsProvider";
import { definitionOf, type CommandId } from "./registry";
import { formatShortcut } from "./shortcuts";

/**
 * A tooltip for the control that runs a command: the command's name and its shortcut, both read
 * from the registry so they can never disagree with what the shortcut does. A note, when the
 * control has one, says on a line of its own what else running it does.
 */
export function CommandTooltip({
  command,
  note,
  children,
}: {
  command: CommandId;
  note?: string | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { labelKey } = definitionOf(command);
  const shortcuts = useShortcutsOf(command);
  const name = (
    <>
      {t(labelKey)}
      {shortcuts[0] ? (
        <kbd className="ml-2 font-sans opacity-80">{formatShortcut(shortcuts[0])}</kbd>
      ) : null}
    </>
  );

  return (
    <TooltipProvider delayDuration={500}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        {note === undefined ? (
          <TooltipContent>{name}</TooltipContent>
        ) : (
          <TooltipContent className="flex-col items-start">
            <span>{name}</span>
            <span className="opacity-80">{note}</span>
          </TooltipContent>
        )}
      </Tooltip>
    </TooltipProvider>
  );
}
