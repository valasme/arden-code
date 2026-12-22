import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { cn } from "cn";
import { createContext, use, useId } from "react";

import { SlidingMark } from "./sliding-mark";

/** The name the options of a group share, for the mark that slides from one to the next. */
const GroupId = createContext("");

/** One choice out of a few. An empty value is a choice not made yet. */
function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props<string>) {
  const id = useId();
  return (
    <GroupId value={id}>
      <RadioGroupPrimitive
        data-slot="radio-group"
        className={cn("isolate grid w-full gap-2", className)}
        {...props}
      />
    </GroupId>
  );
}

function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props<string>) {
  return (
    <RadioPrimitive.Root
      nativeButton
      render={(button) => <button type="button" {...button} />}
      data-slot="radio-group-item"
      className={cn(
        "group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-full border border-input outline-none group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary forced-colors:data-checked:border-[CanvasText]",
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center transition-[scale] duration-(--motion-open-duration) ease-open data-starting-style:scale-0 data-ending-style:scale-0 data-ending-style:duration-(--motion-close-duration) data-ending-style:ease-close"
      >
        {/* In a contrast theme the browser drops fills, so the dot keeps its own: CanvasText (#238). */}
        <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary-foreground forced-colors:bg-[CanvasText] forced-colors:[forced-color-adjust:none]" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  );
}

/**
 * One option of a choice drawn as a row of joined buttons (ADR 0032): still a radio, with its
 * label inside it. The chosen one is filled, in the same weight, so choosing moves no word; the fill
 * slides to it. In a narrow session view a label too long for the row wraps (ADR 0106). The ends of
 * the row are the first and last buttons: Base UI puts a hidden input after each.
 */
function RadioGroupButton({ className, children, ...props }: RadioPrimitive.Root.Props<string>) {
  const group = use(GroupId);
  return (
    <RadioPrimitive.Root
      nativeButton
      render={(button, { checked }) => (
        <button type="button" {...button}>
          {checked ? (
            // Over the button's own lines: the one on its start belongs to the button before it.
            <SlidingMark
              of={group}
              on={props.value}
              className="-inset-y-px start-0 -end-px bg-primary in-[button:first-of-type]:-start-px"
            />
          ) : null}
          <span className="relative z-2">{children}</span>
        </button>
      )}
      data-slot="radio-group-button"
      className={cn(
        "relative h-7 border border-input bg-background px-2.5 first-of-type:rounded-s-md last-of-type:rounded-e-md text-xs whitespace-nowrap narrow:h-auto narrow:min-h-7 narrow:max-w-full narrow:py-1 narrow:whitespace-normal not-first-of-type:border-s-0 hover:not-data-checked:bg-muted disabled:cursor-not-allowed disabled:opacity-50 data-checked:text-primary-foreground forced-colors:data-checked:border-[CanvasText]",
        className,
      )}
      {...props}
    />
  );
}

export { RadioGroup, RadioGroupButton, RadioGroupItem };
