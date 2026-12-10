//! Reading and writing `settings.json`, safely.
//!
//! - Saves go to a temporary file of their own first, flushed to the disk, and are renamed into
//!   place, so a crash cannot leave half a file. The file being replaced is kept as
//!   `settings.backup.json`. One Arden Code at a time writes a profile's files: it holds the
//!   profile's lock (ADR 0084).
//! - A file that cannot be understood is renamed to `settings.invalid-<date>.json` and the defaults
//!   are used, so nothing a person wrote is lost and the app never fails to start. When it cannot be
//!   kept that way, or was made by a newer Arden Code, it is left as it is and nothing is saved over
//!   it until it is fixed by hand.
//! - Keys a person added by hand are kept when the app saves, and go into an exported backup and
//!   back out of it when it is imported.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use arden_core::error::{AppError, ErrorCode};
use schemars::schema_for;
use serde_json::Value;
use time::OffsetDateTime;

use crate::migrate::{MigrateError, migrate};
use crate::settings::normalize_numbers;
use crate::settings::{CURRENT_VERSION, Settings};

/// The settings file.
pub const FILE: &str = "settings.json";
/// The JSON Schema next to it, so editors can autocomplete the file.
pub const SCHEMA_FILE: &str = "settings.schema.json";
/// The file that was replaced by the last save.
pub const BACKUP_FILE: &str = "settings.backup.json";

/// What loading found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Loaded {
    pub settings: Settings,
    /// Set when the file could not be used and the defaults are in effect (`ARD-SET-002`,
    /// `ARD-SET-006`, `ARD-SET-007`), or could not be written (`ARD-SET-001`).
    pub notice: Option<AppError>,
    /// Whether the file must be left as it is: nothing may be saved over it until it is fixed.
    pub read_only: bool,
}

/// Why a settings file cannot be used.
enum Unusable {
    /// It was made by a newer Arden Code.
    Newer(String),
    /// It is not settings this version can read.
    Invalid(String),
}

/// The JSON Schema of the settings file.
///
/// # Panics
///
/// Never in practice: the schema is plain data that always serializes.
#[must_use]
pub fn schema() -> String {
    let mut text = serde_json::to_string_pretty(&schema_for!(Settings)).expect("a schema is JSON");
    text.push('\n');
    text
}

fn save_failed(error: &dyn std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::SettingsSave).with_details(error.to_string())
}

