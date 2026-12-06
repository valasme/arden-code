//! Claude Code's own configuration, which the Claude Code page shows and changes one project at a
//! time (ADR 0079): its memory files for now. Every file is at a place Claude Code documents.
//! Claude Code reads them itself; Arden Code changes one only at the person's action.

mod memory;

use std::path::{Path, PathBuf};

pub use memory::{Memory, MemoryError, MemoryFile};

/// Claude Code's configuration folder (ADR 0079): `CLAUDE_CONFIG_DIR` when it is set, else
/// `.claude` in the person's home folder.
pub struct ClaudeConfiguration {
    folder: PathBuf,
}

impl ClaudeConfiguration {
    /// The configuration in `folder`.
    #[must_use]
    pub fn new(folder: &Path) -> Self {
        Self {
            folder: folder.to_path_buf(),
        }
    }

    /// The configuration Claude Code reads for the person who runs Arden Code, which hands
    /// `CLAUDE_CONFIG_DIR` on to it. Nothing when there is no home folder.
    #[must_use]
    pub fn of_this_person() -> Option<Self> {
        let folder = std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|folder| !folder.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::home_dir().map(|home| home.join(".claude")))?;
        Some(Self { folder })
    }
}

/// Whether two paths name the same file as the system compares them: on Windows without the case
/// of their letters, and with either slash.
fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        let plain = |path: &str| path.replace('/', "\\").to_lowercase();
        plain(a) == plain(b)
    } else {
        a == b
    }
}
