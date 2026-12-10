//! `init` installs a global logger, so this file holds the only test that calls it.
//!
//! `init` also obeys `ARDEN_LOG`, which a developer may have set in their shell. So the test runs
//! itself again in a child process without it, and checks only there: the level it checks is the
//! default one, whatever the shell says.

use std::fs;
use std::process::Command;

use arden_diagnostics::logging::{self, UiLevel};
use serde_json::Value;

/// Set in the child process that runs the checks.
const CHILD: &str = "ARDEN_LOGGING_TEST_CHILD";

#[test]
fn writes_redacted_json_lines_for_rust_and_ui_messages() {
    if std::env::var_os(CHILD).is_none() {
        let status = Command::new(std::env::current_exe().expect("this test's own program"))
            .args([
                "writes_redacted_json_lines_for_rust_and_ui_messages",
                "--exact",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env_remove("ARDEN_LOG")
            .status()
            .expect("the test runs again");
        assert!(status.success(), "the checks failed in the child process");
        return;
    }

    let folder = tempfile::tempdir().unwrap();
    logging::init(folder.path(), &[r"D:\Profiles\ada"], UiLevel::Info).expect("logging starts");

    tracing::info!(
        code = "ARD-SET-002",
        r"settings file is invalid: C:\Users\Ada\settings.json"
    );
    tracing::debug!("this message is below the default level and is not written");
    logging::ui(
        logging::UiLevel::Error,
        "settings",
        "failed for ada@example.com",
        Some("ARD-APP-002"),
    );
    logging::flush();

    let files: Vec<_> = fs::read_dir(folder.path()).unwrap().collect();
    assert_eq!(files.len(), 1, "one file per day");
    let text = fs::read_to_string(files[0].as_ref().unwrap().path()).unwrap();
    let lines: Vec<Value> = text
        .lines()
        .map(|line| serde_json::from_str(line).expect("each line is JSON"))
        .collect();

    assert_eq!(lines.len(), 2, "{text}");
    assert_eq!(lines[0]["level"], "INFO");
    assert_eq!(lines[0]["fields"]["code"], "ARD-SET-002");
    assert!(
        lines[0]["timestamp"].as_str().unwrap().ends_with('Z'),
        "timestamps are UTC"
    );
    assert_eq!(lines[1]["level"], "ERROR");
    assert_eq!(lines[1]["target"], "ui");
    assert_eq!(lines[1]["fields"]["source"], "settings");
    assert_eq!(lines[1]["fields"]["code"], "ARD-APP-002");

    // Private details never reach the file, from either side.
    assert!(
        !text.contains("Ada") && !text.contains("ada@example.com"),
        "{text}"
    );
    assert!(
        text.contains("%USERPROFILE%") && text.contains("[email]"),
        "{text}"
    );
}
