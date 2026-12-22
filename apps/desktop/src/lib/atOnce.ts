/**
 * Changes how the whole page looks, such as its theme, with nothing moving from the old look to the
 * new (ADR 0110): every control would otherwise fade to its new colors after the page has them.
 */
export function atOnce(change: () => void) {
  const root = document.documentElement;
  root.dataset["still"] = "";
  change();
  // Read, so the browser works the new look out here, while nothing may move.
  void getComputedStyle(root).color;
  delete root.dataset["still"];
}
