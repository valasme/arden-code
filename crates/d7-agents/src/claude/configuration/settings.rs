//! Claude Code's settings files (ADR 0079): where each scope's file is for a project, and what
//! one holds.

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use specta::Type;

use super::{ClaudeConfiguration, repository_root, same_path};

/// Who a settings file reaches, by where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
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

/// A settings file that is there and does not parse, which Claude Code skips.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BrokenSettingsFile {
    pub scope: SettingsScope,
    pub path: String,
    /// Why, as the parser says.
    pub why: String,
}

/// A settings file that is there and parses, with its settings.
pub(crate) struct ReadSettingsFile {
    pub(crate) scope: SettingsScope,
    pub(crate) path: String,
    pub(crate) settings: Map<String, Value>,
}

/// The values `files` of `scope` give a setting, each with its file, in their order. `value`
/// reads the setting in one file: none when the file does not set it, or sets it to a value
/// Claude Code drops.
fn values_in<'a, T>(
    files: &'a [ReadSettingsFile],
    scope: SettingsScope,
    value: &impl Fn(&ReadSettingsFile) -> Option<T>,
) -> impl DoubleEndedIterator<Item = (&'a ReadSettingsFile, T)> {
    files
        .iter()
        .filter(move |file| file.scope == scope)
        .filter_map(move |file| value(file).map(|value| (file, value)))
}

/// The managed value of a setting, with its file: the last managed file's that sets it, as Claude
/// Code merges them in order (ADR 0079). `value` reads the setting in one file, as for
/// [`applied_setting`].
pub(crate) fn managed_setting<T>(
    files: &[ReadSettingsFile],
    value: impl Fn(&ReadSettingsFile) -> Option<T>,
) -> Option<(&ReadSettingsFile, T)> {
    values_in(files, SettingsScope::Managed, &value).next_back()
}

/// The value of a setting that applies, with its file, as Claude Code merges the settings files
/// (ADR 0079): the managed value; else the first local file's, then the project's, then the
/// user's. `value` reads the setting in one file: none when the file does not set it, or sets it
/// to a value Claude Code drops.
pub(crate) fn applied_setting<T>(
    files: &[ReadSettingsFile],
    value: impl Fn(&ReadSettingsFile) -> Option<T>,
) -> Option<(&ReadSettingsFile, T)> {
    managed_setting(files, &value).or_else(|| {
        [
            SettingsScope::Local,
            SettingsScope::Project,
            SettingsScope::User,
        ]
        .into_iter()
        .find_map(|scope| values_in(files, scope, &value).next())
    })
}

impl ClaudeConfiguration {
    /// The settings files of `project`, or with none of the person, read in their order: those
    /// that parse, and those that are there and do not. One that is not there is in neither.
    pub(crate) fn read_settings_files(
        &self,
        project: Option<&Path>,
    ) -> (Vec<ReadSettingsFile>, Vec<BrokenSettingsFile>) {
        let mut read = Vec::new();
        let mut broken = Vec::new();
        for file in self.settings_files(project) {
            let path = file.path.display().to_string();
            match file.read() {
                SettingsContent::Missing => {}
                SettingsContent::Broken(why) => broken.push(BrokenSettingsFile {
                    scope: file.scope,
                    path,
                    why,
                }),
                SettingsContent::Read(settings) => read.push(ReadSettingsFile {
                    scope: file.scope,
                    path,
                    settings,
                }),
            }
        }
        (read, broken)
    }
}

/// Why a settings file was not written.
#[derive(Debug)]
pub enum SettingsWriteError {
    /// It does not parse, or what was to change is not in the shape Claude Code reads: why. It is
    /// left as it is.
    Broken(String),
    /// It, or its folder, could not be written: why.
    NotWritten(String),
}

impl std::fmt::Display for SettingsWriteError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Broken(why) | Self::NotWritten(why) => formatter.write_str(why),
        }
    }
}

impl std::error::Error for SettingsWriteError {}

impl SettingsFile {
    /// Changes the file's settings with `change` and writes them back (ADR 0079): `change` says
    /// whether it changed them, or why what it was to change is not in Claude Code's shape. Only
    /// what `change` changes changes; every other key keeps its value and its place. The file is
    /// written as two-space JSON to a temporary file beside it, renamed over it, and is created,
    /// with its folder, when it is not there. A file that does not parse is never written, nor is
    /// a managed one. Answers whether it was written.
    pub(crate) fn change(
        &self,
        change: impl FnOnce(&mut Map<String, Value>) -> Result<bool, String>,
    ) -> Result<bool, SettingsWriteError> {
        if self.scope == SettingsScope::Managed {
            return Err(SettingsWriteError::NotWritten(
                "managed settings are never written".to_owned(),
            ));
        }
        let mut settings = match self.read() {
            SettingsContent::Missing => Map::new(),
            SettingsContent::Broken(why) => return Err(SettingsWriteError::Broken(why)),
            SettingsContent::Read(settings) => settings,
        };
        if !change(&mut settings).map_err(SettingsWriteError::Broken)? {
            return Ok(false);
        }
        write_through_temporary(&self.path, &settings)
            .map_err(|error| SettingsWriteError::NotWritten(error.to_string()))?;
        Ok(true)
    }
}

/// Writes `settings` to `path` as two-space JSON: to a temporary file in its folder, created
/// first, then renamed over it, so that Claude Code never reads half a file.
fn write_through_temporary(path: &Path, settings: &Map<String, Value>) -> std::io::Result<()> {
    use std::io::Write;

    let folder = path
        .parent()
        .ok_or_else(|| std::io::Error::other("the file has no folder"))?;
    std::fs::create_dir_all(folder)?;
    let mut text = serde_json::to_string_pretty(settings)?;
    text.push('\n');
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temporary = folder.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()));
    let written = std::fs::File::create_new(&temporary)
        .and_then(|mut file| {
            file.write_all(text.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&temporary, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

impl ClaudeConfiguration {
    /// The settings file Arden Code writes for `scope` in `project`, or with none for the person:
    /// the user, project or local file, there or not. None for managed settings, and for the
    /// project and local files with no project.
    #[must_use]
    pub(crate) fn settings_file_for(
        &self,
        project: Option<&Path>,
        scope: SettingsScope,
    ) -> Option<SettingsFile> {
        if scope == SettingsScope::Managed {
            return None;
        }
        self.settings_files(project)
            .into_iter()
            .find(|file| file.scope == scope)
    }
}
