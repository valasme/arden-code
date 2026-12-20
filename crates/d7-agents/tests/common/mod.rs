//! What the tests that start the workspace's stand-in for Claude Code (ADR 0038) share.

use std::path::Path;

use serde_json::Value;

/// A folder that holds the stand-in as `claude` (`claude.exe` on Windows), with its settings beside
/// it, for a launcher's search path.
pub fn claude_on_path(settings: &Value) -> tempfile::TempDir {
    let bin = tempfile::tempdir().expect("a folder");
    std::fs::copy(
        env!("CARGO_BIN_EXE_claude-stand-in"),
        bin.path()
            .join(format!("claude{}", std::env::consts::EXE_SUFFIX)),
    )
    .expect("the stand-in");
    write_settings(bin.path(), settings);
    bin
}

// Not every test crate that includes this module changes the settings of a running stand-in.
#[allow(dead_code)]
/// Gives the stand-in in `bin` other settings, which the next one started reads.
pub fn write_settings(bin: &Path, settings: &Value) {
    std::fs::write(bin.join("stand-in.json"), settings.to_string()).expect("its settings");
}
