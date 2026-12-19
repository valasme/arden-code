//! The words Rust shows the person itself, outside the page: desktop notifications and the native
//! dialogs. They come from the page's translation catalog (`src/i18n/locales`, under `native`), so
//! they are translated with the rest of the interface (ADR 0103). English (US) is the only language
//! today. The product's name is not translated.

use std::sync::LazyLock;

use serde_json::Value;

/// The English (US) catalog, built into the app.
static EN_US: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/i18n/locales/en-US.json")).unwrap_or(Value::Null)
});

/// The text at `key`, a path such as `native.notifications.question`, with each `{{name}}` in it
/// replaced by its value. A key the catalog lacks is logged and written as itself, as the page does.
pub fn text(key: &str, values: &[(&str, &str)]) -> String {
    let found = key
        .split('.')
        .try_fold(&*EN_US, |node, part| node.get(part))
        .and_then(Value::as_str);
    let Some(template) = found else {
        tracing::warn!(key, "a text is missing from the translation catalog");
        return key.to_owned();
    };
    fill(template, values)
}

/// `template` with each `{{name}}` replaced by its value, in one pass, so a value is never read as
/// a placeholder. A placeholder with no value is left as it is.
fn fill(template: &str, values: &[(&str, &str)]) -> String {
    let mut filled = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        filled.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            filled.push_str(&rest[start..]);
            return filled;
        };
        let name = after[..end].trim();
        match values.iter().find(|(key, _)| *key == name) {
            Some((_, value)) => filled.push_str(value),
            None => filled.push_str(&rest[start..start + 2 + end + 2]),
        }
        rest = &after[end + 2..];
    }
    filled.push_str(rest);
    filled
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_comes_from_the_catalog_with_its_values_filled_in() {
        assert_eq!(
            text("native.notifications.question", &[("agent", "Claude")]),
            "Claude asks you a question."
        );
    }

    #[test]
    fn a_key_the_catalog_lacks_is_written_as_itself() {
        assert_eq!(
            text("native.notifications.nothing", &[]),
            "native.notifications.nothing"
        );
        assert_eq!(text("", &[]), "");
    }

    #[test]
    fn a_value_is_never_read_as_a_placeholder() {
        assert_eq!(
            fill("{{a}} and {{b}}", &[("a", "{{b}}"), ("b", "two")]),
            "{{b}} and two"
        );
        assert_eq!(fill("{{missing}} stays", &[]), "{{missing}} stays");
        assert_eq!(fill("an {{open brace", &[]), "an {{open brace");
    }

    #[test]
    fn the_native_dialogs_words_are_in_the_catalog() {
        for key in [
            "native.fileTypes.settings",
            "native.fileTypes.diagnostics",
            "native.fileTypes.turn",
            "native.webEngineFailed.message",
            "native.webEngineFailed.restart",
            "native.webEngineFailed.close",
            "native.contextMenu.inspect",
        ] {
            assert_ne!(text(key, &[]), key);
        }
    }

    #[test]
    fn the_test_notification_is_in_the_catalog() {
        assert!(
            text("native.notifications.test", &[]).starts_with("This is a test notification."),
            "the sentence the test notification has always said"
        );
    }
}
