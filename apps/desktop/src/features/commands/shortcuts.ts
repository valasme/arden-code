/**
 * Keyboard shortcuts: how they are written, shown and matched (plan section 6.4, ADR 0102).
 *
 * A shortcut is written like `Ctrl+Shift+P`, `Alt+ArrowLeft` or `F11`. It matches the character the
 * key types. Only when the key types something that is not ASCII, as on a Russian or Greek layout,
 * does it fall back to the key's position on the keyboard, so Ctrl+K stays where a person expects it.
 *
 * Rust reads shortcuts by the same rules (crates/arden-settings/src/shortcuts.rs), and both test
 * against crates/arden-settings/shortcut-grammar.json.
 */

export interface ParsedShortcut {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Lower case: a letter, a punctuation mark, or the name of a key such as `arrowleft` or `f11`. */
  key: string;
}

/** Names a key may not have: they are modifiers, or what a browser calls a key it cannot name. */
const notKeys = new Set([
  "ctrl",
  "control",
  "alt",
  "altgraph",
  "shift",
  "meta",
  "os",
  "win",
  "super",
  "cmd",
  "dead",
  "unidentified",
  "process",
]);

/** Keys with names, as a browser writes them. A name not here is kept as it was written. */
const namedKeys = [
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "Backspace",
  "CapsLock",
  "ContextMenu",
  "Delete",
  "End",
  "Enter",
  "Escape",
  "Home",
  "Insert",
  "NumLock",
  "PageDown",
  "PageUp",
  "Pause",
  "PrintScreen",
  "ScrollLock",
  "Space",
  "Tab",
];

/** The key of a shortcut as it is written, or nothing when it is not a key. */
function keyOf(text: string): string | undefined {
  const characters = Array.from(text);
  if (characters.length === 1) {
    // One character: any that can be seen, but the + that joins the parts.
    const [character = ""] = characters;
    if (character === "+" || /[\s\p{Cc}]/u.test(character)) return undefined;
    return /^[a-z]$/.test(character) ? character.toUpperCase() : character;
  }
  if (text.length > 20 || !/^[A-Za-z][A-Za-z0-9]+$/.test(text)) return undefined;
  if (notKeys.has(text.toLowerCase())) return undefined;
  const functionKey = /^f([0-9]+)$/i.exec(text)?.[1];
  if (functionKey !== undefined) return `F${functionKey}`;
  return namedKeys.find((known) => known.toLowerCase() === text.toLowerCase()) ?? text;
}

/**
 * A shortcut as it is written, or nothing when `text` is not one: any of Ctrl, Alt and Shift, once
 * each and in any case or order, then a key. The modifiers come in the order Ctrl, Alt, Shift, a
 * letter in upper case and a named key in its own case, so `shift+ctrl+p` is `Ctrl+Shift+P`.
 */
export function canonicalShortcut(text: string): string | undefined {
  const joint = text.lastIndexOf("+");
  const key = keyOf(joint === -1 ? text : text.slice(joint + 1));
  if (key === undefined) return undefined;
  const held = { ctrl: false, alt: false, shift: false };
  for (const modifier of joint === -1 ? [] : text.slice(0, joint).split("+")) {
    const name = modifier.toLowerCase();
    if (name !== "ctrl" && name !== "alt" && name !== "shift") return undefined;
    if (held[name]) return undefined;
    held[name] = true;
  }
  return [held.ctrl ? "Ctrl" : "", held.alt ? "Alt" : "", held.shift ? "Shift" : "", key]
    .filter((part) => part !== "")
    .join("+");
}

/**
 * The parts of a shortcut, or nothing when the text is not one. A shortcut from `settings.json`
 * that a person edited may not be one: it is left out, never a reason to fail.
 */
export function parseShortcut(text: string): ParsedShortcut | undefined {
  const written = canonicalShortcut(text);
  if (written === undefined) return undefined;
  const parts = written.split("+");
  const key = parts.pop()?.toLowerCase() ?? "";
  return {
    ctrl: parts.includes("Ctrl"),
    alt: parts.includes("Alt"),
    shift: parts.includes("Shift"),
    key,
  };
}

