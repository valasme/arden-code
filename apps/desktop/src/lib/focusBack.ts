/** Whether the focus is on nothing in particular: the page itself, as when what had it went away. */
export const focusIsFree = () =>
  document.activeElement === null || document.activeElement === document.body;

/** Gives the focus back to what had it, if that is still on the page. */
export function focusBack(element: Element | null | undefined) {
  if (element instanceof HTMLElement && element.isConnected) element.focus();
}
