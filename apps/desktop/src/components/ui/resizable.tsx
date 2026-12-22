import { cn } from "cn";
import { type RefObject, useEffect, useRef } from "react";
import * as ResizablePrimitive from "react-resizable-panels";

function ResizablePanelGroup({ className, ...props }: ResizablePrimitive.GroupProps) {
  return (
    <ResizablePrimitive.Group
      data-slot="resizable-panel-group"
      className={cn("flex h-full w-full aria-[orientation=vertical]:flex-col", className)}
      {...props}
    />
  );
}

function ResizablePanel({ ...props }: ResizablePrimitive.PanelProps) {
  return <ResizablePrimitive.Panel data-slot="resizable-panel" {...props} />;
}

function ResizableHandle({
  withHandle,
  tabStop = true,
  disabled = false,
  handleRef,
  className,
  ...props
}: Omit<ResizablePrimitive.SeparatorProps, "elementRef"> & {
  handleRef?: RefObject<HTMLDivElement | null>;
  withHandle?: boolean;
  /**
   * Whether Tab stops at the handle. The handle of a closed panel is no stop, and still opens it with
   * a drag, or with the arrow keys that just shut it.
   */
  tabStop?: boolean;
}) {
  const own = useRef<HTMLDivElement>(null);
  const handle = handleRef ?? own;
  // The library takes no `tabIndex`, sets its own as `disabled` changes, and its `disabled` would end
  // the drag that shut the panel.
  useEffect(() => {
    if (handle.current) handle.current.tabIndex = tabStop && !disabled ? 0 : -1;
  }, [handle, tabStop, disabled]);

  return (
    <ResizablePrimitive.Separator
      elementRef={handle}
      disabled={disabled}
      data-slot="resizable-handle"
      className={cn(
        "relative flex w-px items-center justify-center bg-border ring-offset-background after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:h-1 aria-[orientation=horizontal]:after:w-full aria-[orientation=horizontal]:after:translate-x-0 aria-[orientation=horizontal]:after:-translate-y-1/2 [&[aria-orientation=horizontal]>div]:rotate-90",
        className,
      )}
      {...props}
    >
      {withHandle && <div className="z-10 flex h-6 w-1 shrink-0 rounded-full bg-border" />}
    </ResizablePrimitive.Separator>
  );
}

export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
