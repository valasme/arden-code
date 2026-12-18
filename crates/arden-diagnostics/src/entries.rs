//! Reading the log files back, for the log viewer.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use serde::Serialize;
use serde_json::Value;
use specta::Type;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::logfiles;

/// One line of a log file, in the shape the log viewer shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct Entry {
    /// When it happened, as `2026-09-30T14:05:09.123Z`.
    pub timestamp: String,
    /// `error`, `warn`, `info`, `debug` or `trace`.
    pub level: String,
    /// Which part of the app wrote it: a Rust module, or `ui/<part>` for a message from the UI.
    pub source: String,
    pub message: String,
    /// The error code, when the line is about an error.
    pub code: Option<String>,
}

/// What was read of the log files for the viewer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogRead {
    /// The newest entries, newest first.
    pub entries: Vec<Entry>,
    /// How many log files could not be read at all: their entries are missing, which is not the
    /// same as a log with nothing in it.
    pub unreadable: u32,
    /// Whether there are older entries than these, left out by the number or the bytes read.
    pub limited: bool,
}

/// How many bytes of log files are read at most for the viewer, from the newest back (F-213).
pub const READ_BUDGET: u64 = 32 * 1024 * 1024;

/// How much of a file is read in one go, from its end towards its start.
const CHUNK: u64 = 64 * 1024;

/// Reads one line of a JSON-lines log. Anything that is not a log line gives `None`, a line whose
/// time is not a time included: the viewer could not show when it happened.
#[must_use]
pub fn parse_line(line: &str) -> Option<Entry> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    let object = value.as_object()?;
    let fields = object.get("fields")?.as_object()?;
    let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);

    let timestamp = text(object.get("timestamp"))?;
    OffsetDateTime::parse(&timestamp, &Rfc3339).ok()?;
    let target = text(object.get("target")).unwrap_or_default();
    let source = match (target.as_str(), text(fields.get("source"))) {
        ("ui", Some(part)) if !part.is_empty() => format!("ui/{part}"),
        (_, _) => target,
    };
    Some(Entry {
        timestamp,
        level: text(object.get("level"))?.to_lowercase(),
        source,
        message: text(fields.get("message")).unwrap_or_default(),
        code: text(fields.get("code")).filter(|code| !code.is_empty()),
    })
}

/// The newest `max` entries of the log files in `folder`, newest first, read from the end of the
/// newest file back, at most [`READ_BUDGET`] bytes. Lines that cannot be read are skipped, each on
/// its own: a log that is being written can end in half a line, and a damaged byte costs only its
/// line.
#[must_use]
pub fn read_newest(folder: &Path, max: usize) -> LogRead {
    read_newest_within(folder, max, READ_BUDGET)
}

/// As [`read_newest`], within `budget` bytes.
#[must_use]
pub fn read_newest_within(folder: &Path, max: usize, budget: u64) -> LogRead {
    let mut read = LogRead {
        entries: Vec::new(),
        unreadable: 0,
        limited: false,
    };
    let mut left = budget;
    for (_, path, _) in logfiles::log_files(folder).into_iter().rev() {
        // One more than asked for says there are more.
        if read.entries.len() > max || left == 0 {
            read.limited = true;
            break;
        }
        match newest_lines(&path, max + 1, &mut left, &mut read.entries) {
            // Lines further back were left: older entries than these are there.
            Ok(whole) => read.limited |= !whole,
            Err(_) => read.unreadable += 1,
        }
    }
    if read.entries.len() > max {
        read.entries.truncate(max);
        read.limited = true;
    }
    read
}

/// Adds the entries of a file to `found`, from its last line back, until there are `max` or the
/// budget of bytes `left` runs out. A line cut by the budget is not read. Says whether the whole
/// file was read.
fn newest_lines(
    path: &Path,
    max: usize,
    left: &mut u64,
    found: &mut Vec<Entry>,
) -> io::Result<bool> {
    let mut file = File::open(path)?;
    let mut end = file.metadata()?.len();
    // The start of a line whose end was read last time, which the next chunk back completes.
    let mut carry: Vec<u8> = Vec::new();
    while end > 0 && found.len() < max && *left > 0 {
        let size = CHUNK.min(end).min(*left);
        let start = end - size;
        let mut chunk = vec![0; usize::try_from(size).unwrap_or(usize::MAX)];
        file.seek(SeekFrom::Start(start))?;
        file.read_exact(&mut chunk)?;
        *left -= size;
        end = start;
        chunk.extend_from_slice(&carry);
        let mut lines = chunk.split(|byte| *byte == b'\n');
        // What comes before the first line break may be the end of a line that starts further
        // back, unless the file starts here.
        let first = lines.next().unwrap_or_default();
        let complete: Vec<&[u8]> = lines.collect();
        for (place, line) in complete.iter().enumerate().rev() {
            if found.len() >= max {
                return Ok(start == 0 && place == 0 && first.is_empty());
            }
            found.extend(entry_of(line));
        }
        if start == 0 {
            if found.len() < max {
                found.extend(entry_of(first));
            }
            carry.clear();
        } else {
            carry = first.to_vec();
        }
    }
    Ok(end == 0 && carry.is_empty())
}

