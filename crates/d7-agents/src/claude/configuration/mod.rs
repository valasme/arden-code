//! Claude Code's own configuration, which the Claude Code page shows and changes one project at a
//! time (ADR 0079): its memory files and its settings files. Every file is at a place Claude Code
//! documents. Claude Code reads them itself; Arden Code changes one only at the person's action.

mod hooks;
mod memory;
mod permissions;
mod settings;
mod skills;

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

pub use hooks::{Hook, HookHandler, HookOrigin, Hooks, HooksSetting, HooksStop, StoppedHooks};
pub use memory::{Memory, MemoryError, MemoryFile};
pub use permissions::{
    PermissionBehavior, PermissionRule, PermissionRules, RuleAdded, RuleProblem,
};
pub use settings::{
    BrokenSettingsFile, SettingsContent, SettingsFile, SettingsScope, SettingsWriteError,
};
pub use skills::{Skill, SkillListing, SkillState, Skills};

/// Claude Code's configuration folder (ADR 0079): `CLAUDE_CONFIG_DIR` when it is set, else
/// `.claude` in the person's home folder. With the home folder, for where the local settings file
/// sits, and the folder of the managed settings files.
pub struct ClaudeConfiguration {
    folder: PathBuf,
    home: Option<PathBuf>,
    managed: Option<PathBuf>,
}

impl ClaudeConfiguration {
    /// The configuration in `folder`, with no home folder and no managed settings.
    #[must_use]
    pub fn new(folder: &Path) -> Self {
        Self {
            folder: folder.to_path_buf(),
            home: None,
            managed: None,
        }
    }

    /// The configuration of a person whose `CLAUDE_CONFIG_DIR` is `config_dir` and whose home
    /// folder is `home`: that folder when it is set and not empty, else `.claude` in the home
    /// folder. No managed settings. Nothing with neither.
    #[must_use]
    pub fn for_person(config_dir: Option<&OsStr>, home: Option<&Path>) -> Option<Self> {
        let folder = config_dir
            .filter(|folder| !folder.is_empty())
            .map(PathBuf::from)
            .or_else(|| home.map(|home| home.join(".claude")))?;
        Some(Self {
            folder,
            home: home.map(Path::to_path_buf),
            managed: None,
        })
    }

    /// The configuration Claude Code reads for the person who runs Arden Code, which hands
    /// `CLAUDE_CONFIG_DIR` on to it, with the managed settings of this computer. Nothing when
    /// there is no home folder.
    #[must_use]
    pub fn of_this_person() -> Option<Self> {
        let config_dir = std::env::var_os("CLAUDE_CONFIG_DIR");
        let home = std::env::home_dir();
        Self::for_person(config_dir.as_deref(), home.as_deref())
            .map(|configuration| configuration.with_managed_folder(Path::new(MANAGED_FOLDER)))
    }

    /// The same configuration, with its managed settings files in `folder`.
    #[must_use]
    pub fn with_managed_folder(self, folder: &Path) -> Self {
        Self {
            managed: Some(folder.to_path_buf()),
            ..self
        }
    }
}

/// Where an organization puts Claude Code's managed settings files on this platform.
#[cfg(windows)]
const MANAGED_FOLDER: &str = r"C:\Program Files\ClaudeCode";
#[cfg(not(windows))]
const MANAGED_FOLDER: &str = "/etc/claude-code";

/// The folder whose `.git` makes it a repository, from `folder` up. None outside git.
fn repository_root(folder: &Path) -> Option<&Path> {
    folder
        .ancestors()
        .find(|folder| folder.join(".git").exists())
}

/// Whether two paths name the same file as the system compares them: on Windows without the case
/// of their letters, and with either slash.
pub(crate) fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        let plain = |path: &str| path.replace('/', "\\").to_lowercase();
        plain(a) == plain(b)
    } else {
        a == b
    }
}
