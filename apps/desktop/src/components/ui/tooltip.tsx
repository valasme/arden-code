import * as React from "react";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { cn } from "cn";

/** The Esc presses that did nothing but close a tooltip. */
const closedOnlyATooltip = new WeakSet<Event>();

/**
 * Whether this Esc did nothing but close a tooltip. Base UI marks it handled as it closes one, but a
 * tooltip is no control: the key still does what it does when none is showing, such as stopping a
 * reply while the pointer rests on the Stop button.
 */
export function onlyClosedATooltip(event: KeyboardEvent): boolean {
  return closedOnlyATooltip.has(event);
}

/** The id of the tooltip that is showing, for the control it describes. */
const Showing = React.createContext<{ id: string; open: boolean }>({ id: "", open: false });

function TooltipProvider(props: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider {...props} />;
}

function Tooltip({ onOpenChange, ...props }: TooltipPrimitive.Root.Props) {
  const id = React.useId();
  const [open, setOpen] = React.useState(false);
  const showing = React.useMemo(() => ({ id, open }), [id, open]);

  return (
    <Showing value={showing}>
      <TooltipPrimitive.Root
        onOpenChange={(next, details) => {
          onOpenChange?.(next, details);
          if (details.isCanceled) return;
          setOpen(next);
          if (details.reason !== "escape-key") return;
          closedOnlyATooltip.add(details.event);
          details.allowPropagation();
        }}
        {...props}
      />
    </Showing>
  );
}

/** The control a tooltip is about: `render` is the control itself. */
function TooltipTrigger(props: TooltipPrimitive.Trigger.Props) {
  const { id, open } = React.use(Showing);
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      aria-describedby={open ? id : undefined}
      {...props}
    />
  );
}

/**
 * What a tooltip says. Base UI leaves tooltips out of what a screen reader reads, for sighted people
 * only; here it is a `tooltip` that describes its control, as it says what the control's name does
 * not, such as its shortcut.
 */
function TooltipContent({
  className,
  side = "top",
  sideOffset = 10,
  children,
  ...props
}: TooltipPrimitive.Popup.Props & Pick<TooltipPrimitive.Positioner.Props, "side" | "sideOffset">) {
  const { id } = React.use(Showing);
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner side={side} sideOffset={sideOffset} className="isolate z-50">
        <TooltipPrimitive.Popup
          id={id}
          role="tooltip"
          data-slot="tooltip-content"
          className={cn(
            "inline-flex w-fit max-w-xs items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background transition-[translate,opacity] duration-(--motion-open-duration) ease-open data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--motion-close-duration) data-ending-style:ease-close data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=top]:data-starting-style:translate-y-1",
            className,
          )}
          {...props}
        >
          {children}
          <TooltipPrimitive.Arrow className="size-2.5 rotate-45 rounded-[2px] bg-foreground data-[side=bottom]:-top-0.75 data-[side=left]:-right-0.75 data-[side=right]:-left-0.75 data-[side=top]:-bottom-0.75" />
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
