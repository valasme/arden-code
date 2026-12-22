//! How a shortcut is written, which shortcuts cannot be used, when two are the same, and every
//! command's default shortcuts (plan section 6.4, ADR 0102).
//!
//! The UI reads shortcuts by the same rules (`apps/desktop/src/features/commands/shortcuts.ts`).
//! Both test against `shortcut-grammar.json`, and the UI takes its default shortcuts from
//! [`DEFAULT_SHORTCUTS`], so the two never disagree about a shortcut.

use serde::{Deserialize, Serialize};
use specta::Type;

/// The most shortcuts one command can have.
pub const MAX_SHORTCUTS_PER_COMMAND: usize = 3;

/// Every command, with its default shortcuts, the first being the one shown. A command with none
/// is bound from the Keyboard settings only. The UI's command registry takes these.
pub const DEFAULT_SHORTCUTS: &[(&str, &[&str])] = &[
    ("palette.open", &["Ctrl+K", "Ctrl+Shift+P"]),
    ("session.new", &["Ctrl+N"]),
    ("folder.open", &["Ctrl+O"]),
    ("session.newLinked", &["Ctrl+Shift+N"]),
    ("session.copy", &[]),
    ("session.addFolder", &[]),
    ("session.moveFolder", &[]),
    ("reply.stop", &["Escape"]),
    ("permissionMode.next", &["Ctrl+Shift+M"]),
    ("session.rename", &["F2"]),
    ("session.pin", &[]),
    ("session.unpin", &[]),
    ("session.archive", &[]),
    ("session.unarchive", &[]),
    ("session.delete", &[]),
    ("session.nextWaiting", &[]),
    ("archived.open", &[]),
    ("plugins.open", &[]),
    ("claudeCode.open", &[]),
    ("settings.open", &["Ctrl+,"]),
    ("sidebar.toggle", &["Ctrl+B"]),
    ("inspector.toggle", &["Ctrl+J"]),
    ("changes.show", &[]),
    ("statusBar.toggle", &[]),
    ("rowDetail.next", &[]),
    ("messageBox.focus", &["Ctrl+L"]),
    ("window.fullScreen", &["F11"]),
    ("shortcuts.show", &["Ctrl+/"]),
    ("navigate.back", &["Alt+ArrowLeft"]),
    ("navigate.forward", &["Alt+ArrowRight"]),
    ("zoom.in", &["Ctrl+="]),
    ("zoom.out", &["Ctrl+-"]),
    ("zoom.reset", &["Ctrl+0"]),
    ("focus.next", &["F6"]),
    ("focus.previous", &["Shift+F6"]),
];

/// The default shortcuts of a command, or nothing when there is no such command.
#[must_use]
pub fn defaults_of(command: &str) -> Option<&'static [&'static str]> {
    DEFAULT_SHORTCUTS
        .iter()
        .find(|(id, _)| *id == command)
        .map(|(_, shortcuts)| *shortcuts)
}

/// Why a shortcut cannot be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutProblem {
    /// Ctrl and Alt together, which is how many keyboards type characters (`AltGr`).
    Altgr,
    /// A shortcut Windows or a Linux desktop keeps for itself.
    Reserved,
    /// A shortcut every text field needs for editing.
    Editing,
    /// A typed key with neither Ctrl nor Alt, which would take over typing.
    NeedsModifier,
}

/// Names a key may not have: they are modifiers, or what a browser calls a key it cannot name.
const NOT_KEYS: &[&str] = &[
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
];

