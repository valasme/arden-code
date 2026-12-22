import * as React from "react";

import { focusBack, focusIsFree } from "@/lib/focusBack";

/**
 * How an overlay that opens from something moves: it slides in from that side as it fades in, and
 * only fades out (ADR 0054).
 */
export const slidesFromItsSide =
  "transition-[translate,opacity] duration-(--motion-open-duration) ease-open data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--motion-close-duration) data-ending-style:ease-close data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=inline-end]:data-starting-style:-translate-x-1 data-[side=inline-start]:data-starting-style:translate-x-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=top]:data-starting-style:translate-y-1 rtl:data-[side=inline-end]:data-starting-style:translate-x-1 rtl:data-[side=inline-start]:data-starting-style:-translate-x-1";

const menuItem =
  "relative flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-inset:ps-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

/** How a menu looks, and a list of choices with it. */
export const menuLook = {
  popup: `max-h-(--available-height) max-w-(--available-width) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none ${slidesFromItsSide}`,
  item: menuItem,
  /** An item with a mark at its end while it is on. */
  checkable: `${menuItem} pe-8 data-highlighted:**:text-accent-foreground`,
  mark: "pointer-events-none absolute end-2 flex items-center justify-center",
};

/** Whether an overlay is open, followed here when whoever draws it does not say. */
export function useOpen<Details extends { readonly isCanceled: boolean }>(
  open?: boolean,
  onOpenChange?: (open: boolean, details: Details) => void,
) {
  const [own, setOwn] = React.useState(false);
  const change = (next: boolean, details: Details) => {
    onOpenChange?.(next, details);
    if (!details.isCanceled) setOwn(next);
  };
  return [open ?? own, change] as const;
}

/**
 * Takes the focus off an overlay as it starts to close, then calls `letGo`, which gives it back: the
 * next key goes to the page, not to something fading out.
 */
export function useLettingGo(
  isOpen: boolean,
  overlay: React.RefObject<HTMLElement | null>,
  letGo: () => void,
) {
  const close = React.useEffectEvent(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && overlay.current?.contains(focused)) focused.blur();
    letGo();
  });
  React.useEffect(() => {
    if (!isOpen) close();
  }, [isOpen]);
}

/**
 * Gives the focus back to what an overlay opened from, unless something else has taken it: as it
 * starts to close, and again once it is gone, as a press outside can leave the focus on nothing
 * meanwhile. `onClosing` runs in between, with the focus back. For a component that is there for as
 * long as the overlay is drawn.
 */
export function useFocusBack({
  isOpen,
  overlay,
  opener,
  onClosing,
}: {
  isOpen: boolean;
  overlay: React.RefObject<HTMLElement | null>;
  opener: React.RefObject<HTMLElement | null>;
  onClosing?: () => void;
}) {
  const giveBack = () => {
    if (focusIsFree()) focusBack(opener.current);
  };
  useLettingGo(isOpen, overlay, () => {
    giveBack();
    onClosing?.();
  });
  const end = React.useEffectEvent(giveBack);
  React.useEffect(
    () => () => {
      end();
    },
    [],
  );
}
