//! The memory files of a project (ADR 0079): those Claude Code says it loaded, with their kind and
//! tokens, and the user `CLAUDE.md`, the project `CLAUDE.md` and `CLAUDE.local.md` when they do
//! not exist yet, which Open creates.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use super::settings::{ReadSettingsFile, SettingsScope, applied_setting};
use super::{ClaudeConfiguration, repository_root, same_path};
use crate::claude::context::{LoadedMemoryFile, MemoryKind};

/// A memory file of the project, as the Memory tab lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemoryFile {
    pub kind: MemoryKind,
    pub path: String,
    /// Whether it is there now: one that is not is Not created, and Open creates it.
    pub exists: bool,
    /// What it cost in the context window when Claude Code last loaded it, when it said.
    pub tokens: Option<u32>,
}

/// What the Memory tab shows for a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    /// Whose first: managed, the person's, the project's, the person's in the project, the notes.
    pub files: Vec<MemoryFile>,
    /// Whether the tokens come from Claude Code: none when it was not asked or did not answer.
    pub counted: bool,
    /// Where Claude keeps its notes for the project. None with no project.
    pub auto_memory_folder: Option<String>,
    /// Whether Claude Code reads the project's `AGENTS.md` now, and so stops once a `CLAUDE.md` or
    /// `CLAUDE.local.md` is created: the project has one, and no `CLAUDE.md`, `.claude/CLAUDE.md`
    /// or `CLAUDE.local.md` is in its folder or above it.
    pub agents_md: bool,
}

/// Why a memory file or folder was not made ready to open.
#[derive(Debug)]
pub enum MemoryError {
    /// What was asked for is not one of the project's memory files or its auto memory folder.
    NotAMemoryFile,
    /// It could not be created.
    Io(io::Error),
}

