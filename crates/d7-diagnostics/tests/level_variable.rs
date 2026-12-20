//! A developer sets `D7_LOG` to record more, or less, than the log level setting says, for the
//! whole run. `init` installs a global logger, so this file holds the only test that calls it, and
//! the test runs itself again in a child process where the variable is set.

use std::fs;
use std::process::Command;

use d7_diagnostics::logging::{self, UiLevel};

/// Set in the child process that runs the checks.
const CHILD: &str = "D7_LEVEL_VARIABLE_TEST_CHILD";

#[test]
fn d7_log_stands_over_the_level_setting_for_the_whole_run() {
    if std::env::var_os(CHILD).is_none() {
        let status = Command::new(std::env::current_exe().expect("this test's own program"))
            .args([
                "d7_log_stands_over_the_level_setting_for_the_whole_run",
                "--exact",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("D7_LOG", "debug")
            .status()
            .expect("the test runs again");
        assert!(status.success(), "the checks failed in the child process");
        return;
    }

    let folder = tempfile::tempdir().unwrap();
    logging::init(folder.path(), &[], UiLevel::Info).expect("logging starts");
    tracing::debug!("recorded although the setting says info");
    assert!(logging::set_level(UiLevel::Error), "logging is running");
    tracing::debug!("still recorded after the setting changes to error");
    logging::flush();

    let files: Vec<_> = fs::read_dir(folder.path()).unwrap().collect();
    assert_eq!(files.len(), 1, "the debug messages were written to a file");
    let text = fs::read_to_string(files[0].as_ref().unwrap().path()).unwrap();
    assert!(
        text.contains("recorded although the setting says info"),
        "{text}"
    );
    assert!(
        text.contains("still recorded after the setting changes to error"),
        "{text}"
    );
}
