//! Log files: JSON lines, redacted, one file per day, which goes on in numbered parts once it is
//! full, kept for a limited time and size.
//!
//! Days are UTC days, like every timestamp the app stores.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use time::{Date, Month};

use crate::redact::Redactor;

/// How much log history is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Retention {
    /// Files this many days old or older are deleted.
    pub days: u32,
    /// The total size of all log files, in bytes. The oldest files go first.
    pub max_bytes: u64,
    /// The size of one file, in bytes. A day's log goes on in a new part once its file is full.
    pub file_bytes: u64,
}

/// The longest line written, in bytes. A longer one is cut, and says so.
pub const MAX_LINE: usize = 16 * 1024;

impl Default for Retention {
    fn default() -> Self {
        Self {
            days: 14,
            max_bytes: 100 * 1024 * 1024,
            file_bytes: 10 * 1024 * 1024,
        }
    }
}

const PREFIX: &str = "arden-";
const SUFFIX: &str = ".jsonl";

/// The name of the log file for a day, such as `arden-2026-09-29.jsonl`.
#[must_use]
pub fn file_name(date: Date) -> String {
    part_name(date, 1)
}

/// The name of a part of a day's log: the first is [`file_name`], the next `arden-2026-09-29.2.jsonl`.
fn part_name(date: Date, part: u32) -> String {
    let day = format!(
        "{PREFIX}{:04}-{:02}-{:02}",
        date.year(),
        u8::from(date.month()),
        date.day()
    );
    if part <= 1 {
        format!("{day}{SUFFIX}")
    } else {
        format!("{day}.{part}{SUFFIX}")
    }
}

/// The day and the part a log file name stands for, or `None` for any other file.
pub(crate) fn parse_file_name(name: &str) -> Option<(Date, u32)> {
    let stem = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?;
    let (stem, part) = match stem.split_once('.') {
        Some((stem, part)) => (stem, part.parse::<u32>().ok().filter(|part| *part >= 2)?),
        None => (stem, 1),
    };
    let date = parse_day(stem)?;
    Some((date, part))
}

fn parse_day(stem: &str) -> Option<Date> {
    let mut parts = stem.split('-');
    let year: i32 = parts.next()?.parse().ok()?;
    let month: u8 = parts.next()?.parse().ok()?;
    let day: u8 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Date::from_calendar_date(year, Month::try_from(month).ok()?, day).ok()
}

/// The log files in `folder`, oldest first: by day, then by part.
pub(crate) fn log_files(folder: &Path) -> Vec<((Date, u32), PathBuf, u64)> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut logs: Vec<((Date, u32), PathBuf, u64)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let at = parse_file_name(&entry.file_name().to_string_lossy())?;
            // A folder or a link with a log file's name is not one (F-213).
            let metadata = entry.metadata().ok().filter(fs::Metadata::is_file)?;
            Some((at, entry.path(), metadata.len()))
        })
        .collect();
    logs.sort_by_key(|(at, _, _)| *at);
    logs
}

/// What a pass over the log files left.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pruned {
    /// Log files that should have gone but could not be deleted, such as one another program has
    /// open.
    pub not_deleted: usize,
    /// The size of the log files that are left, in bytes, the ones not deleted included.
    pub bytes_left: u64,
}

/// Deletes log files that are too old, then the oldest ones until the total size fits. The file
/// being written, today's last part, is never deleted. Files that are not logs are left alone.
// What a pass left is for the writer to say; a pass for its own sake can leave it unread.
#[allow(clippy::must_use_candidate)]
pub fn prune(folder: &Path, today: Date, retention: Retention) -> Pruned {
    prune_with(folder, today, retention, |path| fs::remove_file(path))
}

/// As [`prune`], deleting with `remove`. A file that could not be deleted is still there: it counts
/// in the size until it is gone, so newer files go in its place to fit the cap (F-478).
fn prune_with(
    folder: &Path,
    today: Date,
    retention: Retention,
    remove: impl Fn(&Path) -> io::Result<()>,
) -> Pruned {
    let mut logs = log_files(folder);
    let mut stuck: Vec<PathBuf> = Vec::new();
    let expired = |date: Date| (today - date).whole_days() >= i64::from(retention.days);
    logs.retain(|((date, _), path, _)| {
        if !expired(*date) || *date == today {
            return true;
        }
        if remove(path).is_ok() {
            return false;
        }
        stuck.push(path.clone());
        true
    });

    let current = logs
        .iter()
        .filter(|((date, _), _, _)| *date == today)
        .map(|(at, _, _)| *at)
        .max();
    let mut total: u64 = logs.iter().map(|(_, _, size)| size).sum();
    for (at, path, size) in &logs {
        if total <= retention.max_bytes || Some(*at) == current {
            break;
        }
        if stuck.contains(path) {
            continue;
        }
        if remove(path).is_ok() {
            total -= size;
        } else {
            stuck.push(path.clone());
        }
    }
    Pruned {
        not_deleted: stuck.len(),
        bytes_left: total,
    }
}

