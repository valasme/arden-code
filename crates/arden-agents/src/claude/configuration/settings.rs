//! Claude Code's settings files (ADR 0079): where each scope's file is for a project, and what
//! one holds.

use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value};
use specta::Type;

use super::{ClaudeConfiguration, repository_root, same_path};

/// Who a settings file reaches, by where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SettingsScope {
    /// The person, in every project.
    User,
    /// Everyone in the project: a shared file.
    Project,
    /// The person, in this project only.
    Local,
    /// The person's organization. Never written.
    Managed,
}

/// One of Claude Code's settings files, there or not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsFile {
    pub scope: SettingsScope,
    pub path: PathBuf,
}

impl SettingsFile {
    fn new(scope: SettingsScope, path: PathBuf) -> Self {
        Self { scope, path }
    }
}

/// The settings files' folder in `folder`.
fn claude_folder(folder: &Path) -> PathBuf {
    folder.join(".claude")
}

impl ClaudeConfiguration {
    /// The settings files Claude Code reads in `project`, or with none only the person's own: the
    /// user, project and local files, there or not.
    #[must_use]
    pub fn settings_files(&self, project: Option<&Path>) -> Vec<SettingsFile> {
        let mut files = vec![SettingsFile::new(
            SettingsScope::User,
            self.folder.join("settings.json"),
        )];
        if let Some(project) = project {
            files.push(SettingsFile::new(
                SettingsScope::Project,
                claude_folder(project).join("settings.json"),
            ));
            let local = claude_folder(&self.local_folder(project)).join("settings.local.json");
            // Claude Code before 2.1.211 kept it in the starting folder, and one left there is
            // still read, after the root's.
            let earlier = claude_folder(project).join("settings.local.json");
            let read_too = earlier != local && earlier.is_file();
            files.push(SettingsFile::new(SettingsScope::Local, local));
            if read_too {
                files.push(SettingsFile::new(SettingsScope::Local, earlier));
            }
        }
        files.extend(
            self.managed_files()
                .into_iter()
                .map(|path| SettingsFile::new(SettingsScope::Managed, path)),
        );
        files
    }

    /// The settings file of `project`, or with none of the person, at `path`, when it is one.
    #[must_use]
    pub fn settings_file_at(&self, project: Option<&Path>, path: &Path) -> Option<SettingsFile> {
        let wanted = path.display().to_string();
        self.settings_files(project)
            .into_iter()
            .find(|file| same_path(&file.path.display().to_string(), &wanted))
    }

    /// The managed settings files that are there: `managed-settings.json`, then each `.json` file
    /// of `managed-settings.d` beside it, by name, as Claude Code merges them.
    fn managed_files(&self) -> Vec<PathBuf> {
        let Some(folder) = &self.managed else {
            return Vec::new();
        };
        let main = folder.join("managed-settings.json");
        let mut drop_ins: Vec<PathBuf> = std::fs::read_dir(folder.join("managed-settings.d"))
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                !name.starts_with('.')
                    && path
                        .extension()
                        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
                    && path.is_file()
            })
            .collect();
        drop_ins.sort();
        main.is_file()
            .then_some(main)
            .into_iter()
            .chain(drop_ins)
            .collect()
    }

    /// The folder whose `.claude` holds the local settings file of `project`: the repository's
    /// root, the main checkout's in a worktree, except on Windows, outside git, when the root is
    /// the home folder, and when the root, its `.git` or its `.claude` is not the person's, where
    /// it stays with the project file.
    fn local_folder(&self, project: &Path) -> PathBuf {
        if cfg!(windows) {
            return project.to_path_buf();
        }
        let Some(root) = repository_root(project).map(main_checkout) else {
            return project.to_path_buf();
        };
        let home = self.home.as_deref().is_some_and(|home| {
            same_path(&home.display().to_string(), &root.display().to_string())
        });
        let theirs = [root.clone(), root.join(".git"), claude_folder(&root)]
            .iter()
            .any(|entry| !owned_by_this_person(entry));
        if home || theirs {
            project.to_path_buf()
        } else {
            root
        }
    }
}

/// The main checkout of the checkout at `root`: itself, or for a worktree, whose `.git` is a file
/// naming its folder in the main checkout's `.git`, the folder holding that `.git`.
fn main_checkout(root: &Path) -> PathBuf {
    let linked = std::fs::read_to_string(root.join(".git"))
        .ok()
        .and_then(|text| {
            text.lines()
                .find_map(|line| line.strip_prefix("gitdir:"))
                .map(|folder| root.join(folder.trim()))
        });
    let Some(linked) = linked else {
        return root.to_path_buf();
    };
    std::fs::read_to_string(linked.join("commondir"))
        .ok()
        .map(|common| without_dots(&linked.join(common.trim())))
        .and_then(|common| common.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| root.to_path_buf())
}

/// `path` with each `..` taking away the folder before it, and each `.` gone, as Git reads it.
pub(super) fn without_dots(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                plain.pop();
            }
            Component::CurDir => {}
            part => plain.push(part),
        }
    }
    plain
}

/// Whether `entry` is the person's own, or is not there. On Linux, by its owner: the user this
/// process runs as, who owns `/proc/self`.
#[cfg(unix)]
fn owned_by_this_person(entry: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;

    let (Ok(entry), Ok(me)) = (
        std::fs::symlink_metadata(entry),
        std::fs::metadata("/proc/self"),
    ) else {
        return true;
    };
    entry.uid() == me.uid()
}

#[cfg(not(unix))]
fn owned_by_this_person(_entry: &Path) -> bool {
    true
}

/// What a settings file holds.
#[derive(Debug, Clone, PartialEq)]
pub enum SettingsContent {
    /// It is not there, which is no settings.
    Missing,
    /// It is there and is not a JSON object, which Claude Code skips: why, as the parser says.
    Broken(String),
    /// Its settings, each key with its value.
    Read(Map<String, Value>),
}

impl SettingsFile {
    /// What the file holds. A file with nothing in it holds no settings.
    #[must_use]
    pub fn read(&self) -> SettingsContent {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return SettingsContent::Missing;
            }
            Err(error) => return SettingsContent::Broken(error.to_string()),
        };
        if text.trim().is_empty() {
            return SettingsContent::Read(Map::new());
        }
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(settings)) => SettingsContent::Read(settings),
            Ok(_) => SettingsContent::Broken("the file does not hold a JSON object".to_owned()),
            Err(error) => SettingsContent::Broken(error.to_string()),
        }
    }
}
