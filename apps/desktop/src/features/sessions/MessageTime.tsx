import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormatters } from "@/features/settings/useFormatters";
import { useMinuteClock } from "@/lib/minuteClock";

/**
 * When a message was sent, short (#409): the time when it was today, else the day. The full date is
 * in a tooltip and read to a screen reader, and takes the short one's place while the message has the
 * keyboard's focus, as no key brings up the tooltip.
 */
export function MessageTime({ sentAt }: { sentAt: string }) {
  const formatters = useFormatters();
  const now = useMinuteClock();
  const time = new Date(sentAt);
  const full = formatters.dateTime(time);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time dateTime={sentAt} className="text-2xs text-muted-foreground">
            <span aria-hidden className="in-[article:focus-visible]:hidden">
              {formatters.messageTime(time, now)}
            </span>
            <span className="sr-only in-[article:focus-visible]:not-sr-only">{full}</span>
          </time>
        }
      />
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  );
}