/// Copies `from` into `into`, key by key, so that objects merge instead of being replaced.
fn merge(into: &mut Value, from: &Value) {
    match (into, from) {
        (Value::Object(into), Value::Object(from)) => {
            for (key, value) in from {
                match into.get_mut(key) {
                    Some(existing) => merge(existing, value),
                    None => {
                        into.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        (into, from) => *into = from.clone(),
    }
}

/// The settings laid over `base`, which holds anything a person added.
fn compose(mut base: Value, settings: &Settings) -> Result<Value, AppError> {
    if !base.is_object() {
        base = Value::Object(serde_json::Map::new());
    }
    let typed = serde_json::to_value(settings).map_err(|error| save_failed(&error))?;
    merge(&mut base, &typed);
    // The shortcuts a person changed are a set of entries that can shrink. Merging would keep an
    // entry that was removed, so this one is replaced.
    if let Some(shortcuts) = typed.pointer("/keyboard/shortcuts")
        && let Some(target) = base.pointer_mut("/keyboard")
        && let Value::Object(target) = target
    {
        target.insert("shortcuts".to_owned(), shortcuts.clone());
    }
    Ok(base)
}

/// How many temporary files this run has made, so that each save has one of its own.
static TEMPORARY: AtomicU64 = AtomicU64::new(0);

/// Writes `text` to `path` through a temporary file of its own next to it, flushed to the disk before
/// it takes the file's place, so a crash leaves the old file or the new one and never half of one.
fn replace(path: &Path, text: &str) -> io::Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (temporary, mut file) = loop {
        let number = TEMPORARY.fetch_add(1, Ordering::Relaxed);
        let candidate = dir.join(format!("{name}.{}-{number}.tmp", std::process::id()));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => break (candidate, file),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    };
    let written = file
        .write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| {
            drop(file);
            fs::rename(&temporary, path)
        });
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written?;
    // The rename itself is kept by flushing the folder, where the system allows it.
    #[cfg(unix)]
    if let Ok(folder) = fs::File::open(dir) {
        let _ = folder.sync_all();
    }
    Ok(())
}

/// Writes the settings on top of `base` (which holds anything a person added), atomically.
fn write(dir: &Path, base: Value, settings: &Settings) -> Result<(), AppError> {
    fs::create_dir_all(dir).map_err(|error| save_failed(&error))?;

    let mut file = compose(base, settings)?;
    if let Value::Object(object) = &mut file {
        object.insert(
            "$schema".to_owned(),
            Value::from(format!("./{SCHEMA_FILE}")),
        );
    }
    let mut text = serde_json::to_string_pretty(&file).map_err(|error| save_failed(&error))?;
    text.push('\n');

    let path = dir.join(FILE);
    if path.exists() {
        // The last known good file. Failing to keep it must not stop the save.
        let _ = fs::copy(&path, dir.join(BACKUP_FILE));
    }
    replace(&path, &text).map_err(|error| save_failed(&format!("{}: {error}", path.display())))
}

/// The file as it is now, so that a save can keep what a person added. Anything unusable is ignored.
fn existing(dir: &Path) -> Value {
    fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null)
}

/// Saves the settings.
///
/// # Errors
///
/// `ARD-SET-001` when the folder or the file cannot be written.
pub fn save(dir: &Path, settings: &Settings) -> Result<(), AppError> {
    write(dir, existing(dir), settings)
}

/// Settings read from a backup, with what a person had added to it.
#[derive(Debug, Clone, PartialEq)]
pub struct Imported {
    pub settings: Settings,
    /// The backup as it was read, brought up to date, so that a save can keep what a person added.
    file: Value,
}

/// Saves settings read from a backup, with what a person had added to it. What the person added to
/// the settings file now stays too, unless the backup has something else under the same name.
///
/// # Errors
///
/// `ARD-SET-001` when the folder or the file cannot be written.
pub fn save_imported(dir: &Path, imported: &Imported) -> Result<(), AppError> {
    let mut base = existing(dir);
    if !base.is_object() {
        base = Value::Object(serde_json::Map::new());
    }
    merge(&mut base, &imported.file);
    write(dir, base, &imported.settings)
}

/// The settings as text for a file that is shared or backed up, laid out like `settings.json`.
///
/// # Panics
///
/// Never in practice: the settings are plain data that always serialize.
#[must_use]
pub fn export_text(settings: &Settings) -> String {
    let mut text = serde_json::to_string_pretty(settings).expect("settings are JSON");
    text.push('\n');
    text
}

/// Writes a backup of the settings to a file of the person's choosing: the settings, with what a
/// person added to the settings file in `dir`, so that importing the backup brings both back.
///
/// # Errors
///
/// `ARD-SET-004` when the file cannot be written.
pub fn export_to(path: &Path, dir: &Path, settings: &Settings) -> Result<(), AppError> {
    let failed = |error: &dyn std::fmt::Display| {
        AppError::new(ErrorCode::SettingsExport).with_details(error.to_string())
    };
    let mut file = compose(existing(dir), settings).map_err(|error| failed(&error))?;
    if let Value::Object(object) = &mut file {
        // It points at the schema next to settings.json, which is not next to a backup.
        object.remove("$schema");
    }
    let mut text = serde_json::to_string_pretty(&file).map_err(|error| failed(&error))?;
    text.push('\n');
    fs::write(path, text).map_err(|error| failed(&error))
}

/// Reads settings from text that was exported (or written by hand). Unknown keys are ignored,
/// missing settings take their defaults and numbers are brought inside their limits, like when
/// the app starts.
///
/// # Errors
///
/// `ARD-SET-003` when the text is not valid settings.
pub fn import(text: &str) -> Result<Settings, AppError> {
    read_backup(text).map(|imported| imported.settings)
}

fn read_backup(text: &str) -> Result<Imported, AppError> {
    let refused = |reason: String| AppError::new(ErrorCode::SettingsImport).with_details(reason);
    if !holds_settings(text) {
        // A file of something else, or one with nothing to change: importing it would only put
        // every setting back to its default, which Reset settings does on purpose.
        return Err(refused(
            "the file holds no settings of Arden Code's".to_owned(),
        ));
    }
    parse(text)
        .map(|(settings, file, _)| Imported { settings, file })
        .map_err(|(Unusable::Newer(reason) | Unusable::Invalid(reason))| refused(reason))
}

/// Whether `text` is an object with at least one setting in it: a group of settings, such as
/// `appearance`, or `theme`, which files kept before settings were grouped.
fn holds_settings(text: &str) -> bool {
    let Ok(Value::Object(file)) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    let Ok(Value::Object(known)) = serde_json::to_value(Settings::default()) else {
        return false;
    };
    file.keys()
        .any(|key| key == "theme" || (key != "version" && known.contains_key(key)))
}

/// Reads settings from a file of the person's choosing, with what a person added to it.
///
/// # Errors
///
/// `ARD-SET-003` when the file cannot be read or is not valid settings.
pub fn import_from(path: &Path) -> Result<Imported, AppError> {
    let text = fs::read_to_string(path).map_err(|error| {
        AppError::new(ErrorCode::SettingsImport)
            .with_details(format!("the file could not be read: {error}"))
    })?;
    read_backup(&text)
}

fn write_schema(dir: &Path) -> io::Result<()> {
    let text = schema();
    let path = dir.join(SCHEMA_FILE);
    if fs::read_to_string(&path).is_ok_and(|current| current == text) {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    fs::write(path, text)
}

/// Reads and upgrades a settings file. The second value says whether it was upgraded.
fn parse(text: &str) -> Result<(Settings, Value, bool), Unusable> {
    let file: Value = serde_json::from_str(text)
        .map_err(|error| Unusable::Invalid(format!("the file is not valid JSON: {error}")))?;
    let was_current =
        file.get("version").and_then(Value::as_u64) == Some(u64::from(CURRENT_VERSION));
    let upgraded = migrate(file).map_err(|error| match error {
        MigrateError::FromTheFuture(_) => Unusable::Newer(error.to_string()),
        _ => Unusable::Invalid(error.to_string()),
    })?;
    // Anything missing from the file takes its default: the file is laid over the defaults.
    let mut complete = serde_json::to_value(Settings::default())
        .map_err(|error| Unusable::Invalid(format!("the defaults could not be read: {error}")))?;
    merge(&mut complete, &upgraded);
    // A number outside its limits, or with a fraction, is brought to the nearest allowed whole
    // number before it is read, so it cannot make the whole file unreadable.
    normalize_numbers(&mut complete);
    let mut settings: Settings = serde_json::from_value(complete).map_err(|error| {
        Unusable::Invalid(format!(
            "a setting has a value that is not allowed: {error}"
        ))
    })?;
    settings.clamp();
    Ok((settings, upgraded, !was_current))
}

/// The settings as they are in the file now, without creating, moving or rewriting anything.
/// `None` when there is no usable file. For things that must be known before the app is up.
#[must_use]
pub fn peek(dir: &Path) -> Option<Settings> {
    let text = fs::read_to_string(dir.join(FILE)).ok()?;
    parse(&text).ok().map(|(settings, _, _)| settings)
}

/// Whether the file can be used right now: it is missing (the defaults will be written) or valid.
#[must_use]
pub fn is_usable(dir: &Path) -> bool {
    match fs::read_to_string(dir.join(FILE)) {
        Ok(text) => parse(&text).is_ok(),
        Err(error) => error.kind() == io::ErrorKind::NotFound,
    }
}

/// Moves a file that cannot be used out of the way, keeping it for the person to fix, or copies it
/// when it cannot be moved. Fails when it could be neither: then it must not be replaced.
fn keep_invalid_copy(dir: &Path, now: OffsetDateTime) -> io::Result<PathBuf> {
    let stamp = format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    );
    let path = dir.join(FILE);
    let mut target: PathBuf = dir.join(format!("settings.invalid-{stamp}.json"));
    let mut attempt = 2;
    while target.exists() {
        target = dir.join(format!("settings.invalid-{stamp}-{attempt}.json"));
        attempt += 1;
    }
    if fs::rename(&path, &target).is_err() {
        fs::copy(&path, &target)?;
    }
    Ok(target)
}

/// Loads the settings. It never fails: whatever is wrong with the file, the app gets settings it can
/// use, and a notice when the defaults had to stand in for a file that could not be used.
#[must_use]
pub fn load(dir: &Path) -> Loaded {
    load_at(dir, OffsetDateTime::now_utc())
}

/// [`load`] with the time given, so that tests can predict the name of the kept copy.
#[must_use]
pub fn load_at(dir: &Path, now: OffsetDateTime) -> Loaded {
    // The schema is a convenience; the app works without it.
    let _ = write_schema(dir);

    let text = match fs::read_to_string(dir.join(FILE)) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let settings = Settings::default();
            let notice = save(dir, &settings).err();
            return Loaded {
                settings,
                notice,
                read_only: false,
            };
        }
        Err(error) => {
            return left_as_it_is(
                ErrorCode::SettingsReadOnly,
                &format!("the file could not be read: {error}"),
            );
        }
    };

    match parse(&text) {
        Ok((settings, upgraded, was_upgraded)) => {
            // Bring the file up to date, keeping what the person had added.
            let notice = if was_upgraded {
                write(dir, upgraded, &settings).err()
            } else {
                None
            };
            Loaded {
                settings,
                notice,
                read_only: false,
            }
        }
        Err(Unusable::Newer(reason)) => left_as_it_is(ErrorCode::SettingsNewer, &reason),
        Err(Unusable::Invalid(reason)) => use_defaults(dir, now, &reason),
    }
}