/** Whether two shortcuts are the same keys, however each is written. */
export function sameShortcut(one: string, other: string): boolean {
  const first = canonicalShortcut(one);
  const second = canonicalShortcut(other);
  return (
    first !== undefined && second !== undefined && first.toLowerCase() === second.toLowerCase()
  );
}

/** The keyboard event properties that matching looks at, so tests need not build whole events. */
export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
}

const punctuationCodes: Record<string, string> = {
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  ";": "Semicolon",
  "'": "Quote",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  "-": "Minus",
  "=": "Equal",
  "`": "Backquote",
};

/** Where a character's key sits on a US keyboard, as `KeyboardEvent.code` names it. */
function positionOf(character: string): string | undefined {
  if (/^[a-z]$/.test(character)) return `Key${character.toUpperCase()}`;
  if (/^[0-9]$/.test(character)) return `Digit${character}`;
  return punctuationCodes[character];
}

/** The character on a US keyboard at a position: the reverse of `positionOf`. */
function characterAt(code: string): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return letter;
  const digit = /^Digit([0-9])$/.exec(code)?.[1];
  if (digit) return digit;
  return Object.entries(punctuationCodes).find(([, position]) => position === code)?.[0];
}

const isAscii = (text: string) =>
  Array.from(text).every((character) => (character.codePointAt(0) ?? 0) <= 0x7f);

/**
 * "Ctrl+=" is also Ctrl and the plus sign, which is what zooming in means to most people. The plus
 * is Shift and the equals key on most layouts, and its own key on the number pad.
 */
const isPlusForEquals = (event: KeyPress, shortcut: ParsedShortcut) =>
  shortcut.key === "=" && event.key === "+";

/**
 * How the keys match a shortcut: `exact` when they are the keys it names, `alias` when they only
 * stand for them (Ctrl and the plus sign for zooming in), or nothing.
 */
function matchOf(event: KeyPress, shortcut: ParsedShortcut): "exact" | "alias" | undefined {
  // A character being composed (an accent, an input method) is not a shortcut.
  if (event.isComposing || event.metaKey) return undefined;
  // The modifiers must be exactly the ones named. Windows reports AltGr as Ctrl and Alt together, so
  // AltGr typing a character never matches a shortcut that names only Ctrl or only Alt.
  if (event.ctrlKey !== shortcut.ctrl || event.altKey !== shortcut.alt) return undefined;
  if (event.shiftKey !== shortcut.shift) {
    return isPlusForEquals(event, shortcut) ? "alias" : undefined;
  }

  const typed = event.key === " " ? "space" : event.key.toLowerCase();
  if (typed === shortcut.key) return "exact";
  // The number pad's plus, which needs no Shift.
  if (!shortcut.shift && isPlusForEquals(event, shortcut)) return "alias";
  // Keys with names (arrows, function keys, the space bar) are the same on every layout.
  if (shortcut.key.length > 1) return undefined;
  // Shift changes the symbol a number or punctuation key types ("1" becomes "!"), so a shortcut
  // that names Shift and such a key is found by the key's position.
  if (shortcut.shift && !/^[a-z]$/.test(shortcut.key)) {
    return event.code === positionOf(shortcut.key) ? "exact" : undefined;
  }
  // The character typed is not ASCII, so this is a non-Latin layout: use the key's position.
  return !isAscii(event.key) && event.code === positionOf(shortcut.key) ? "exact" : undefined;
}

export function matchesShortcut(event: KeyPress, shortcut: ParsedShortcut): boolean {
  return matchOf(event, shortcut) !== undefined;
}

/**
 * The command whose shortcut the keys are. A shortcut the keys are exactly wins over one they only
 * stand for, wherever each is in the list: Ctrl, Shift and = bound to a command runs it, though the
 * plus those keys type also zooms in (#307).
 */