/// A line for the log that says old log files could not be deleted, or `None` when all were. It
/// is written straight into the log file, not through the app's logging, which writes through the
/// writer that is pruning.
fn not_deleted_line(count: usize) -> Option<String> {
    if count == 0 {
        return None;
    }
    let timestamp = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .ok()?;
    let line = serde_json::json!({
        "timestamp": timestamp,
        "level": "WARN",
        "fields": {
            "message": format!(
                "{count} old log files could not be deleted. They are deleted once nothing has them open."
            ),
        },
        "target": "arden_diagnostics::logfiles",
    });
    Some(format!("{line}\n"))
}

/// A line no longer than [`MAX_LINE`] with its end. A longer one keeps what it can of its message,
/// and says it was cut, so it can still be read as JSON.
fn bounded(mut line: String) -> String {
    if line.len() < MAX_LINE {
        return line;
    }
    if let Ok(mut entry) = serde_json::from_str::<serde_json::Value>(&line)
        && let Some(fields) = entry
            .get_mut("fields")
            .and_then(serde_json::Value::as_object_mut)
    {
        let message = fields
            .get("message")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_owned();
        fields.insert("cut".to_owned(), serde_json::Value::Bool(true));
        fields.insert(
            "message".to_owned(),
            serde_json::Value::String(String::new()),
        );
        if let Ok(rest) = serde_json::to_string(&entry) {
            // Room for the message once escaped: at most six bytes a character, and the line's end.
            let room = MAX_LINE.saturating_sub(rest.len() + 1) / 6;
            let kept: String = message.chars().take(room).collect();
            if let Some(fields) = entry
                .get_mut("fields")
                .and_then(serde_json::Value::as_object_mut)
            {
                fields.insert("message".to_owned(), serde_json::Value::String(kept));
            }
            if let Ok(text) = serde_json::to_string(&entry) {
                return text;
            }
        }
    }
    // Not a line of the app's own: cut at a character boundary.
    let mut end = MAX_LINE - 1;
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    line.truncate(end);
    line
}

/// The log file being written.
struct Open {
    date: Date,
    part: u32,
    size: u64,
    file: File,
}

/// Writes redacted log lines to the file of the current day, starting a new file when the day
/// changes or the file is full, and pruning old ones.
pub struct DailyLogWriter {
    folder: PathBuf,
    redactor: Redactor,
    retention: Retention,
    today: Box<dyn Fn() -> Date + Send>,
    /// The file being written: its day, its part and how many bytes it holds.
    file: Option<Open>,
    /// The start of a line that has not ended yet.
    pending: Vec<u8>,
}

impl DailyLogWriter {
    /// `today` tells the writer what day it is, so that tests can move the clock.
    pub fn new(
        folder: &Path,
        redactor: Redactor,
        retention: Retention,
        today: impl Fn() -> Date + Send + 'static,
    ) -> Self {
        Self {
            folder: folder.to_path_buf(),
            redactor,
            retention,
            today: Box::new(today),
            file: None,
            pending: Vec::new(),
        }
    }

