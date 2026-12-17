import { ChevronDownIcon, type LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The button of a choice in the message box's lower line (the agent, the project, the model, the
 * effort): a quiet button with an icon, what is chosen and a chevron, which fills in on hover and
 * while its menu is open (ADR 0045). The chevron says it opens a menu. Its accessible name says what
 * it chooses and what is chosen. On a line narrower than it, it narrows and cuts its value short
 * rather than spill out of the line (#327).
 */
export function ChoiceButton({
  icon: Icon,
  value,
  className,
  ...props
}: ComponentProps<typeof Button> & { icon: LucideIcon; value: string }) {
  return (
    <Button
      variant="ghost"
      size="xs"
      className={cn("max-w-full min-w-0 shrink font-normal text-foreground", className)}
      {...props}
    >
      <Icon aria-hidden className="size-4" strokeWidth={1.5} />
      <span className="truncate">{value}</span>
      <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
    </Button>
  );
}
