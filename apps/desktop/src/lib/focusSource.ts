/** What moved the focus last: the keyboard, the pointer, or the app on its own. */
export type FocusSource = "keyboard" | "pointer" | "app";

/** Keys that only change another key, and so move nothing by themselves. */
const modifiers = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);

/**
 * Keeps `data-focus-by` on the root element saying what moved the focus to where it is: the keyboard
 * (Tab, F6, a shortcut), the pointer (a click), or the app before the person has done anything (the
 * message box focused at launch). The focus outline shows for the keyboard only (plan section 7.4).
 *
 * The engine's own `:focus-visible` guess is not enough on its own: it counts any focused text field
 * as keyboard focus, a click into one included, and carries that guess into a menu that a script
 * focuses after it (#209). The source is read when the focus moves, so typing in a field a click
 * focused does not bring the outline in. Answers a function that stops the tracking.
 */
export function trackFocusSource(document: Document): () => void {
  const root = document.documentElement;
  let last: FocusSource = "app";
  const onKey = (event: KeyboardEvent) => {
    if (!modifiers.has(event.key)) last = "keyboard";
  };
  const onPointer = () => {
    last = "pointer";
  };
  const onFocus = () => {
    root.dataset["focusBy"] = last;
  };
  root.dataset["focusBy"] = last;
  // Capturing, so the source is known before any handler moves the focus in answer to the event.
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("focusin", onFocus, true);
  return () => {
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPointer, true);
    document.removeEventListener("focusin", onFocus, true);
  };
}
