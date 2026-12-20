//! What Claude Code answers a `rewind_files` request, in Arden Code's words (ADR 0071).

use std::path::Path;

use serde_json::Value;

use super::reply::relative;
use crate::rewind::{FilesRefusal, FilesRewind};

/// Claude Code's answer to `rewind_files`, or the error it refused the request with, as files
/// relative to the project in `folder`. Claude Code answers a request it can serve with
/// `canRewind`, and says why it cannot in `error`: the words it uses for a message with no
/// checkpoint and for checkpoints turned off are known (the research for ADR 0071).
pub(super) fn files_rewind(error: Option<&str>, answer: &Value, folder: &Path) -> FilesRewind {
    if let Some(error) = error {
        return refused(error);
    }
    if answer["canRewind"] != true {
        return refused(answer["error"].as_str().unwrap_or_default());
    }
    let count = |name: &str| {
        answer[name]
            .as_u64()
            .and_then(|count| u32::try_from(count).ok())
            .unwrap_or_default()
    };
    FilesRewind::Rewindable {
        files: answer["filesChanged"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|path| relative(path, folder))
            .collect(),
        insertions: count("insertions"),
        deletions: count("deletions"),
    }
}

fn refused(reason: &str) -> FilesRewind {
    let refusal = if reason.contains("No file checkpoint") {
        FilesRefusal::NoCheckpoint
    } else if reason.contains("File rewinding is not enabled") {
        FilesRefusal::CheckpointsOff
    } else {
        FilesRefusal::Refused {
            reason: reason.to_owned(),
        }
    };
    FilesRewind::NotRewindable { refusal }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn folder() -> &'static Path {
        Path::new(r"C:\Work\app")
    }

    #[test]
    fn a_dry_run_gives_the_files_relative_to_the_project_and_the_lines() {
        // As Claude Code 2.1.332 answered a dry run.
        let answer = json!({
            "canRewind": true,
            "filesChanged": ["C:\\Work\\app\\a.txt", "C:\\Work\\app\\src\\b.rs", "D:\\elsewhere\\c.txt"],
            "insertions": 1,
            "deletions": 3
        });

        assert_eq!(
            files_rewind(None, &answer, folder()),
            FilesRewind::Rewindable {
                files: vec![
                    "a.txt".into(),
                    r"src\b.rs".into(),
                    r"D:\elsewhere\c.txt".into()
                ],
                insertions: 1,
                deletions: 3,
            }
        );
    }

    #[test]
    fn a_rewind_lists_no_files() {
        assert_eq!(
            files_rewind(
                None,
                &json!({ "canRewind": true, "skippedLinks": 0 }),
                folder()
            ),
            FilesRewind::Rewindable {
                files: Vec::new(),
                insertions: 0,
                deletions: 0,
            }
        );
    }

    #[test]
    fn claude_code_s_refusals_say_why_the_files_cannot_be_rewound() {
        let refusal = |answer: Value| match files_rewind(None, &answer, folder()) {
            FilesRewind::NotRewindable { refusal } => refusal,
            FilesRewind::Rewindable { .. } => panic!("refused: {answer}"),
        };

        assert_eq!(
            refusal(
                json!({ "canRewind": false, "error": "No file checkpoint found for this message." })
            ),
            FilesRefusal::NoCheckpoint
        );
        assert_eq!(
            refusal(json!({ "canRewind": false, "error": "File rewinding is not enabled." })),
            FilesRefusal::CheckpointsOff
        );
        assert_eq!(
            refusal(json!({ "canRewind": false, "error": "rewindFiles: no turn received yet" })),
            FilesRefusal::Refused {
                reason: "rewindFiles: no turn received yet".into()
            }
        );
    }

    #[test]
    fn a_request_claude_code_refuses_is_a_refusal_in_its_words() {
        assert_eq!(
            files_rewind(
                Some("Unsupported control request subtype: rewind_files"),
                &Value::Null,
                folder()
            ),
            FilesRewind::NotRewindable {
                refusal: FilesRefusal::Refused {
                    reason: "Unsupported control request subtype: rewind_files".into()
                }
            }
        );
    }
}