export function commandForKey<Id>(
  event: KeyPress,
  bindings: readonly { id: Id; shortcut: ParsedShortcut }[],
): Id | undefined {
  let alias: Id | undefined;
  for (const { id, shortcut } of bindings) {
    const match = matchOf(event, shortcut);
    if (match === "exact") return id;
    if (match === "alias" && alias === undefined) alias = id;
  }
  return alias;
}

const keyLabels: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
};

/** A shortcut as it is shown to people: modifiers in the order Windows lists them. */
export function formatShortcut(text: string): string {
  const written = canonicalShortcut(text);
  if (written === undefined) return text;
  const parts = written.split("+");
  const key = parts.pop() ?? "";
  return [...parts, keyLabels[key] ?? key].join("+");
}

/**
 * What a search for a command by its keys looks in: its shortcuts as they are shown, and with their
 * keys' names, so "left" finds Alt+← (#410).
 */
export const searchableKeys = (shortcuts: readonly string[]) =>
  shortcuts.flatMap((shortcut) => [formatShortcut(shortcut), shortcut]).join(" ");

const modifierKeys = new Set([
  "Control",
  "Shift",
  "Alt",
  "Meta",
  "AltGraph",
  "OS",
  "Dead",
  "Unidentified",
  "Process",
]);

/**
 * The shortcut for the keys that were just pressed, or nothing when they are not a shortcut yet:
 * a modifier on its own, a dead key, a character being composed, the Windows key (which Windows
 * keeps for itself) or a key that cannot be written.
 */
export function shortcutFromEvent(event: KeyPress): string | undefined {
  if (event.isComposing || event.metaKey || modifierKeys.has(event.key)) return undefined;

  let key: string;
  if (event.key === " ") {
    key = "Space";
  } else if (event.key.length === 1) {
    // Shift turns 1 into ! and a non-Latin layout types other letters: name the key by its place.
    const place = characterAt(event.code);
    key = place && (event.shiftKey || !isAscii(event.key)) ? place : event.key;
  } else {
    key = event.key;
  }
  if (key === "+") return undefined;

  return canonicalShortcut(
    [
      event.ctrlKey ? "Ctrl" : undefined,
      event.altKey ? "Alt" : undefined,
      event.shiftKey ? "Shift" : undefined,
      key,
    ]
      .filter((part) => part !== undefined)
      .join("+"),
  );
}

/** Why a shortcut cannot be used. */
export type ShortcutProblem = "reserved" | "editing" | "altgr" | "needsModifier";

/**
 * Shortcuts the system keeps for itself, on Windows or on a Linux desktop: an app that takes them
 * breaks the system. Settings can move between the two, so each is kept from both.
 */
const reserved = [
  "Alt+F4",
  "Alt+Space",
  "Alt+Tab",
  "Alt+Shift+Tab",
  "Alt+Escape",
  "Ctrl+Escape",
  "Ctrl+Shift+Escape",
  // The context menu's key (plan section 6.4).
  "Shift+F10",
];

/** Keys that edit text in every text field, with Ctrl. */
const editing = new Set(["c", "x", "v", "a", "z", "y"]);

/** Function keys are not typed, so they need no Ctrl or Alt. */
const isFunctionKey = (key: string) => /^f([1-9]|1[0-9]|2[0-4])$/.test(key);

/**
 * Whether a shortcut may be used, and if not, why. It applies the same rules as the defaults (see
 * plan section 6.4): no Ctrl+Alt (AltGr), nothing the system keeps, nothing that edits text, and a
 * modifier so that typing is left alone. Text that is not a shortcut has no problem: Rust refuses
 * it, as `canonicalShortcut` does.
 */
export function checkShortcut(text: string): ShortcutProblem | undefined {
  const shortcut = parseShortcut(text);
  if (!shortcut) return undefined;
  const { ctrl, alt, key } = shortcut;
  if (ctrl && alt) return "altgr";
  if (reserved.some((kept) => sameShortcut(kept, text))) return "reserved";
  if (ctrl && editing.has(key)) return "editing";
  if (!ctrl && !alt && !isFunctionKey(key)) return "needsModifier";
  return undefined;
}