impl std::fmt::Display for MemoryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotAMemoryFile => formatter.write_str("not a memory file of the project"),
            Self::Io(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for MemoryError {}

/// The order the kinds are listed in.
fn rank(kind: MemoryKind) -> u8 {
    match kind {
        MemoryKind::Managed => 0,
        MemoryKind::User => 1,
        MemoryKind::Project => 2,
        MemoryKind::Local => 3,
        MemoryKind::AutoMemory => 4,
        MemoryKind::Other => 5,
    }
}

/// A path as Claude Code names the folder of a project's notes: every character but ASCII letters
/// and digits made `-`.
fn folder_name(path: &Path) -> String {
    path.display()
        .to_string()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

impl ClaudeConfiguration {
    /// The user `CLAUDE.md`.
    fn user_file(&self) -> PathBuf {
        self.folder.join("CLAUDE.md")
    }

    /// Where Claude keeps its notes for `project` unless Claude Code says otherwise: the folder
    /// `autoMemoryDirectory` names in the managed, local or user settings (a project's shared
    /// settings cannot move it), else the one under the configuration folder named for the
    /// repository.
    fn effective_auto_memory_folder(&self, project: &Path) -> PathBuf {
        let (files, _) = self.read_settings_files(Some(project));
        applied_setting(&files, |file| self.auto_memory_directory_in(file)).map_or_else(
            || {
                self.folder
                    .join("projects")
                    .join(folder_name(repository_root(project).unwrap_or(project)))
                    .join("memory")
            },
            |(_, folder)| folder,
        )
    }

    /// The folder a settings file's `autoMemoryDirectory` names: an absolute path, or one from
    /// the home folder with `~/`. None for a project's shared file, which Claude Code does not take
    /// it from, and for any other value.
    fn auto_memory_directory_in(&self, file: &ReadSettingsFile) -> Option<PathBuf> {
        if file.scope == SettingsScope::Project {
            return None;
        }
        let named = file.settings.get("autoMemoryDirectory")?.as_str()?.trim();
        let folder = match named
            .strip_prefix("~/")
            .or_else(|| named.strip_prefix("~\\"))
        {
            Some(rest) => self.home.as_ref()?.join(rest),
            None => PathBuf::from(named),
        };
        folder.is_absolute().then_some(folder)
    }

    /// Whether Claude Code reads `project`'s `AGENTS.md` now: it has one, and no CLAUDE file is
    /// in its folder or above it.
    fn reads_agents_md(project: &Path) -> bool {
        project.join("AGENTS.md").is_file()
            && !project.ancestors().any(|folder| {
                folder.join("CLAUDE.md").is_file()
                    || folder.join(".claude").join("CLAUDE.md").is_file()
                    || folder.join("CLAUDE.local.md").is_file()
            })
    }

    /// The files Open may create: the user `CLAUDE.md`, and with a project its `CLAUDE.md`, unless
    /// it keeps that file in `.claude`, and its `CLAUDE.local.md`. Each with its kind.
    fn creatable(&self, project: Option<&Path>) -> Vec<(PathBuf, MemoryKind)> {
        let mut files = vec![(self.user_file(), MemoryKind::User)];
        if let Some(project) = project {
            let inside = project.join(".claude").join("CLAUDE.md");
            if !inside.is_file() || project.join("CLAUDE.md").is_file() {
                files.push((project.join("CLAUDE.md"), MemoryKind::Project));
            }
            files.push((project.join("CLAUDE.local.md"), MemoryKind::Local));
        }
        files
    }

    /// The memory files of `project`, or with none only the person's own, as for the Playground
    /// or a project not trusted (ADR 0079): those Claude Code `loaded`, then the user `CLAUDE.md`,
    /// the project `CLAUDE.md` (or `.claude/CLAUDE.md`) and `CLAUDE.local.md` that it did not
    /// report, with no tokens, Not created when they are not there.
    #[must_use]
    pub fn memory(&self, project: Option<&Path>, loaded: Option<&[LoadedMemoryFile]>) -> Memory {
        let own = |kind: MemoryKind| {
            project.is_some() || matches!(kind, MemoryKind::User | MemoryKind::Managed)
        };
        let reported: Vec<&LoadedMemoryFile> = loaded
            .unwrap_or_default()
            .iter()
            .filter(|file| own(file.kind))
            .collect();
        let creatable = self.creatable(project);
        let mut candidates = creatable.clone();
        if let Some(project) = project {
            candidates.push((
                project.join(".claude").join("CLAUDE.md"),
                MemoryKind::Project,
            ));
        }
        // The fixed files come first within their kind: the project's own CLAUDE.md before its
        // rules and the files above it.
        let mut files: Vec<MemoryFile> = candidates
            .into_iter()
            .filter(|(path, _)| {
                let path = path.display().to_string();
                !reported.iter().any(|file| same_path(&file.path, &path))
            })
            .filter(|candidate| candidate.0.is_file() || creatable.contains(candidate))
            .map(|(path, kind)| MemoryFile {
                kind,
                exists: path.is_file(),
                path: path.display().to_string(),
                tokens: None,
            })
            // Loaded when Claude Code was asked, and perhaps gone since.
            .chain(reported.iter().map(|file| MemoryFile {
                kind: file.kind,
                path: file.path.clone(),
                exists: Path::new(&file.path).is_file(),
                tokens: Some(file.tokens),
            }))
            .collect();
        files.sort_by_key(|file| rank(file.kind));
        let auto_memory_folder = project.map(|project| {
            reported
                .iter()
                .find(|file| file.kind == MemoryKind::AutoMemory)
                .and_then(|notes| Path::new(&notes.path).parent().map(Path::to_path_buf))
                .unwrap_or_else(|| self.effective_auto_memory_folder(project))
                .display()
                .to_string()
        });
        Memory {
            files,
            counted: loaded.is_some(),
            auto_memory_folder,
            agents_md: project.is_some_and(Self::reads_agents_md),
        }
    }

    /// Makes a memory file ready for the program the system uses for it (ADR 0079): one that is
    /// there as it is, if it is Markdown, and the user `CLAUDE.md`, the project's `CLAUDE.md` or
    /// its `CLAUDE.local.md` created empty, with its folder, when it is not. With no `project`, only
    /// the person's own.
    ///
    /// # Errors
    ///
    /// [`MemoryError::NotAMemoryFile`] for any other file, and [`MemoryError::Io`] when it cannot
    /// be created.
    pub fn prepare_memory_file(
        &self,
        project: Option<&Path>,
        path: &Path,
    ) -> Result<PathBuf, MemoryError> {
        let markdown = path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"));
        if path.is_file() && markdown {
            return Ok(path.to_path_buf());
        }
        let wanted = path.display().to_string();
        let creatable = self
            .creatable(project)
            .into_iter()
            .any(|(file, _)| same_path(&file.display().to_string(), &wanted));
        // Something there that is not a file, such as a folder, is not the memory file.
        if !creatable || path.exists() {
            return Err(MemoryError::NotAMemoryFile);
        }
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder).map_err(MemoryError::Io)?;
        }
        match OpenOptions::new().write(true).create_new(true).open(path) {
            Ok(_) => Ok(path.to_path_buf()),
            // Made meanwhile: it is opened as it is, if it is a file.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if path.is_file() {
                    Ok(path.to_path_buf())
                } else {
                    Err(MemoryError::NotAMemoryFile)
                }
            }
            Err(error) => Err(MemoryError::Io(error)),
        }
    }

    /// Makes the auto memory folder of `project` ready to open (ADR 0079): one that is there, or
    /// the one where Claude Code keeps its notes, as its settings say, created when it is not there
    /// yet.
    ///
    /// # Errors
    ///
    /// [`MemoryError::NotAMemoryFile`] for another folder that is not there, and
    /// [`MemoryError::Io`] when it cannot be created.
    pub fn prepare_auto_memory_folder(
        &self,
        project: &Path,
        folder: &Path,
    ) -> Result<PathBuf, MemoryError> {
        if folder.is_dir() {
            return Ok(folder.to_path_buf());
        }
        let default = self.effective_auto_memory_folder(project);
        if !same_path(
            &default.display().to_string(),
            &folder.display().to_string(),
        ) {
            return Err(MemoryError::NotAMemoryFile);
        }
        fs::create_dir_all(folder).map_err(MemoryError::Io)?;
        Ok(folder.to_path_buf())
    }
}
