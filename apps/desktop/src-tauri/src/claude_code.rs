//! The commands of the Claude Code page (ADR 0079): Claude Code's own configuration, one project at
//! a time. For now its memory files and its hooks.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use arden_agents::claude::configuration::{ClaudeConfiguration, Hooks, Memory, MemoryError};
use arden_agents::model::{Project, ProjectKind};
use arden_core::error::{AppError, ErrorCode};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::agents::Claude;
use crate::plugins::Plugins;
use crate::sessions::{Sessions, playground_folder};

/// Claude Code's configuration folder, when the person has a home folder.
pub struct Configuration(pub Option<Arc<ClaudeConfiguration>>);

impl Configuration {
    fn claude(&self) -> Result<Arc<ClaudeConfiguration>, AppError> {
        self.0.clone().ok_or_else(|| {
            AppError::new(ErrorCode::Unexpected).with_details("there is no home folder")
        })
    }
}

/// The project with this id, of either kind.
fn project(sessions: &Sessions, project_id: &str) -> Result<Project, AppError> {
    sessions
        .list()
        .projects
        .into_iter()
        .map(|listing| listing.project)
        .find(|project| project.id == project_id)
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound))
}

/// The folder whose own memory files apply (ADR 0079): a trusted folder project's. The Playground
/// and a project not trusted show the person's own files only.
fn own_files(project: &Project) -> Option<PathBuf> {
    (project.kind == ProjectKind::Folder && project.trusted).then(|| PathBuf::from(&project.path))
}

/// Where a Claude Code may be asked what it loads: a trusted project's folder, the Playground's
/// included. A Claude Code started in a folder runs its hooks, so never in one not trusted.
fn asked_in(project: &Project) -> Option<PathBuf> {
    project.trusted.then(|| PathBuf::from(&project.path))
}

/// What a memory file or folder that could not be made ready says.
fn not_opened(error: &dyn std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::MemoryFileNotOpened).with_details(error.to_string())
}

/// Opens a file or folder in the program the system uses for it.
fn open(app: &AppHandle, path: &Path) -> Result<(), AppError> {
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| not_opened(&error))
}

/// The memory files of a project (ADR 0079), with the tokens Claude Code says each costs: a
/// session's Claude Code running in the project is asked, or else one started there with no
/// message. A project not trusted starts none and shows the person's own files; the Playground
/// shows them with their tokens.
///
/// # Errors
///
/// `ARD-AGT-001` for a project that does not exist.
#[tauri::command]
#[specta::specta]
pub async fn memory_files(
    project_id: String,
    configuration: State<'_, Configuration>,
    claude: State<'_, Claude>,
    sessions: State<'_, Sessions>,
) -> Result<Memory, AppError> {
    let configuration = configuration.claude()?;
    let project = project(&sessions, &project_id)?;
    let driver = Arc::clone(&claude.0);
    tauri::async_runtime::spawn_blocking(move || {
        let loaded = asked_in(&project).and_then(|folder| driver.loaded(&folder));
        configuration.memory(
            own_files(&project).as_deref(),
            loaded.as_ref().map(|loaded| loaded.memory_files.as_slice()),
        )
    })
    .await
    .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))
}

/// Opens one of a project's memory files in the program the system uses for it, creating it empty
/// first, with its folder, when it is the user `CLAUDE.md`, the project's `CLAUDE.md` or its
/// `CLAUDE.local.md` and not there yet (ADR 0079).
///
/// # Errors
///
/// `ARD-AGT-001` for a project that does not exist, and `ARD-AGT-035` for a file that is not one of
/// its memory files, or that could not be created or opened.
// Tauri hands commands their app handle and state by value.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn open_memory_file(
    project_id: String,
    path: String,
    app: AppHandle,
    configuration: State<'_, Configuration>,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    let project = project(&sessions, &project_id)?;
    let ready = configuration
        .claude()?
        .prepare_memory_file(own_files(&project).as_deref(), Path::new(&path))
        .map_err(|error: MemoryError| not_opened(&error))?;
    open(&app, &ready)
}

/// Opens the folder where Claude keeps its notes for a trusted project, creating it when it is not
/// there yet (ADR 0079).
///
/// # Errors
///
/// `ARD-AGT-001` for a project that does not exist, `ARD-AGT-016` for one not trusted, and
/// `ARD-AGT-035` for a folder that is not its auto memory folder, or that could not be created or
/// opened.
// Tauri hands commands their app handle and state by value.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn open_auto_memory_folder(
    project_id: String,
    folder: String,
    app: AppHandle,
    configuration: State<'_, Configuration>,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    let project = project(&sessions, &project_id)?;
    let Some(project) = own_files(&project) else {
        return Err(AppError::new(ErrorCode::ProjectNotTrusted));
    };
    let ready = configuration
        .claude()?
        .prepare_auto_memory_folder(&project, Path::new(&folder))
        .map_err(|error| not_opened(&error))?;
    open(&app, &ready)
}

/// The folder whose settings files apply besides the person's own: a folder project's, trusted
/// or not, since reading a file runs nothing. The Playground has only the person's own.
fn settings_folder(project: &Project) -> Option<PathBuf> {
    (project.kind == ProjectKind::Folder).then(|| PathBuf::from(&project.path))
}

/// The hooks Claude Code runs in a project (ADR 0079), read only: those of the user, project,
/// local and managed settings files, and of the installed plugins it loads there, which Claude
/// Code lists in a trusted project's folder, else in the Playground. A settings file that does not
/// parse is listed as broken. Arden Code's own hook is in no file, and never among them.
///
/// # Errors
///
/// `ARD-AGT-001` for a project that does not exist.
#[tauri::command]
#[specta::specta]
pub async fn claude_hooks(
    project_id: String,
    configuration: State<'_, Configuration>,
    plugins: State<'_, Plugins>,
    sessions: State<'_, Sessions>,
) -> Result<Hooks, AppError> {
    let configuration = configuration.claude()?;
    let project = project(&sessions, &project_id)?;
    let listing = plugins.0.clone();
    let listed_in = asked_in(&project).or_else(|| playground_folder(&sessions));
    tauri::async_runtime::spawn_blocking(move || {
        let enabled = listing.zip(listed_in).and_then(|(listing, folder)| {
            listing
                .enabled_in(&folder)
                .inspect_err(|error| {
                    tracing::warn!(?error, "the plugins Claude Code loads were not listed");
                })
                .ok()
        });
        configuration.hooks(settings_folder(&project).as_deref(), enabled.as_deref())
    })
    .await
    .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))
}

/// Opens one of a project's settings files in the program the system uses for it (ADR 0079), a
/// broken one too.
///
/// # Errors
///
/// `ARD-AGT-001` for a project that does not exist, and `ARD-AGT-037` for a file that is not one of
/// its settings files or is not there, or that could not be opened.
// Tauri hands commands their app handle and state by value.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn open_claude_settings_file(
    project_id: String,
    path: String,
    app: AppHandle,
    configuration: State<'_, Configuration>,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    let project = project(&sessions, &project_id)?;
    let not_opened = |why: &dyn std::fmt::Display| {
        AppError::new(ErrorCode::SettingsFileNotOpened).with_details(why.to_string())
    };
    let known = configuration
        .claude()?
        .settings_file_at(settings_folder(&project).as_deref(), Path::new(&path))
        .filter(|file| file.path.is_file())
        .ok_or_else(|| not_opened(&"not a settings file of the project that is there"))?;
    app.opener()
        .open_path(known.path.to_string_lossy(), None::<&str>)
        .map_err(|error| not_opened(&error))
}
