import { ownMenuOf, type OpenOwnMenu } from "./ownMenus";

/** What a context menu is about. */
export type MenuTarget =
  | { kind: "field"; element: HTMLInputElement | HTMLTextAreaElement }
  | { kind: "editable"; element: HTMLElement }
  | { kind: "selection"; element: HTMLElement }
  /** A session's row in the sidebar, whose menu is the session's own (ADR 0036). */
  | { kind: "session"; element: HTMLElement; sessionId: string }
  /** A folder project's name in the sidebar, whose menu is the project's own (#72). */
  | { kind: "project"; element: HTMLElement; projectId: string }
  /** An element that draws its own menu, such as a message's (#237). */
  | { kind: "own"; element: HTMLElement; open: OpenOwnMenu };

/** Input types that hold text a person can edit, and that say what is selected in them. */
const textInputTypes = new Set(["text", "search", "url", "tel", "password", ""]);
/**
 * Input types that hold text a person can edit, but that do not say what is selected: only Paste
 * and Select all work in them (#318, F-258).
 */
const unselectableInputTypes = new Set(["email", "number"]);

/** Whether the field says what is selected in it, so the menu can cut, copy and paste over it. */
export const hasSelectionRange = (element: HTMLInputElement | HTMLTextAreaElement) =>
  element instanceof HTMLTextAreaElement || textInputTypes.has(element.type);

/**
 * The text field, editable area, session or selected text that a menu on `node` would be about, if
 * any.
 */
export function menuTargetOf(node: EventTarget | null): MenuTarget | undefined {
  const element = node instanceof Element ? node : null;
  if (!element) return undefined;

  const field = element.closest("input, textarea");
  if (field instanceof HTMLTextAreaElement) return { kind: "field", element: field };
  if (
    field instanceof HTMLInputElement &&
    (textInputTypes.has(field.type) || unselectableInputTypes.has(field.type))
  ) {
    return { kind: "field", element: field };
  }
  const editable = element.closest<HTMLElement>('[contenteditable]:not([contenteditable="false"])');
  if (editable) return { kind: "editable", element: editable };
  const row = element.closest<HTMLElement>("[data-session-id]");
  const sessionId = row?.dataset["sessionId"];
  if (row && sessionId) return { kind: "session", element: row, sessionId };
  const header = element.closest<HTMLElement>("[data-project-id]");
  const projectId = header?.dataset["projectId"];
  if (header && projectId) return { kind: "project", element: header, projectId };
  // Text selected in the element keeps its Copy: the element's own menu is for the rest of it.
  const owner = ownMenuOf(element);
  if (owner && !hasSelectionIn(owner.element)) return { kind: "own", ...owner };
  if (selectedText() !== "" && element instanceof HTMLElement) {
    return { kind: "selection", element };
  }
  return undefined;
}

/** The text a person has selected in a field or on the page. */
export function selectedTextIn(target: MenuTarget): string {
  if (target.kind === "field") {
    const { element } = target;
    if (!hasSelectionRange(element)) return "";
    return element.value.slice(element.selectionStart ?? 0, element.selectionEnd ?? 0);
  }
  return selectedText();
}

function selectedText(): string {
  return window.getSelection()?.toString() ?? "";
}

/** Whether text is selected in `element`, at either end of the selection. */
function hasSelectionIn(element: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.toString() === "") return false;
  return element.contains(selection.anchorNode) || element.contains(selection.focusNode);
}

/** What can be done with the target now. */
export interface MenuState {
  /** Whether the menu has Cut and Copy at all: a field that hides its selection has neither. */
  canSelect: boolean;
  cut: boolean;
  copy: boolean;
  paste: boolean;
  selectAll: boolean;
}

export function menuStateOf(target: MenuTarget): MenuState {
  const hasSelection = selectedTextIn(target) !== "";
  if (target.kind === "selection") {
    return { canSelect: true, cut: false, copy: hasSelection, paste: false, selectAll: false };
  }
  const editable =
    target.kind === "field"
      ? !target.element.readOnly && !target.element.disabled
      : target.element.isContentEditable;
  // A password is never put on the clipboard.
  const secret = target.kind === "field" && target.element.type === "password";
  return {
    canSelect: target.kind !== "field" || hasSelectionRange(target.element),
    cut: hasSelection && editable && !secret,
    copy: hasSelection && !secret,
    paste: editable,
    selectAll: true,
  };
}

/**
 * Where an edit chosen in the menu goes: the field or editable area it was opened on, and what was
 * selected in it then. The clipboard answers later, when the focus may be elsewhere (#318, F-077).
 */
export interface EditPlace {
  target: MenuTarget;
  /** The text in the element when the menu opened: if it changed, the selection means nothing. */
  text: string;
  /** In a field, the selection; elsewhere, a copy of the range that was selected. */
  start: number | null;
  end: number | null;
  range: Range | undefined;
}

const textOf = (target: MenuTarget) =>
  target.kind === "field" ? target.element.value : (target.element.textContent ?? "");

/** The place an edit chosen now would go. */
export function placeOf(target: MenuTarget): EditPlace {
  const selection = window.getSelection();
  const range =
    target.kind !== "field" && selection && selection.rangeCount > 0
      ? selection.getRangeAt(0).cloneRange()
      : undefined;
  const ranged = target.kind === "field" && hasSelectionRange(target.element);
  return {
    target,
    text: textOf(target),
    start: ranged ? target.element.selectionStart : null,
    end: ranged ? target.element.selectionEnd : null,
    range,
  };
}

/**
 * Makes `edit` (an editing command, which acts where the focus is) happen at `place`, if the element
 * is still on the page, can still be edited, and holds the same text. The focus goes back to where
 * the person is. Says whether the edit was made.
 */
export function editAt(place: EditPlace, edit: () => boolean): boolean {
  const { target } = place;
  if (target.kind !== "field" && target.kind !== "editable") return false;
  const { element } = target;
  const editable =
    target.kind === "field"
      ? !target.element.readOnly && !target.element.disabled
      : element.isContentEditable;
  if (!element.isConnected || !editable || textOf(target) !== place.text) return false;

  // Where the person is now, to go back to: another field keeps its own selection.
  const elsewhere = document.activeElement;
  const back =
    elsewhere instanceof HTMLInputElement || elsewhere instanceof HTMLTextAreaElement
      ? { field: elsewhere, start: elsewhere.selectionStart, end: elsewhere.selectionEnd }
      : undefined;
  element.focus();
  if (target.kind === "field") {
    if (place.start !== null && place.end !== null) {
      target.element.setSelectionRange(place.start, place.end);
    }
  } else if (place.range) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(place.range);
  }
  const done = edit();
  if (elsewhere instanceof HTMLElement && elsewhere !== element) {
    elsewhere.focus();
    // A field that hides its selection has none to give back.
    if (back && back.start !== null && back.end !== null) {
      back.field.setSelectionRange(back.start, back.end);
    }
  }
  return done;
}