/// The entry a line of bytes holds, when it is text and a log line.
fn entry_of(line: &[u8]) -> Option<Entry> {
    std::str::from_utf8(line).ok().and_then(parse_line)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    const RUST_LINE: &str = r#"{"timestamp":"2026-09-30T14:05:09.123Z","level":"INFO","fields":{"message":"Arden Code started","version":"0.1.0"},"target":"arden_desktop_lib"}"#;
    const UI_LINE: &str = r#"{"timestamp":"2026-09-30T14:05:10.000Z","level":"ERROR","fields":{"message":"Uncaught error: x is undefined","source":"ui","code":"ARD-APP-002"},"target":"ui"}"#;

    #[test]
    fn a_line_from_rust_becomes_an_entry() {
        let entry = parse_line(RUST_LINE).unwrap();

        assert_eq!(entry.timestamp, "2026-09-30T14:05:09.123Z");
        assert_eq!(entry.level, "info");
        assert_eq!(entry.source, "arden_desktop_lib");
        assert_eq!(entry.message, "Arden Code started");
        assert_eq!(entry.code, None);
    }

    #[test]
    fn a_line_from_the_ui_names_the_part_of_the_ui_and_keeps_its_error_code() {
        let entry = parse_line(UI_LINE).unwrap();

        assert_eq!(entry.level, "error");
        assert_eq!(entry.source, "ui/ui");
        assert_eq!(entry.code.as_deref(), Some("ARD-APP-002"));
        assert!(entry.message.contains("x is undefined"));
    }

    #[test]
    fn the_part_of_the_ui_is_its_own_name() {
        let line = r#"{"timestamp":"2026-09-30T14:05:09Z","level":"WARN","fields":{"message":"m","source":"sessions"},"target":"ui"}"#;

        assert_eq!(parse_line(line).unwrap().source, "ui/sessions");
    }

    #[test]
    fn anything_that_is_not_a_log_line_is_skipped() {
        for bad in [
            "",
            "not json",
            "[]",
            r#"{"level":"INFO"}"#,
            r#"{"timestamp":"t","level":"INFO"}"#,
            "{\"timestamp\":\"2026-09-30T14:05:09Z\",\"lev",
        ] {
            assert_eq!(parse_line(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_newest_entries_come_first_across_files() {
        let folder = tempfile::tempdir().unwrap();
        let line = |time: &str, message: &str| {
            format!(
                r#"{{"timestamp":"{time}","level":"INFO","fields":{{"message":"{message}"}},"target":"t"}}"#
            )
        };
        fs::write(
            folder.path().join("arden-2026-09-29.jsonl"),
            format!(
                "{}\n{}\n",
                line("2026-09-29T10:00:00Z", "old one"),
                line("2026-09-29T11:00:00Z", "old two")
            ),
        )
        .unwrap();
        fs::write(
            folder.path().join("arden-2026-09-30.jsonl"),
            format!(
                "{}\n{}\n",
                line("2026-09-30T10:00:00Z", "new one"),
                line("2026-09-30T11:00:00Z", "new two")
            ),
        )
        .unwrap();
        // The day went on in a second part once its first file was full.
        fs::write(
            folder.path().join("arden-2026-09-30.2.jsonl"),
            format!("{}\n", line("2026-09-30T12:00:00Z", "newest")),
        )
        .unwrap();
        fs::write(folder.path().join("notes.txt"), "not a log").unwrap();

        let messages: Vec<_> = read_newest(folder.path(), 10)
            .entries
            .into_iter()
            .map(|entry| entry.message)
            .collect();

        assert_eq!(
            messages,
            ["newest", "new two", "new one", "old two", "old one"]
        );
    }

    #[test]
    fn only_as_many_as_asked_for_are_returned() {
        let folder = tempfile::tempdir().unwrap();
        let lines = (0..20)
            .map(|number| {
                format!(
                    "{{\"timestamp\":\"2026-09-30T10:00:{number:02}Z\",\"level\":\"INFO\",\"fields\":{{\"message\":\"line {number}\"}},\"target\":\"t\"}}"
                )
            })
            .collect::<Vec<_>>()
            .join("
");
        fs::write(folder.path().join("arden-2026-09-30.jsonl"), lines).unwrap();

        let read = read_newest(folder.path(), 5);
        let entries = read.entries;

        assert_eq!(entries.len(), 5);
        assert!(read.limited, "there were more");
        assert_eq!(entries[0].message, "line 19");
        assert_eq!(entries[4].message, "line 15");
    }

    #[test]
    fn a_half_written_last_line_and_a_missing_folder_do_no_harm() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join("arden-2026-09-30.jsonl"),
            format!("{RUST_LINE}\n{{\"timestamp\":\"2026-09-30T14:0"),
        )
        .unwrap();

        assert_eq!(read_newest(folder.path(), 10).entries.len(), 1);
        let nowhere = read_newest(&folder.path().join("nowhere"), 10);
        assert!(nowhere.entries.is_empty());
        assert_eq!(nowhere.unreadable, 0);
        assert!(!nowhere.limited);
    }

    /// A log line at `time` that says `message`.
    fn line_at(time: &str, message: &str) -> String {
        format!(
            r#"{{"timestamp":"{time}","level":"INFO","fields":{{"message":"{message}"}},"target":"t"}}"#
        )
    }

    #[test]
    fn a_line_whose_time_is_not_a_time_is_skipped() {
        // F-040: the viewer could not draw it.
        for time in ["t", "yesterday", "2026-13-45T99:00:00Z", ""] {
            assert_eq!(parse_line(&line_at(time, "m")), None, "{time:?}");
        }
        assert!(parse_line(&line_at("2026-09-30T14:05:09.123456Z", "m")).is_some());
        assert!(parse_line(&line_at("2026-09-30T14:05:09+03:00", "m")).is_some());
    }

    #[test]
    fn damaged_bytes_cost_only_their_own_line() {
        // F-477: the rows before and after them are still read.
        let folder = tempfile::tempdir().unwrap();
        let mut bytes = format!("{}\n", line_at("2026-09-30T10:00:00Z", "before")).into_bytes();
        bytes.extend_from_slice(b"{\"timestamp\":\"\xff\xfe\x80\"}\n");
        bytes.extend_from_slice(
            format!("{}\n", line_at("2026-09-30T11:00:00Z", "after")).as_bytes(),
        );
        fs::write(folder.path().join("arden-2026-09-30.jsonl"), bytes).unwrap();

        let messages: Vec<_> = read_newest(folder.path(), 10)
            .entries
            .into_iter()
            .map(|entry| entry.message)
            .collect();

        assert_eq!(messages, ["after", "before"]);
    }

    #[test]
    fn a_short_tail_of_a_long_file_reads_only_its_end() {
        // F-213: the newest lines come from the end of the file, within a budget of bytes.
        let folder = tempfile::tempdir().unwrap();
        let mut text = String::new();
        for number in 0..40_000 {
            text.push_str(&line_at("2026-09-30T10:00:00Z", &format!("line {number}")));
            text.push('\n');
        }
        fs::write(folder.path().join("arden-2026-09-30.jsonl"), &text).unwrap();

        let read = read_newest_within(folder.path(), 3, 64 * 1024);

        let messages: Vec<_> = read
            .entries
            .into_iter()
            .map(|entry| entry.message)
            .collect();
        assert_eq!(messages, ["line 39999", "line 39998", "line 39997"]);
        assert!(read.limited);
    }

    #[test]
    fn reading_stops_at_its_budget_of_bytes_and_says_so() {
        let folder = tempfile::tempdir().unwrap();
        let mut text = String::new();
        for number in 0..1000 {
            text.push_str(&line_at("2026-09-30T10:00:00Z", &format!("line {number}")));
            text.push('\n');
        }
        fs::write(folder.path().join("arden-2026-09-30.jsonl"), &text).unwrap();

        let read = read_newest_within(folder.path(), 5000, 10 * 1024);

        assert!(read.limited, "the budget ran out");
        assert!(!read.entries.is_empty());
        assert!(read.entries.len() < 1000);
        assert_eq!(read.entries[0].message, "line 999");
    }

    #[test]
    fn a_folder_with_a_log_files_name_is_passed_over() {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("arden-2026-09-30.jsonl")).unwrap();
        fs::write(
            folder.path().join("arden-2026-09-29.jsonl"),
            format!("{}\n", line_at("2026-09-29T10:00:00Z", "kept")),
        )
        .unwrap();

        let read = read_newest(folder.path(), 10);

        assert_eq!(read.entries.len(), 1);
        assert_eq!(read.unreadable, 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_read_is_counted_apart_from_an_empty_log() {
        // F-092: the viewer says some files could not be read, rather than that there is nothing.
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let locked = folder.path().join("arden-2026-09-30.jsonl");
        fs::write(
            &locked,
            format!("{}\n", line_at("2026-09-30T10:00:00Z", "hidden")),
        )
        .unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&locked).is_ok() {
            // Run as root, which reads anything: there is nothing to see here.
            return;
        }

        let read = read_newest(folder.path(), 10);

        assert!(read.entries.is_empty());
        assert_eq!(read.unreadable, 1);
    }
}
