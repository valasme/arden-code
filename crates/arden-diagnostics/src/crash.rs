//! Crash reports: what a Rust panic leaves behind for the user to share.

use std::backtrace::Backtrace;
use std::fs;
use std::io::{self, Write as _};
use std::panic::{self, PanicHookInfo};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::redact::Redactor;

/// Makes every panic write a report into `folder`, then carries on with the previous hook, which
/// prints the panic as usual. Nothing in a report leaves the machine unless the user shares it.
pub fn install_panic_hook(folder: &Path, version: &'static str, redactor: Redactor) {
    let folder = folder.to_path_buf();
    let previous = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        write_report(&folder, version, &redactor, info);
        previous(info);
    }));
}

const ACKNOWLEDGED: &str = "acknowledged.txt";

fn is_report(name: &str) -> bool {
    name.starts_with("crash-") && name.to_lowercase().ends_with(".json")
}

/// The names of the crash reports in `folder`, oldest first.
fn reports(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_report(name))
        .collect();
    names.sort();
    names
}

/// The crash reports the person has not been told about yet: the reason to offer diagnostics after
/// a crash.
#[must_use]
pub fn pending(folder: &Path) -> Vec<String> {
    let seen = fs::read_to_string(folder.join(ACKNOWLEDGED)).unwrap_or_default();
    let seen: Vec<&str> = seen.lines().collect();
    reports(folder)
        .into_iter()
        .filter(|name| !seen.contains(&name.as_str()))
        .collect()
}

/// Remembers that the person has been told about `shown`, the reports they were shown. A report
/// written since stays pending. The reports stay, so that a diagnostics bundle can still include
/// them. The note is replaced whole, so a failure leaves the one before it.
///
/// # Errors
///
/// Returns an error when the note cannot be written.
pub fn acknowledge(folder: &Path, shown: &[String]) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    let note = folder.join(ACKNOWLEDGED);
    let before = match fs::read_to_string(&note) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error),
    };
    let present = reports(folder);
    // What is remembered is what is still there, so the note does not grow for ever.
    let mut seen: Vec<&str> = before
        .lines()
        .chain(shown.iter().map(String::as_str))
        .filter(|name| present.iter().any(|report| report == name))
        .collect();
    seen.sort_unstable();
    seen.dedup();
    let mut text = seen.join("\n");
    text.push('\n');
    let temporary = folder.join(format!("{ACKNOWLEDGED}.{}.tmp", std::process::id()));
    fs::write(&temporary, text)?;
    fs::rename(&temporary, &note).inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}

fn message(info: &PanicHookInfo<'_>) -> String {
    let payload = info.payload();
    payload
        .downcast_ref::<&str>()
        .map(|text| (*text).to_owned())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "a panic without a text message".to_owned())
}

fn write_report(folder: &Path, version: &str, redactor: &Redactor, info: &PanicHookInfo<'_>) {
    let now = OffsetDateTime::now_utc();
    let location = info.location().map_or_else(
        || "unknown".to_owned(),
        |place| format!("{}:{}:{}", place.file(), place.line(), place.column()),
    );
    let report = serde_json::json!({
        "version": version,
        "timestamp": now.format(&Rfc3339).unwrap_or_default(),
        "thread": std::thread::current().name().unwrap_or("unnamed"),
        "message": message(info),
        "location": location,
        "backtrace": Backtrace::force_capture().to_string(),
    });
    let text = redactor.redact(&serde_json::to_string_pretty(&report).unwrap_or_default());

    // Failing to write the report is not worth a second panic inside a panic hook.
    let _ = keep(folder, &text, now);
}

/// How many crash reports are kept: the newest. One crash repeated at every start cannot fill the
/// disk.
const KEPT: usize = 20;

/// How many reports this run has written, so two in the same instant each have their own name.
static WRITTEN: AtomicU64 = AtomicU64::new(0);

/// Writes a report to a file of its own, named so that the names sort oldest first, and removes the
/// oldest beyond [`KEPT`].
fn keep(folder: &Path, text: &str, now: OffsetDateTime) -> io::Result<PathBuf> {
    fs::create_dir_all(folder)?;
    let path = loop {
        let name = format!(
            "crash-{:04}{:02}{:02}-{:02}{:02}{:02}-{:09}-{}-{:04}.json",
            now.year(),
            u8::from(now.month()),
            now.day(),
            now.hour(),
            now.minute(),
            now.second(),
            now.nanosecond(),
            std::process::id(),
            WRITTEN.fetch_add(1, Ordering::Relaxed),
        );
        let path = folder.join(name);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(text.as_bytes())?;
                break path;
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    };
    let all = reports(folder);
    for old in all.iter().take(all.len().saturating_sub(KEPT)) {
        let _ = fs::remove_file(folder.join(old));
    }
    Ok(path)
}

