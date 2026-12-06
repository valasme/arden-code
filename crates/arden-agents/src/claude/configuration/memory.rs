//! The memory files of a project (ADR 0079): those Claude Code says it loaded, with their kind and
//! tokens, and the user `CLAUDE.md`, the project `CLAUDE.md` and `CLAUDE.local.md` when they do
//! not exist yet, which Open creates.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use super::{ClaudeConfiguration, same_path};
use crate::claude::context::{LoadedMemoryFile, MemoryKind};

/// A memory file of the project, as the Memory tab lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemoryFile {
    pub kind: MemoryKind,
    pub path: String,
    /// Whether it is there: one that is not is Not created, and Open creates it.
    pub exists: bool,
    /// What it costs in the context window, when Claude Code said.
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
    /// Whether the project has an `AGENTS.md`, which Claude Code stops reading once a `CLAUDE.md`
    /// or `CLAUDE.local.md` is there.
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

/// The folder whose `.git` makes it a repository, from `project` up; the project itself outside
/// git.
fn repository_root(project: &Path) -> &Path {
    project
        .ancestors()
        .find(|folder| folder.join(".git").exists())
        .unwrap_or(project)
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

    /// Where Claude keeps its notes for `project` unless Claude Code says otherwise.
    fn default_auto_memory_folder(&self, project: &Path) -> PathBuf {
        self.folder
            .join("projects")
            .join(folder_name(repository_root(project)))
            .join("memory")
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
            .chain(reported.iter().map(|file| MemoryFile {
                kind: file.kind,
                path: file.path.clone(),
                exists: true,
                tokens: Some(file.tokens),
            }))
            .collect();
        files.sort_by_key(|file| rank(file.kind));
        let auto_memory_folder = project.map(|project| {
            reported
                .iter()
                .find(|file| file.kind == MemoryKind::AutoMemory)
                .and_then(|notes| Path::new(&notes.path).parent().map(Path::to_path_buf))
                .unwrap_or_else(|| self.default_auto_memory_folder(project))
                .display()
                .to_string()
        });
        Memory {
            files,
            counted: loaded.is_some(),
            auto_memory_folder,
            agents_md: project.is_some_and(|project| project.join("AGENTS.md").is_file()),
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
        if !creatable {
            return Err(MemoryError::NotAMemoryFile);
        }
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder).map_err(MemoryError::Io)?;
        }
        match OpenOptions::new().write(true).create_new(true).open(path) {
            Ok(_) => Ok(path.to_path_buf()),
            // Made meanwhile: it is opened as it is.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(path.to_path_buf()),
            Err(error) => Err(MemoryError::Io(error)),
        }
    }

    /// Makes the auto memory folder of `project` ready to open (ADR 0079): one that is there, or
    /// the one where Claude Code keeps its notes, created when it is not there yet.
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
        let default = self.default_auto_memory_folder(project);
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
