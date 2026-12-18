import { ChevronRightIcon } from "lucide-react";

/**
 * The mark that says a line of the transcript opens (F-310): it points to the line's text while
 * folded, and down once open. Its `details` needs the `group` class.
 */
export function DisclosureChevron() {
  return (
    <ChevronRightIcon
      aria-hidden
      data-chevron
      className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90"
      strokeWidth={1.5}
    />
  );
}
