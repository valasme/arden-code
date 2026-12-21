import * as React from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "cn";

import { slidesFromItsSide, useFocusBack, useOpen } from "./overlay";

const Parts = React.createContext<{
  isOpen: boolean;
  /** What gets the focus back. */
  opener: React.RefObject<HTMLElement | null>;
  setOpener: (opener: HTMLElement | null) => void;
}>({ isOpen: false, opener: { current: null }, setOpener: () => {} });

function Popover({
  open,
  onOpenChange,
  children,
}: Pick<PopoverPrimitive.Root.Props, "onOpenChange" | "open"> & { children: React.ReactNode }) {
  const [isOpen, change] = useOpen(open, onOpenChange);
  const opener = React.useRef<HTMLElement>(null);
  const parts = React.useMemo(
    () => ({
      isOpen,
      opener,
      setOpener: (element: HTMLElement | null) => {
        opener.current = element;
      },
    }),
    [isOpen],
  );
  return (
    <Parts value={parts}>
      <PopoverPrimitive.Root open={isOpen} onOpenChange={change}>
        {children}
      </PopoverPrimitive.Root>
    </Parts>
  );
}

/** The control the popover opens from: `render` is the control itself. */
function PopoverTrigger(props: Omit<PopoverPrimitive.Trigger.Props, "ref">) {
  const { setOpener } = React.use(Parts);
  return <PopoverPrimitive.Trigger ref={setOpener} data-slot="popover-trigger" {...props} />;
}

/**
 * Details that open from a control and close with Esc or a press outside, on the popover's colors.
 * It opens and closes at the overlays' pace (ADR 0054); its shape comes from the classes below.
 */
function PopoverContent(props: Omit<PopoverPrimitive.Popup.Props, "finalFocus">) {
  const portal = React.useRef<HTMLDivElement>(null);
  return (
    <PopoverPrimitive.Portal ref={portal}>
      <PopoverPrimitive.Positioner
        align="end"
        sideOffset={4}
        // Moved to fit, a popover stops short of the window's edges instead of touching them.
        collisionPadding={8}
        className="isolate z-50"
      >
        <PopoverPopup portal={portal} {...props} />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

/** The popover's box, there from when it opens until it has faded out. */
function PopoverPopup({
  portal,
  className,
  ...props
}: PopoverPrimitive.Popup.Props & { portal: React.RefObject<HTMLElement | null> }) {
  const { isOpen, opener } = React.use(Parts);
  useFocusBack({ isOpen, overlay: portal, opener });
  return (
    <PopoverPrimitive.Popup
      data-slot="popover-content"
      inert={!isOpen}
      finalFocus={false}
      className={cn(
        "w-72 max-w-(--available-width) origin-(--transform-origin) rounded-lg bg-popover p-3 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none",
        slidesFromItsSide,
        className,
      )}
      {...props}
    />
  );
}

export { Popover, PopoverContent, PopoverTrigger };
