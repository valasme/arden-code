import { useCallback, useEffect, useRef } from "react";

/** Opens an element's own menu, where that element draws it. */
export type OpenOwnMenu = (viaKeyboard: boolean) => void;

const owners = new WeakMap<Element, OpenOwnMenu>();

/** The closest element from `element` up that has its own menu, with the way to open it. */
export function ownMenuOf(
  element: Element,
): { element: HTMLElement; open: OpenOwnMenu } | undefined {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const open = owners.get(node);
    if (open && node instanceof HTMLElement) return { element: node, open };
  }
  return undefined;
}

/**
 * Gives an element its own context menu: a right click in it, or Shift+F10 or the Menu key while
 * the focus is in it, calls `open` instead of drawing the app's menu (#237). Put the ref on the
 * element; with no `open`, the element has no menu of its own.
 */
export function useOwnMenu(open: OpenOwnMenu | undefined) {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  const enabled = open !== undefined;
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element || !enabled) return undefined;
      owners.set(element, (viaKeyboard) => {
        latest.current?.(viaKeyboard);
      });
      return () => {
        owners.delete(element);
      };
    },
    [enabled],
  );
}