    /// The file for a line of `length` bytes: today's last part, or a new one when that is full.
    fn file_for(&mut self, length: u64) -> io::Result<&mut File> {
        let today = (self.today)();
        let full = |open: &Open| open.size > 0 && open.size + length > self.retention.file_bytes;
        let part = match &self.file {
            Some(open) if open.date == today && !full(open) => None,
            Some(open) if open.date == today => Some(open.part + 1),
            // A new day, or the app's start: the day's last part goes on, if it has room.
            _ => {
                let last = log_files(&self.folder)
                    .into_iter()
                    .filter(|((date, _), _, _)| *date == today)
                    .map(|((_, part), _, size)| (part, size))
                    .max();
                Some(match last {
                    Some((part, size)) if size > 0 && size + length > self.retention.file_bytes => {
                        part + 1
                    }
                    Some((part, _)) => part,
                    None => 1,
                })
            }
        };
        if let Some(part) = part {
            fs::create_dir_all(&self.folder)?;
            let mut file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.folder.join(part_name(today, part)))?;
            let mut size = file.metadata()?.len();
            let pruned = prune(&self.folder, today, self.retention);
            if let Some(line) = not_deleted_line(pruned.not_deleted) {
                file.write_all(line.as_bytes())?;
                size += line.len() as u64;
            }
            self.file = Some(Open {
                date: today,
                part,
                size,
                file,
            });
        }
        match &mut self.file {
            Some(open) => {
                open.size += length;
                Ok(&mut open.file)
            }
            None => Err(io::Error::other("log file is not open")),
        }
    }

    fn write_line(&mut self, line: &[u8]) -> io::Result<()> {
        let text = String::from_utf8_lossy(line);
        let mut redacted = bounded(self.redactor.redact(text.trim_end_matches(['\r', '\n'])));
        redacted.push('\n');
        self.file_for(redacted.len() as u64)?
            .write_all(redacted.as_bytes())
    }
}

