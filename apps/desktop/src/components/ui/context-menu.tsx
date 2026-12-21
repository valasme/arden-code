import * as React from "react";
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";

import { MenuPartsProvider, MenuPopup, useMenuParts } from "./dropdown-menu";
import { useOpen } from "./overlay";

/** Opens a context menu. */
export interface ContextMenuHandle {
  /** Opens it at a point of the window, in CSS pixels. What has the focus gets it back after. */
  openAt: (point: { x: number; y: number }) => void;
}

const triggerSlot = "context-menu-trigger";

/** Whether an event is the one a context menu opens itself with. */
export const opensContextMenu = (event: Event) =>
  event.target instanceof HTMLElement && event.target.dataset["slot"] === triggerSlot;

/**
 * A menu at a point of the window, opened through its `ref`: what a right click is about decides
 * what is in it, so whoever draws it listens for the click. Its items are a dropdown menu's.
 *
 * Base UI opens a context menu from a right click in its trigger. The trigger here is never drawn:
 * it is handed the click, with the point it was at.
 */
function ContextMenu({
  ref,
  children,
}: {
  ref: React.Ref<ContextMenuHandle>;
  children: React.ReactNode;
}) {
  const trigger = React.useRef<HTMLDivElement>(null);
  const [isOpen, change] = useOpen<ContextMenuPrimitive.Root.ChangeEventDetails>();
  const parts = useMenuParts(isOpen);
  const { setOpener } = parts;
  React.useImperativeHandle(
    ref,
    () => ({
      openAt: ({ x, y }) => {
        setOpener(document.activeElement instanceof HTMLElement ? document.activeElement : null);
        trigger.current?.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x,
            clientY: y,
          }),
        );
      },
    }),
    [setOpener],
  );

  return (
    <MenuPartsProvider value={parts}>
      <ContextMenuPrimitive.Root open={isOpen} onOpenChange={change}>
        <ContextMenuPrimitive.Trigger ref={trigger} hidden data-slot={triggerSlot} />
        {children}
      </ContextMenuPrimitive.Root>
    </MenuPartsProvider>
  );
}

function ContextMenuContent(props: Omit<React.ComponentProps<typeof MenuPopup>, "portal">) {
  const portal = React.useRef<HTMLDivElement>(null);
  return (
    <ContextMenuPrimitive.Portal ref={portal}>
      <ContextMenuPrimitive.Positioner collisionPadding={8} className="isolate z-50 outline-none">
        <MenuPopup portal={portal} data-slot="context-menu-content" {...props} />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

export { ContextMenu, ContextMenuContent };