#[cfg(test)]
mod pending_tests {
    use super::*;

    #[test]
    fn a_new_crash_report_is_pending_until_the_person_has_been_told() {
        let folder = tempfile::tempdir().unwrap();
        assert!(
            pending(folder.path()).is_empty(),
            "no reports, nothing to offer"
        );

        fs::write(folder.path().join("crash-20260930-140509-1.json"), "{}").unwrap();
        assert_eq!(pending(folder.path()), ["crash-20260930-140509-1.json"]);

        acknowledge(folder.path(), &pending(folder.path())).unwrap();
        assert!(pending(folder.path()).is_empty());
        assert!(
            folder.path().join("crash-20260930-140509-1.json").exists(),
            "the report is kept"
        );
    }

    #[test]
    fn only_reports_made_after_the_last_time_are_pending_again() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("crash-20260930-140509-1.json"), "{}").unwrap();
        acknowledge(folder.path(), &pending(folder.path())).unwrap();

        fs::write(folder.path().join("crash-20260930-150000-2.json"), "{}").unwrap();

        assert_eq!(pending(folder.path()), ["crash-20260930-150000-2.json"]);
    }

    #[test]
    fn other_files_are_not_crash_reports() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("notes.txt"), "x").unwrap();
        fs::write(folder.path().join("crash-report.txt"), "x").unwrap();

        assert!(pending(folder.path()).is_empty());
    }

    #[test]
    fn a_folder_that_does_not_exist_has_no_pending_reports_and_can_be_acknowledged() {
        let folder = tempfile::tempdir().unwrap();
        let missing = folder.path().join("nowhere");

        assert!(pending(&missing).is_empty());
        acknowledge(&missing, &[]).unwrap();
        assert!(pending(&missing).is_empty());
    }

    #[test]
    fn only_the_reports_the_person_was_shown_are_marked_as_seen() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("crash-20260930-140509-1.json"), "{}").unwrap();
        let shown = pending(folder.path());
        // A report written after the person was shown the others.
        fs::write(folder.path().join("crash-20260930-140510-2.json"), "{}").unwrap();

        acknowledge(folder.path(), &shown).unwrap();

        assert_eq!(pending(folder.path()), ["crash-20260930-140510-2.json"]);
        acknowledge(folder.path(), &pending(folder.path())).unwrap();
        assert!(pending(folder.path()).is_empty(), "both are remembered");
    }

    #[test]
    fn a_note_that_cannot_be_written_is_an_error() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("crash-20260930-140509-1.json"), "{}").unwrap();
        // Something in the way of the note.
        fs::create_dir(folder.path().join(ACKNOWLEDGED)).unwrap();

        assert!(acknowledge(folder.path(), &pending(folder.path())).is_err());
        assert_eq!(pending(folder.path()).len(), 1);
    }

    #[test]
    fn crashes_in_the_same_second_each_keep_their_report() {
        let folder = tempfile::tempdir().unwrap();
        let now = OffsetDateTime::now_utc();

        keep(folder.path(), "one", now).unwrap();
        keep(folder.path(), "two", now).unwrap();

        let names = reports(folder.path());
        assert_eq!(names.len(), 2, "{names:?}");
        let texts: Vec<String> = names
            .iter()
            .map(|name| fs::read_to_string(folder.path().join(name)).unwrap())
            .collect();
        assert_eq!(texts, ["one", "two"], "oldest first");
    }

    #[test]
    fn only_the_newest_reports_are_kept() {
        let folder = tempfile::tempdir().unwrap();
        let start = OffsetDateTime::now_utc();
        for second in 0..i64::try_from(KEPT + 5).unwrap() {
            keep(
                folder.path(),
                &second.to_string(),
                start + time::Duration::seconds(second),
            )
            .unwrap();
        }

        let names = reports(folder.path());
        assert_eq!(names.len(), KEPT);
        assert_eq!(
            fs::read_to_string(folder.path().join(&names[0])).unwrap(),
            "5",
            "the oldest went first"
        );
    }
}