impl Write for DailyLogWriter {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.pending.extend_from_slice(buffer);
        // A line is only written once it is complete, so a secret split across two writes is
        // still redacted as a whole.
        while let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            self.write_line(&line)?;
        }
        Ok(buffer.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        match &mut self.file {
            Some(open) => open.file.flush(),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Write;
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    use time::{Date, Month};

    use super::*;
    use crate::redact::Redactor;

    fn day(month: Month, day: u8) -> Date {
        Date::from_calendar_date(2026, month, day).unwrap()
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn write_file(folder: &Path, date: Date, bytes: usize) {
        fs::write(folder.join(file_name(date)), vec![b'x'; bytes]).unwrap();
    }

    fn writer(folder: &Path, today: Arc<Mutex<Date>>) -> DailyLogWriter {
        let redactor = Redactor::new(&[]);
        DailyLogWriter::new(folder, redactor, Retention::default(), move || {
            *today.lock().unwrap()
        })
    }

    #[test]
    fn a_days_log_file_is_named_after_its_date() {
        assert_eq!(
            file_name(day(Month::September, 29)),
            "arden-2026-09-29.jsonl"
        );
    }

    #[test]
    fn writes_each_line_to_the_file_of_the_current_day() {
        let folder = tempfile::tempdir().unwrap();
        let today = Arc::new(Mutex::new(day(Month::September, 29)));
        let mut log = writer(folder.path(), today);

        log.write_all(b"{\"message\":\"first\"}\n{\"message\":\"second\"}\n")
            .unwrap();
        log.flush().unwrap();

        let text = fs::read_to_string(folder.path().join("arden-2026-09-29.jsonl")).unwrap();
        assert_eq!(text, "{\"message\":\"first\"}\n{\"message\":\"second\"}\n");
    }

    #[test]
    fn redacts_every_line_before_it_reaches_the_disk() {
        let folder = tempfile::tempdir().unwrap();
        let today = Arc::new(Mutex::new(day(Month::September, 29)));
        let mut log = writer(folder.path(), today);

        log.write_all(b"{\"message\":\"sent to ada@example.com from C:\\\\Users\\\\Ada\\\\x\"}\n")
            .unwrap();
        log.flush().unwrap();

        let text = fs::read_to_string(folder.path().join("arden-2026-09-29.jsonl")).unwrap();
        assert!(
            !text.contains("ada@example.com") && !text.contains("Ada"),
            "{text}"
        );
        assert!(
            text.contains("[email]") && text.contains("%USERPROFILE%"),
            "{text}"
        );
    }

    #[test]
    fn redacts_a_line_that_arrives_in_several_pieces() {
        let folder = tempfile::tempdir().unwrap();
        let today = Arc::new(Mutex::new(day(Month::September, 29)));
        let mut log = writer(folder.path(), today);

        // A secret split across two writes must still be recognized as one.
        log.write_all(b"{\"message\":\"key ghp_123456789").unwrap();
        log.write_all(b"0abcdefghijklmnopqrstuvwxyz\"}\n").unwrap();
        log.flush().unwrap();

        let text = fs::read_to_string(folder.path().join("arden-2026-09-29.jsonl")).unwrap();
        assert!(!text.contains("ghp_"), "{text}");
    }

    #[test]
    fn starts_a_new_file_when_the_day_changes() {
        let folder = tempfile::tempdir().unwrap();
        let today = Arc::new(Mutex::new(day(Month::September, 29)));
        let mut log = writer(folder.path(), Arc::clone(&today));

        log.write_all(b"{\"message\":\"before midnight\"}\n")
            .unwrap();
        *today.lock().unwrap() = day(Month::September, 30);
        log.write_all(b"{\"message\":\"after midnight\"}\n")
            .unwrap();
        log.flush().unwrap();

        assert_eq!(
            names(folder.path()),
            ["arden-2026-09-29.jsonl", "arden-2026-09-30.jsonl"]
        );
        let second = fs::read_to_string(folder.path().join("arden-2026-09-30.jsonl")).unwrap();
        assert_eq!(second, "{\"message\":\"after midnight\"}\n");
    }

    #[test]
    fn appends_when_the_app_restarts_on_the_same_day() {
        let folder = tempfile::tempdir().unwrap();
        let today = Arc::new(Mutex::new(day(Month::September, 29)));
        writer(folder.path(), Arc::clone(&today))
            .write_all(b"one\n")
            .unwrap();

        let mut second_run = writer(folder.path(), today);
        second_run.write_all(b"two\n").unwrap();
        second_run.flush().unwrap();

        let text = fs::read_to_string(folder.path().join("arden-2026-09-29.jsonl")).unwrap();
        assert_eq!(text, "one\ntwo\n");
    }

    #[test]
    fn keeps_only_the_last_14_days() {
        let folder = tempfile::tempdir().unwrap();
        // 30 September is today. The 14 days kept are 17 to 30 September.
        for date in [
            day(Month::September, 15),
            day(Month::September, 16),
            day(Month::September, 17),
            day(Month::September, 30),
        ] {
            write_file(folder.path(), date, 10);
        }

        prune(
            folder.path(),
            day(Month::September, 30),
            Retention::default(),
        );

        assert_eq!(
            names(folder.path()),
            ["arden-2026-09-17.jsonl", "arden-2026-09-30.jsonl"]
        );
    }

    #[test]
    fn deletes_the_oldest_files_first_when_the_total_size_is_over_the_cap() {
        let folder = tempfile::tempdir().unwrap();
        for (date, bytes) in [
            (day(Month::September, 27), 400),
            (day(Month::September, 28), 400),
            (day(Month::September, 29), 400),
        ] {
            write_file(folder.path(), date, bytes);
        }
        let retention = Retention {
            days: 14,
            max_bytes: 900,
            ..Retention::default()
        };

        prune(folder.path(), day(Month::September, 29), retention);

        assert_eq!(
            names(folder.path()),
            ["arden-2026-09-28.jsonl", "arden-2026-09-29.jsonl"]
        );
    }

    #[test]
    fn never_deletes_todays_file_even_when_it_alone_is_over_the_cap() {
        let folder = tempfile::tempdir().unwrap();
        write_file(folder.path(), day(Month::September, 29), 5000);

        prune(
            folder.path(),
            day(Month::September, 29),
            Retention {
                days: 14,
                max_bytes: 100,
                ..Retention::default()
            },
        );

        assert_eq!(names(folder.path()), ["arden-2026-09-29.jsonl"]);
    }

    #[test]
    fn counts_a_file_it_could_not_delete_until_it_is_gone() {
        // F-478: a file too old that stays still takes its room, so newer ones go to fit the cap.
        let folder = tempfile::tempdir().unwrap();
        for (date, bytes) in [
            (day(Month::September, 1), 600),
            (day(Month::September, 28), 400),
            (day(Month::September, 29), 400),
        ] {
            write_file(folder.path(), date, bytes);
        }
        let stuck = folder.path().join(file_name(day(Month::September, 1)));
        let retention = Retention {
            days: 14,
            max_bytes: 1000,
            ..Retention::default()
        };

        let report = prune_with(
            folder.path(),
            day(Month::September, 29),
            retention,
            |path| {
                if path == stuck {
                    Err(io::Error::new(io::ErrorKind::PermissionDenied, "in use"))
                } else {
                    fs::remove_file(path)
                }
            },
        );

        assert_eq!(
            names(folder.path()),
            ["arden-2026-09-01.jsonl", "arden-2026-09-29.jsonl"]
        );
        assert_eq!(
            report,
            Pruned {
                not_deleted: 1,
                bytes_left: 1000
            }
        );
    }

    #[test]
    fn says_in_the_log_that_files_could_not_be_deleted() {
        let line = not_deleted_line(2).unwrap();

        let entry = crate::entries::parse_line(&line).unwrap();
        assert_eq!(entry.level, "warn");
        assert!(
            entry
                .message
                .contains("2 old log files could not be deleted"),
            "{line}"
        );
        assert!(line.ends_with('\n'));
        assert_eq!(not_deleted_line(0), None);
    }

    #[test]
    fn leaves_files_that_are_not_logs_alone() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("notes.txt"), "keep me").unwrap();
        fs::write(folder.path().join("arden-not-a-date.jsonl"), "keep me too").unwrap();
        write_file(folder.path(), day(Month::January, 1), 10);

        prune(
            folder.path(),
            day(Month::September, 29),
            Retention::default(),
        );

        assert_eq!(
            names(folder.path()),
            ["arden-not-a-date.jsonl", "notes.txt"]
        );
    }

    fn small_files(folder: &Path, today: Date, file_bytes: u64) -> DailyLogWriter {
        DailyLogWriter::new(
            folder,
            Redactor::new(&[]),
            Retention {
                file_bytes,
                ..Retention::default()
            },
            move || today,
        )
    }

    #[test]
    fn the_days_file_goes_on_in_a_new_part_once_it_is_full() {
        let folder = tempfile::tempdir().unwrap();
        let mut log = small_files(folder.path(), day(Month::September, 29), 100);

        for _ in 0..5 {
            // 40 bytes with the line's end.
            writeln!(log, "{}", "x".repeat(39)).unwrap();
        }

        assert_eq!(
            names(folder.path()),
            [
                "arden-2026-09-29.2.jsonl",
                "arden-2026-09-29.3.jsonl",
                "arden-2026-09-29.jsonl"
            ]
        );
        for name in names(folder.path()) {
            assert!(
                fs::metadata(folder.path().join(&name)).unwrap().len() <= 100,
                "{name}"
            );
        }
    }

    #[test]
    fn a_restart_on_the_same_day_goes_on_in_the_last_part() {
        let folder = tempfile::tempdir().unwrap();
        write_file(folder.path(), day(Month::September, 29), 10);
        fs::write(folder.path().join("arden-2026-09-29.2.jsonl"), "x\n").unwrap();
        let mut log = small_files(folder.path(), day(Month::September, 29), 100);

        writeln!(log, "after the restart").unwrap();

        assert_eq!(
            fs::read_to_string(folder.path().join("arden-2026-09-29.2.jsonl")).unwrap(),
            "x\nafter the restart\n"
        );
    }

    #[test]
    fn the_size_cap_takes_todays_earlier_parts_too_but_never_the_one_being_written() {
        let folder = tempfile::tempdir().unwrap();
        write_file(folder.path(), day(Month::September, 29), 5000);
        fs::write(
            folder.path().join("arden-2026-09-29.2.jsonl"),
            vec![b'x'; 5000],
        )
        .unwrap();

        prune(
            folder.path(),
            day(Month::September, 29),
            Retention {
                max_bytes: 100,
                ..Retention::default()
            },
        );

        assert_eq!(names(folder.path()), ["arden-2026-09-29.2.jsonl"]);
    }

    #[test]
    fn a_line_too_long_is_cut_and_stays_a_line_that_can_be_read() {
        let folder = tempfile::tempdir().unwrap();
        let today = day(Month::September, 29);
        let mut log = small_files(folder.path(), today, 10 * 1024 * 1024);
        let message = "y".repeat(MAX_LINE * 2);

        writeln!(
            log,
            r#"{{"timestamp":"2026-09-29T10:00:00Z","level":"INFO","fields":{{"message":"{message}"}},"target":"ui"}}"#
        )
        .unwrap();

        let text = fs::read_to_string(folder.path().join(file_name(today))).unwrap();
        assert!(text.len() <= MAX_LINE + 1, "{}", text.len());
        let line: serde_json::Value = serde_json::from_str(text.trim_end()).unwrap();
        assert_eq!(line["level"], "INFO");
        assert!(
            line["fields"]["message"]
                .as_str()
                .unwrap()
                .starts_with("yyy")
        );
        assert_eq!(line["fields"]["cut"], true);
    }
}