/// The defaults, with the file left as it is and nothing to be saved over it.
fn left_as_it_is(code: ErrorCode, reason: &str) -> Loaded {
    tracing::warn!(
        code = code.as_str(),
        reason,
        "the settings file is left as it is; the defaults are in use and nothing is saved"
    );
    Loaded {
        settings: Settings::default(),
        notice: Some(AppError::new(code).with_details(reason)),
        read_only: true,
    }
}

fn use_defaults(dir: &Path, now: OffsetDateTime, reason: &str) -> Loaded {
    // The person's file is kept before anything takes its place, or nothing takes its place.
    if let Err(error) = keep_invalid_copy(dir, now) {
        return left_as_it_is(
            ErrorCode::SettingsReadOnly,
            &format!("{reason}; it could not be kept aside: {error}"),
        );
    }
    tracing::warn!(
        reason,
        "the settings file cannot be used; falling back to the defaults"
    );
    let settings = Settings::default();
    let details = match save(dir, &settings) {
        Ok(()) => reason.to_owned(),
        Err(error) => format!("{reason}; the defaults could not be saved: {error}"),
    };
    Loaded {
        settings,
        notice: Some(AppError::new(ErrorCode::SettingsInvalid).with_details(details)),
        read_only: false,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use arden_core::error::ErrorCode;
    use serde_json::Value;
    use time::macros::datetime;

    use super::*;
    use crate::settings::{CURRENT_VERSION, SettingChange, Settings, Theme};

    const NOW: time::OffsetDateTime = datetime!(2026-09-30 14:05:09 UTC);

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn read_json(path: &Path) -> Value {
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn the_first_launch_uses_the_defaults_and_creates_the_files_people_can_find() {
        let folder = tempfile::tempdir().unwrap();

        let loaded = load_at(folder.path(), NOW);

        assert_eq!(loaded.settings, Settings::default());
        assert!(loaded.notice.is_none());
        assert_eq!(
            names(folder.path()),
            ["settings.json", "settings.schema.json"]
        );
        assert_eq!(
            read_json(&folder.path().join("settings.json"))["appearance"]["theme"],
            "system"
        );
    }

    #[test]
    fn a_saved_setting_survives_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let mut settings = Settings::default();
        settings.apply(SettingChange::AppearanceTheme(Theme::Dark));

        save(folder.path(), &settings).unwrap();
        let loaded = load_at(folder.path(), NOW);

        assert_eq!(loaded.settings.appearance.theme, Theme::Dark);
        assert!(loaded.notice.is_none());
    }

    #[test]
    fn the_file_points_editors_at_its_schema_and_stays_readable() {
        let folder = tempfile::tempdir().unwrap();

        save(folder.path(), &Settings::default()).unwrap();

        let text = fs::read_to_string(folder.path().join("settings.json")).unwrap();
        assert_eq!(
            read_json(&folder.path().join("settings.json"))["$schema"],
            "./settings.schema.json"
        );
        assert!(
            text.contains("\n  "),
            "the file is indented so a person can read it"
        );
        assert!(text.ends_with('\n'));
    }

    #[test]
    fn the_schema_describes_the_settings_for_autocomplete() {
        let folder = tempfile::tempdir().unwrap();
        let _ = load_at(folder.path(), NOW);

        let schema = read_json(&folder.path().join("settings.schema.json"));

        assert_eq!(schema["type"], "object");
        let text = schema.to_string();
        for theme in ["system", "light", "dark"] {
            assert!(
                text.contains(&format!("\"{theme}\"")),
                "{theme} is missing from the schema"
            );
        }
        assert!(text.contains("appearance") && text.contains("theme"));
    }

    #[test]
    fn saving_keeps_the_previous_file_as_a_backup_and_leaves_nothing_else_behind() {
        let folder = tempfile::tempdir().unwrap();
        let mut first = Settings::default();
        first.apply(SettingChange::AppearanceTheme(Theme::Light));
        save(folder.path(), &first).unwrap();
        let mut second = Settings::default();
        second.apply(SettingChange::AppearanceTheme(Theme::Dark));

        save(folder.path(), &second).unwrap();

        assert_eq!(
            read_json(&folder.path().join("settings.json"))["appearance"]["theme"],
            "dark"
        );
        assert_eq!(
            read_json(&folder.path().join("settings.backup.json"))["appearance"]["theme"],
            "light"
        );
        assert_eq!(
            names(folder.path()),
            ["settings.backup.json", "settings.json"]
        );
    }

    #[test]
    fn a_broken_file_is_kept_as_a_timestamped_copy_and_the_defaults_take_over() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join("settings.json"),
            "{ \"appearance\": { \"theme\": ",
        )
        .unwrap();

        let loaded = load_at(folder.path(), NOW);

        assert_eq!(loaded.settings, Settings::default());
        let notice = loaded.notice.expect("the person is told");
        assert_eq!(notice.code, ErrorCode::SettingsInvalid);
        assert!(
            notice.details.is_some(),
            "the reason is recorded for the log"
        );
        // The damaged text is kept, so nothing the person wrote is lost.
        assert_eq!(
            fs::read_to_string(folder.path().join("settings.invalid-20260930-140509.json"))
                .unwrap(),
            "{ \"appearance\": { \"theme\": "
        );
        // A good file replaces it.
        assert_eq!(
            read_json(&folder.path().join("settings.json"))["version"],
            CURRENT_VERSION
        );
    }

    #[test]
    fn a_file_with_a_wrong_kind_of_value_is_treated_the_same_way() {
        for bad in [
            r#"{"version":1,"appearance":{"theme":"purple"}}"#,
            r#"{"version":1,"appearance":{"theme":5}}"#,
            r#"{"version":1,"appearance":[]}"#,
            "[]",
            "not json at all",
            "",
        ] {
            let folder = tempfile::tempdir().unwrap();
            fs::write(folder.path().join("settings.json"), bad).unwrap();

            let loaded = load_at(folder.path(), NOW);

            assert_eq!(loaded.settings, Settings::default(), "{bad}");
            assert_eq!(
                loaded.notice.map(|notice| notice.code),
                Some(ErrorCode::SettingsInvalid),
                "{bad}"
            );
            assert!(
                names(folder.path()).contains(&"settings.invalid-20260930-140509.json".to_owned()),
                "{bad}"
            );
        }
    }

    #[test]
    fn an_older_file_is_upgraded_in_place_and_keeps_the_settings_it_had() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("settings.json"), r#"{"theme":"dark"}"#).unwrap();

        let loaded = load_at(folder.path(), NOW);

        assert_eq!(loaded.settings.appearance.theme, Theme::Dark);
        assert!(loaded.notice.is_none(), "an upgrade is not an error");
        let file = read_json(&folder.path().join("settings.json"));
        assert_eq!(file["version"], CURRENT_VERSION);
        assert_eq!(file["appearance"]["theme"], "dark");
        // The file as it was before the upgrade is the last known good one.
        assert_eq!(
            fs::read_to_string(folder.path().join("settings.backup.json")).unwrap(),
            r#"{"theme":"dark"}"#
        );
    }

    #[test]
    fn a_setting_missing_from_the_file_takes_its_default() {
        for text in [r#"{"version":1}"#, r#"{"version":1,"appearance":{}}"#, "{}"] {
            let folder = tempfile::tempdir().unwrap();
            fs::write(folder.path().join("settings.json"), text).unwrap();

            let loaded = load_at(folder.path(), NOW);

            assert_eq!(loaded.settings, Settings::default(), "{text}");
            assert!(loaded.notice.is_none(), "{text}");
        }
    }

    #[test]
    fn a_number_outside_its_limits_is_brought_to_the_nearest_allowed_one() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join("settings.json"),
            r#"{"version":1,"appearance":{"zoom":900,"codeFontSize":1}}"#,
        )
        .unwrap();

        let loaded = load_at(folder.path(), NOW);

        assert_eq!(loaded.settings.appearance.zoom, 200);
        assert_eq!(loaded.settings.appearance.code_font_size, 11);
        assert!(loaded.notice.is_none(), "this is not a broken file");
    }

    #[test]
    fn a_shortcut_that_was_reset_is_gone_from_the_file_but_what_a_person_added_stays() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join("settings.json"),
            r#"{"version":1,"note":"mine","keyboard":{"shortcuts":{"palette.open":["Ctrl+Shift+O"],"sidebar.toggle":["Ctrl+M"]},"comment":"keep"}}"#,
        )
        .unwrap();
        let mut settings = load_at(folder.path(), NOW).settings;
        assert_eq!(settings.keyboard.shortcuts.len(), 2);

        settings.reset_shortcuts(Some("palette.open"));
        save(folder.path(), &settings).unwrap();

        let file = read_json(&folder.path().join("settings.json"));
        assert_eq!(
            file["keyboard"]["shortcuts"],
            serde_json::json!({ "sidebar.toggle": ["Ctrl+M"] })
        );
        assert_eq!(file["keyboard"]["comment"], "keep");
        assert_eq!(file["note"], "mine");
    }

    #[test]
    fn exported_settings_can_be_imported_again() {
        let folder = tempfile::tempdir().unwrap();
        let mut settings = Settings::default();
        settings.apply(SettingChange::AppearanceTheme(Theme::Dark));
        settings.apply(SettingChange::AppearanceZoom(150));
        settings.set_shortcuts("palette.open", &["Ctrl+Shift+O".to_owned()]);
        let path = folder.path().join("backup.json");

        export_to(&path, folder.path(), &settings).unwrap();
        let imported = import_from(&path).unwrap();

        assert_eq!(imported.settings, settings);
    }

    #[test]
    fn an_export_is_readable_by_a_person() {
        let text = export_text(&Settings::default());

        assert!(text.contains("\n  "), "indented");
        assert!(text.ends_with('\n'));
        assert!(text.contains("\"appearance\""));
    }

    #[test]
    fn importing_fills_in_what_is_missing_and_brings_numbers_inside_their_limits() {
        let imported = import(r#"{"version":1,"appearance":{"zoom":900}}"#).unwrap();

        assert_eq!(imported.appearance.zoom, 200);
        assert_eq!(imported.appearance.theme, Theme::System);
    }

    #[test]
    fn importing_something_that_is_not_settings_is_refused_with_the_import_code() {
        for bad in [
            "",
            "not json",
            "[]",
            r#"{"appearance":{"theme":"purple"}}"#,
            r#"{"version":999}"#,
        ] {
            let error = import(bad).expect_err(bad);

            assert_eq!(error.code, ErrorCode::SettingsImport, "{bad}");
            assert!(error.details.is_some(), "{bad}");
        }
    }

    #[test]
    fn importing_a_file_that_is_not_there_is_refused_with_the_import_code() {
        let folder = tempfile::tempdir().unwrap();

        let error = import_from(&folder.path().join("missing.json")).unwrap_err();

        assert_eq!(error.code, ErrorCode::SettingsImport);
    }

    #[test]
    fn exporting_to_a_place_that_cannot_be_written_is_refused_with_the_export_code() {
        let folder = tempfile::tempdir().unwrap();

        let error = export_to(
            &folder.path().join("no-such-folder").join("x.json"),
            folder.path(),
            &Settings::default(),
        )
        .unwrap_err();

        assert_eq!(error.code, ErrorCode::SettingsExport);
    }

    #[test]
    fn peeking_reads_the_file_and_changes_nothing() {
        let folder = tempfile::tempdir().unwrap();
        assert!(peek(folder.path()).is_none(), "no file, nothing is created");
        assert!(names(folder.path()).is_empty());

        fs::write(
            folder.path().join("settings.json"),
            r#"{"version":1,"advanced":{"hardwareAcceleration":false}}"#,
        )
        .unwrap();
        let seen = peek(folder.path()).unwrap();

        assert!(!seen.advanced.hardware_acceleration);
        assert_eq!(names(folder.path()), ["settings.json"]);

        fs::write(folder.path().join("settings.json"), "not json").unwrap();
        assert!(
            peek(folder.path()).is_none(),
            "a broken file is left for load to deal with"
        );
        assert_eq!(names(folder.path()), ["settings.json"]);
    }

    #[test]
    fn what_a_person_adds_by_hand_survives_a_load() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join("settings.json"),
            r#"{"$schema":"./settings.schema.json","version":1,"appearance":{"theme":"light"}}"#,
        )
        .unwrap();

        let loaded = load_at(folder.path(), NOW);

        assert_eq!(loaded.settings.appearance.theme, Theme::Light);
        assert!(loaded.notice.is_none());
        assert!(
            !names(folder.path())
                .iter()
                .any(|name| name.contains("invalid"))
        );
    }

    #[test]
    fn saving_into_a_folder_that_cannot_be_written_reports_the_settings_code() {
        let folder = tempfile::tempdir().unwrap();
        // A file where the folder should be.
        let blocked = folder.path().join("blocked");
        fs::write(&blocked, "in the way").unwrap();

        let error = save(&blocked.join("inside"), &Settings::default()).unwrap_err();

        assert_eq!(error.code, ErrorCode::SettingsSave);
    }

    /// Makes `folder` one nothing can be written in, until the returned guard is dropped.
    #[cfg(unix)]
    fn read_only(folder: &Path) -> impl Drop + use<> {
        use std::os::unix::fs::PermissionsExt;

        struct Writable(std::path::PathBuf);
        impl Drop for Writable {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755));
            }
        }
        fs::set_permissions(folder, fs::Permissions::from_mode(0o555)).unwrap();
        Writable(folder.to_path_buf())
    }

    #[cfg(unix)]
    #[test]
    fn an_invalid_file_that_cannot_be_kept_aside_is_left_as_it_is_and_nothing_is_saved() {
        let folder = tempfile::tempdir().unwrap();
        write_schema(folder.path()).unwrap();
        fs::write(folder.path().join(FILE), "{ broken").unwrap();
        let guard = read_only(folder.path());

        let loaded = load_at(folder.path(), NOW);
        drop(guard);

        assert_eq!(loaded.settings, Settings::default());
        assert!(loaded.read_only);
        assert_eq!(
            loaded.notice.map(|notice| notice.code),
            Some(ErrorCode::SettingsReadOnly)
        );
        assert_eq!(
            fs::read_to_string(folder.path().join(FILE)).unwrap(),
            "{ broken"
        );
    }

    #[test]
    fn a_file_from_a_newer_arden_code_stays_where_it_is_and_nothing_is_saved() {
        let folder = tempfile::tempdir().unwrap();
        let text = r#"{ "version": 99, "appearance": { "theme": "dark" } }"#;
        fs::write(folder.path().join(FILE), text).unwrap();

        let loaded = load_at(folder.path(), NOW);

        assert!(loaded.read_only);
        assert_eq!(
            loaded.notice.map(|notice| notice.code),
            Some(ErrorCode::SettingsNewer)
        );
        assert_eq!(fs::read_to_string(folder.path().join(FILE)).unwrap(), text);
        assert_eq!(names(folder.path()), [FILE, SCHEMA_FILE]);
    }

    #[test]
    fn numbers_out_of_their_limits_or_with_fractions_are_brought_inside_them() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join(FILE),
            r#"{ "version": 1,
                 "appearance": { "theme": "dark", "zoom": 99999, "codeFontSize": -3 },
                 "layout": { "sidebarWidth": 300.6, "inspectorWidth": 1e300 } }"#,
        )
        .unwrap();

        let loaded = load_at(folder.path(), NOW);

        assert!(loaded.notice.is_none(), "{:?}", loaded.notice);
        assert_eq!(
            loaded.settings.appearance.theme,
            Theme::Dark,
            "the rest is kept"
        );
        assert_eq!(loaded.settings.appearance.zoom, 200);
        assert_eq!(loaded.settings.appearance.code_font_size, 11);
        assert_eq!(
            loaded.settings.layout.sidebar_width, 301,
            "rounded to the nearest"
        );
        assert_eq!(loaded.settings.layout.inspector_width, 640);
    }

    #[test]
    fn a_file_that_holds_no_settings_is_not_imported() {
        for text in [
            r#"{ "name": "my-package", "dependencies": {} }"#,
            r#"{ "version": 1 }"#,
            r#"{ "$schema": "./settings.schema.json", "version": 1 }"#,
            "{}",
        ] {
            let error = import(text).expect_err(text);
            assert_eq!(error.code, ErrorCode::SettingsImport, "{text}");
        }
    }

    #[test]
    fn exported_settings_and_settings_from_before_versions_are_imported() {
        let mut settings = Settings::default();
        settings.appearance.theme = Theme::Dark;

        assert_eq!(import(&export_text(&settings)).unwrap(), settings);
        assert_eq!(
            import(r#"{ "theme": "dark" }"#).unwrap().appearance.theme,
            Theme::Dark
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_first_launch_that_cannot_write_its_settings_says_where_and_why() {
        let folder = tempfile::tempdir().unwrap();
        let guard = read_only(folder.path());

        let loaded = load_at(folder.path(), NOW);
        drop(guard);

        assert_eq!(loaded.settings, Settings::default());
        let notice = loaded.notice.expect("a notice");
        assert_eq!(notice.code, ErrorCode::SettingsSave);
        let details = notice.details.unwrap_or_default();
        assert!(
            details.contains(&folder.path().join(FILE).display().to_string()),
            "{details}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_upgrade_that_cannot_be_written_says_so() {
        let folder = tempfile::tempdir().unwrap();
        write_schema(folder.path()).unwrap();
        fs::write(folder.path().join(FILE), r#"{ "theme": "dark" }"#).unwrap();
        let guard = read_only(folder.path());

        let loaded = load_at(folder.path(), NOW);
        drop(guard);

        assert_eq!(loaded.settings.appearance.theme, Theme::Dark);
        assert_eq!(
            loaded.notice.map(|notice| notice.code),
            Some(ErrorCode::SettingsSave)
        );
    }

    #[test]
    fn a_save_does_not_depend_on_one_fixed_temporary_name() {
        let folder = tempfile::tempdir().unwrap();
        // Something left at the name a save once always used, such as by a save that stopped.
        fs::create_dir(folder.path().join("settings.json.tmp")).unwrap();
        let mut settings = Settings::default();
        settings.apply(SettingChange::AppearanceTheme(Theme::Dark));

        save(folder.path(), &settings).unwrap();

        assert_eq!(
            read_json(&folder.path().join("settings.json"))["appearance"]["theme"],
            "dark"
        );
        assert_eq!(names(folder.path()), ["settings.json", "settings.json.tmp"]);
    }

    #[test]
    fn a_backup_keeps_what_a_person_added_and_brings_it_back() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join("settings.json"),
            r#"{"version":1,"note":"mine","appearance":{"theme":"dark","mine":true}}"#,
        )
        .unwrap();
        let settings = load_at(folder.path(), NOW).settings;
        let backup = folder.path().join("backup.json");

        export_to(&backup, folder.path(), &settings).unwrap();

        let exported = read_json(&backup);
        assert_eq!(exported["note"], "mine");
        assert_eq!(exported["appearance"]["mine"], true);
        assert_eq!(exported["appearance"]["theme"], "dark");
        assert!(
            exported.get("$schema").is_none(),
            "the schema is next to settings.json only"
        );

        // Restored into a profile that never had them.
        let other = tempfile::tempdir().unwrap();
        save(other.path(), &Settings::default()).unwrap();
        let imported = import_from(&backup).unwrap();
        save_imported(other.path(), &imported).unwrap();

        let restored = read_json(&other.path().join("settings.json"));
        assert_eq!(restored["note"], "mine");
        assert_eq!(restored["appearance"]["mine"], true);
        assert_eq!(restored["appearance"]["theme"], "dark");
        assert_eq!(restored["version"], CURRENT_VERSION);
    }
}