/// Keys with names, as a browser writes them. A name not here is kept as it was written.
const NAMED_KEYS: &[&str] = &[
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

/// A key's name as it is written: `F1` to `F24`, a name from [`NAMED_KEYS`] in its own case, or
/// the name as given.
fn named_key(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if let Some(number) = lower.strip_prefix('f')
        && !number.is_empty()
        && number.chars().all(|character| character.is_ascii_digit())
    {
        return format!("F{number}");
    }
    NAMED_KEYS
        .iter()
        .find(|known| known.eq_ignore_ascii_case(name))
        .map_or_else(|| name.to_owned(), |known| (*known).to_owned())
}

/// The key of a shortcut as it is written, or nothing when it is not a key.
fn key_of(text: &str) -> Option<String> {
    let mut characters = text.chars();
    let first = characters.next()?;
    if characters.next().is_none() {
        // One character: any that can be seen, but the + that joins the parts.
        return (first != '+' && !first.is_whitespace() && !first.is_control())
            .then(|| first.to_ascii_uppercase().to_string());
    }
    let named = text.len() <= 20
        && first.is_ascii_alphabetic()
        && text
            .chars()
            .all(|character| character.is_ascii_alphanumeric())
        && !NOT_KEYS.contains(&text.to_ascii_lowercase().as_str());
    named.then(|| named_key(text))
}

/// A shortcut as it is written, or nothing when `text` is not one.
///
/// A shortcut is any of Ctrl, Alt and Shift, once each and in any case or order, then a key: one
/// character, or the name of a key such as `ArrowLeft` or `F11`. It is written with the modifiers
/// in the order Ctrl, Alt, Shift, a letter in upper case and a named key in its own case, so
/// `shift+ctrl+p` is `Ctrl+Shift+P`.
#[must_use]
pub fn canonical(text: &str) -> Option<String> {
    let (modifiers, key) = match text.rsplit_once('+') {
        // `Ctrl++` and the like: a + key cannot be written.
        Some((modifiers, key)) => (Some(modifiers), key),
        None => (None, text),
    };
    let key = key_of(key)?;
    let (mut ctrl, mut alt, mut shift) = (false, false, false);
    for modifier in modifiers
        .map(|modifiers| modifiers.split('+'))
        .into_iter()
        .flatten()
    {
        let held = match modifier.to_ascii_lowercase().as_str() {
            "ctrl" => &mut ctrl,
            "alt" => &mut alt,
            "shift" => &mut shift,
            _ => return None,
        };
        if *held {
            return None;
        }
        *held = true;
    }
    let mut written = String::new();
    for (held, name) in [(ctrl, "Ctrl+"), (alt, "Alt+"), (shift, "Shift+")] {
        if held {
            written.push_str(name);
        }
    }
    written.push_str(&key);
    Some(written)
}

/// Whether two shortcuts are the same keys, however each is written. Text that is not a shortcut is
/// the same as nothing.
#[must_use]
pub fn same(one: &str, other: &str) -> bool {
    match (canonical(one), canonical(other)) {
        (Some(one), Some(other)) => one.eq_ignore_ascii_case(&other),
        _ => false,
    }
}

/// Shortcuts the system keeps for itself, on Windows or on a Linux desktop: an app that takes them
/// breaks the system. Settings can move between the two, so each is kept from both.
const RESERVED: &[&str] = &[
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

/// Keys that edit text in every text field, with Ctrl.
const EDITING: &[&str] = &["C", "X", "V", "A", "Z", "Y"];

/// Why a shortcut cannot be used, or nothing when it can. Text that is not a shortcut has none: ask
/// [`canonical`] first.
#[must_use]
pub fn problem(shortcut: &str) -> Option<ShortcutProblem> {
    let written = canonical(shortcut)?;
    let parts: Vec<&str> = written.split('+').collect();
    let (key, modifiers) = parts.split_last()?;
    let ctrl = modifiers.contains(&"Ctrl");
    let alt = modifiers.contains(&"Alt");
    if ctrl && alt {
        return Some(ShortcutProblem::Altgr);
    }
    if RESERVED.iter().any(|reserved| same(reserved, &written)) {
        return Some(ShortcutProblem::Reserved);
    }
    if ctrl && EDITING.contains(key) {
        return Some(ShortcutProblem::Editing);
    }
    let function_key = key
        .strip_prefix('F')
        .and_then(|number| number.parse::<u8>().ok())
        .is_some_and(|number| (1..=24).contains(&number));
    if !ctrl && !alt && !function_key {
        return Some(ShortcutProblem::NeedsModifier);
    }
    None
}

/// Whether a command may have a shortcut: one with no problem, or one of the command's own
/// defaults, such as Esc for stopping a reply.
#[must_use]
pub fn allowed_for(command: &str, shortcut: &str) -> bool {
    problem(shortcut).is_none()
        || defaults_of(command)
            .is_some_and(|defaults| defaults.iter().any(|default| same(default, shortcut)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Grammar {
        canonical: Vec<(String, String)>,
        invalid: Vec<String>,
        problems: Vec<(String, Option<ShortcutProblem>)>,
        same: Vec<(String, String, bool)>,
    }

    fn grammar() -> Grammar {
        serde_json::from_str(include_str!("../shortcut-grammar.json")).unwrap()
    }

    #[test]
    fn shortcuts_are_written_one_way_however_they_were_typed() {
        for (text, written) in grammar().canonical {
            assert_eq!(
                canonical(&text).as_deref(),
                Some(written.as_str()),
                "{text:?}"
            );
        }
    }

    #[test]
    fn text_that_is_not_a_shortcut_is_refused() {
        for text in grammar().invalid {
            assert_eq!(canonical(&text), None, "{text:?}");
        }
    }

    #[test]
    fn shortcuts_the_system_or_typing_needs_cannot_be_used() {
        for (shortcut, expected) in grammar().problems {
            assert_eq!(problem(&shortcut), expected, "{shortcut}");
        }
    }

    #[test]
    fn two_shortcuts_are_the_same_when_they_are_the_same_keys() {
        for (one, other, expected) in grammar().same {
            assert_eq!(same(&one, &other), expected, "{one} and {other}");
        }
    }

    #[test]
    fn the_defaults_are_written_one_way_unique_and_usable_by_their_own_commands() {
        let mut seen: Vec<String> = Vec::new();
        for (command, defaults) in DEFAULT_SHORTCUTS {
            assert!(defaults.len() <= MAX_SHORTCUTS_PER_COMMAND, "{command}");
            for default in *defaults {
                assert_eq!(canonical(default).as_deref(), Some(*default), "{command}");
                assert!(allowed_for(command, default), "{command}: {default}");
                assert!(
                    !seen.iter().any(|other| same(other, default)),
                    "{default} is a default of two commands"
                );
                seen.push((*default).to_owned());
            }
        }
    }

    #[test]
    fn a_default_with_a_problem_is_allowed_only_for_its_own_command() {
        assert!(allowed_for("reply.stop", "Escape"));
        assert!(!allowed_for("palette.open", "Escape"));
        assert!(!allowed_for("palette.open", "Alt+F4"));
    }
}
