//! The commands for projects and sessions, and the streaming of a reply into the session view.

// Tauri hands commands their arguments by value; a command that only reads one cannot borrow it.
#![allow(clippy::needless_pass_by_value)]

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use arden_agents::background::BackgroundWork;
use arden_agents::claude::catalog::Catalog;
use arden_agents::driver::{Answer, AnsweredSideQuestion, PlanAnswer, SideAnswerEvent};
use arden_agents::files::{FileMatch, ProjectFiles};
use arden_agents::folders::FolderProblem;
use arden_agents::model::{
    AgentKind, ApprovalAction, ApprovalState, Effort, Item, Model, NewSession, PermissionMode,
    PlanState, Project, QuestionAnswer, QuestionState, Session, SessionList, SessionSummary, Turn,
    TurnEvent, TurnPage,
};
use arden_agents::playground::PLAYGROUND_ID;
use arden_agents::rewind::{FilesRefusal, RewindPreview, RewindScope, Rewound};
use arden_agents::store::{OpenProblem, SessionEvent, SessionStore, StoreError};
use arden_core::error::{AppError, ErrorCode};
use arden_settings::service::SettingsService;
use arden_settings::settings::OnStartup;
use tauri::State;
use tauri::ipc::Channel;

/// The session store, shared with the threads that stream replies.
pub type Sessions = Arc<SessionStore>;

/// What the person is told when the store cannot do what was asked.
fn app_error(error: StoreError) -> AppError {
    match error {
        StoreError::UnknownProject | StoreError::UnknownSession | StoreError::UnknownTurn => {
            AppError::new(ErrorCode::SessionNotFound)
        }
        StoreError::TurnRunning => AppError::new(ErrorCode::TurnRunning),
        StoreError::InvalidName => AppError::new(ErrorCode::SessionNameInvalid),
        StoreError::Archived => AppError::new(ErrorCode::SessionArchived),
        StoreError::NotEmpty => AppError::new(ErrorCode::SessionNotEmpty),
        StoreError::NotWaiting => AppError::new(ErrorCode::RequestNotWaiting),
        StoreError::NotDelivered(reason) => {
            AppError::new(ErrorCode::AnswerNotDelivered).with_details(reason)
        }
        StoreError::NotStopped(reason) => {
            AppError::new(ErrorCode::TaskNotStopped).with_details(reason)
        }
        StoreError::NotTrusted => AppError::new(ErrorCode::ProjectNotTrusted),
        StoreError::Playground => AppError::new(ErrorCode::PlaygroundStays),
        StoreError::BypassNotAllowed => AppError::new(ErrorCode::BypassNotAllowed),
        StoreError::ClaudeOnly => AppError::new(ErrorCode::FoldersClaudeOnly),
        StoreError::NothingToAsk => AppError::new(ErrorCode::SideQuestionTooSoon),
        StoreError::NothingToCopy => AppError::new(ErrorCode::CopyTooSoon),
        StoreError::NotSaved(reason) => {
            AppError::new(ErrorCode::SessionsNotSaved).with_details(reason)
        }
        StoreError::NotRead(reason) => {
            AppError::new(ErrorCode::SessionsUnreadable).with_details(reason)
        }
        StoreError::NotRewindable(reason) => {
            AppError::new(ErrorCode::RewindUnavailable).with_details(reason)
        }
        StoreError::FilesNotRewound(refusal) => files_not_rewound(refusal),
        StoreError::FilesRewindUnsettled => AppError::new(ErrorCode::FilesRewindUnsettled),
        StoreError::TurnsNotRewound(reason) => {
            AppError::new(ErrorCode::TurnsNotRewound).with_details(reason)
        }
    }
}

/// What the person is told when Claude Code did not rewind the files (ADR 0071): why it could
/// not be asked, when it could not.
fn files_not_rewound(refusal: FilesRefusal) -> AppError {
    let not_rewound = AppError::new(ErrorCode::FilesNotRewound);
    match refusal {
        FilesRefusal::Unreachable { code, details } => AppError::new(code).with_details(details),
        FilesRefusal::NoCheckpoint => not_rewound
            .with_details("Claude Code kept no copy of the files from before this message"),
        FilesRefusal::CheckpointsOff => {
            not_rewound.with_details("Claude Code's file checkpointing setting is off")
        }
        FilesRefusal::Refused { reason } => not_rewound.with_details(reason),
        FilesRefusal::Unsettled => AppError::new(ErrorCode::FilesRewindUnsettled),
    }
}

/// What the person is told when a session's folders do not change: as [`app_error`], but a reply
/// that runs or waits for an answer stops a change of the folders, not a message (#298).
fn folder_error(error: StoreError) -> AppError {
    match error {
        StoreError::TurnRunning => AppError::new(ErrorCode::FoldersWhileReplying),
        other => app_error(other),
    }
}

/// Runs `work` away from the main thread, where Tauri runs a command that is not `async`: work
/// that waits for an agent, such as for it to take the person's answer, must not freeze the window.
///
/// # Errors
///
/// Returns an unexpected error when `work` panicked.
async fn off_the_main_thread<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))
}

/// What the person is told when a session is not rewound: as [`app_error`], but a reply that runs
/// or waits for an answer stops a rewind, not a message (ADR 0071).
fn rewind_error(error: StoreError) -> AppError {
    match error {
        StoreError::TurnRunning => AppError::new(ErrorCode::RewindWhileReplying),
        other => app_error(other),
    }
}

/// What went wrong with the sessions file at start, until the page has asked for it.
#[derive(Default)]
pub struct SessionsNotice(Mutex<Option<AppError>>);

impl SessionsNotice {
    /// Logs what went wrong with the sessions file, and keeps it for the page.
    pub fn after(problem: Option<&OpenProblem>) -> Self {
        let notice = match problem {
            None => None,
            Some(OpenProblem::SetAside { kept_as, reason }) => {
                tracing::error!(
                    code = ErrorCode::SessionsUnreadable.as_str(),
                    %reason,
                    kept_as = %kept_as.display(),
                    "the sessions file could not be read, so it was set aside"
                );
                Some(AppError::new(ErrorCode::SessionsUnreadable).with_details(reason.clone()))
            }
            Some(OpenProblem::Newer { reason }) => {
                tracing::error!(
                    code = ErrorCode::SessionsNewer.as_str(),
                    %reason,
                    "the sessions file was made by a newer Arden Code, so it was left as it is"
                );
                Some(AppError::new(ErrorCode::SessionsNewer).with_details(reason.clone()))
            }
            Some(OpenProblem::NotSaving { reason }) => {
                tracing::error!(
                    code = ErrorCode::SessionsNotSaved.as_str(),
                    %reason,
                    "the sessions file could not be opened, so sessions are kept in memory"
                );
                Some(AppError::new(ErrorCode::SessionsNotSaved).with_details(reason.clone()))
            }
        };
        Self(Mutex::new(notice))
    }
}

/// What went wrong with the sessions file at start, if anything. Asking takes it: it is never
/// returned twice.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn take_sessions_notice(
    notice: State<'_, SessionsNotice>,
) -> Result<Option<AppError>, AppError> {
    Ok(notice
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take())
}

/// The projects and their sessions, for the sidebar.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn list_sessions(sessions: State<'_, Sessions>) -> Result<SessionList, AppError> {
    Ok(sessions.list())
}

/// What a new session in a project would start with, the Playground when none is given: the agent
/// given or the one the agent rule picks, and its model, effort and permission mode (ADR 0039, 0041
/// and 0044).
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn new_session(
    project_id: Option<String>,
    agent: Option<AgentKind>,
    sessions: State<'_, Sessions>,
    detections: State<'_, crate::agents::Detections>,
) -> Result<NewSession, AppError> {
    Ok(sessions.new_session(
        project_id.as_deref().unwrap_or(PLAYGROUND_ID),
        agent,
        detections.claude_installed(),
    ))
}

/// The slash commands and models of the person's Claude Code in a project, as it last said them
/// there (ADR 0042): nothing yet before it has been heard there, and nothing for a project not
/// trusted, where no Claude Code starts. When nothing is known and Claude Code is installed, one is
/// started in the project's folder, without a message, to hear them, and the page asks again; it
/// shows the Playground's meanwhile.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn claude_catalog(
    project_id: String,
    claude: State<'_, crate::agents::Claude>,
    sessions: State<'_, Sessions>,
    detections: State<'_, crate::agents::Detections>,
) -> Result<Catalog, AppError> {
    // A Claude Code started in a folder runs its hooks, so never in one not trusted.
    let Some(folder) = sessions
        .project(&project_id)
        .filter(|project| project.trusted)
        .map(|project| std::path::PathBuf::from(project.path))
    else {
        return Ok(Catalog::default());
    };
    let catalog = claude.0.catalog_in(&folder);
    if catalog.is_empty() && detections.claude_installed() {
        let driver = std::sync::Arc::clone(&claude.0);
        std::thread::spawn(move || driver.ensure_catalog(&folder));
    }
    Ok(catalog)
}

/// The listings of the projects' folders, for file mentions (ADR 0052).
#[derive(Default)]
pub struct Files(Arc<ProjectFiles>);

/// The files of a project that match what was typed after `@` in the message box (ADR 0052): at
/// most 15, the best first, with paths relative to the project. The folder is listed on a
/// background thread, and again when its listing is more than 10 seconds old. Only the names of
/// files are read. A project that is not known has none.
///
/// # Errors
///
/// Returns an unexpected error when the listing could not run.
#[tauri::command]
#[specta::specta]
pub async fn find_files(
    project_id: String,
    query: String,
    sessions: State<'_, Sessions>,
    files: State<'_, Files>,
) -> Result<Vec<FileMatch>, AppError> {
    let Some(folder) = sessions
        .project(&project_id)
        .map(|project| std::path::PathBuf::from(project.path))
    else {
        return Ok(Vec::new());
    };
    let files = Arc::clone(&files.0);
    tauri::async_runtime::spawn_blocking(move || {
        files.matches(&folder, &query, std::time::Instant::now())
    })
    .await
    .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))
}

/// The Playground's folder, where Claude Code is started when no session needs it, such as to hear
/// what it can do or to ask for the usage limits.
pub fn playground_folder(sessions: &Sessions) -> Option<std::path::PathBuf> {
    sessions
        .project(arden_agents::playground::PLAYGROUND_ID)
        .map(|project| std::path::PathBuf::from(project.path))
}

/// Changes the model a session works with, none for the agent's own setting (ADR 0041). It applies
/// from the next message.
///
/// # Errors
///
/// Returns an error when there is no such session, it is archived, a reply is running, or the
/// change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn set_session_model(
    id: String,
    model: Option<Model>,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.set_model(&id, model.clone()).map_err(app_error)?;
    tracing::info!(session = %id, ?model, "the session's model changed");
    Ok(())
}

/// Changes how much a session's agent thinks, none for its own setting (ADR 0041). It applies from
/// the next message.
///
/// # Errors
///
/// Returns an error when there is no such session, it is archived, a reply is running, or the
/// change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn set_session_effort(
    id: String,
    effort: Option<Effort>,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.set_effort(&id, effort).map_err(app_error)?;
    tracing::info!(session = %id, ?effort, "the session's effort changed");
    Ok(())
}

/// Changes how far a session's agent may go without asking (ADR 0044), also while a reply runs: a
/// running Claude Code takes it at once, and says so through [`SessionChanged`].
///
/// # Errors
///
/// Returns an error when there is no such session, it is archived, Bypass permissions is chosen
/// while Settings does not allow it, or the change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn set_session_permission_mode(
    id: String,
    mode: PermissionMode,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.set_permission_mode(&id, mode).map_err(app_error)?;
    tracing::info!(session = %id, ?mode, "the session's permission mode changed");
    Ok(())
}

/// Tells the page that a session's permission mode changed outside its commands, such as when
/// Claude enters Plan by itself, or Claude Code refused a mode, with why (ADR 0044).
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SessionChanged {
    pub session_id: String,
    pub permission_mode: PermissionMode,
    /// What to tell the person, when the change is not the one they chose.
    pub notice: Option<AppError>,
}

/// Tells the page that a session was named by its agent from its first message (ADR 0050).
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SessionNamed {
    pub session_id: String,
    pub title: String,
}

/// Tells the page what the store tells about its sessions.
pub fn report_events_to(app: &tauri::AppHandle, sessions: &SessionStore) {
    use tauri_specta::Event;

    let page = app.clone();
    sessions.on_events(Arc::new(move |event| match event {
        SessionEvent::PermissionModeChanged {
            session_id,
            mode,
            refused,
        } => {
            let _ = SessionChanged {
                session_id,
                permission_mode: mode,
                notice: refused.map(|reason| {
                    AppError::new(ErrorCode::PermissionModeRefused).with_details(reason)
                }),
            }
            .emit(&page);
        }
        SessionEvent::Named { session_id, title } => {
            let _ = SessionNamed { session_id, title }.emit(&page);
        }
        SessionEvent::TurnStarted {
            session_id,
            turn,
            updated_at,
        } => {
            let _ = TurnStartedByItself {
                session_id,
                turn,
                updated_at,
            }
            .emit(&page);
        }
        SessionEvent::TurnChanged {
            session_id,
            agent,
            event,
        } => {
            if let Some(body) = waiting_notice(agent, &event) {
                crate::notifications::notify_when_away(&page, arden_core::APP_NAME, &body);
            }
            let _ = TurnChangedByItself { session_id, event }.emit(&page);
        }
        SessionEvent::ReplyNotSaved { session_id, error } => {
            let error = app_error(error);
            tracing::error!(
                code = error.code.as_str(),
                details = error.details.as_deref().unwrap_or_default(),
                session = %session_id,
                "a turn the agent started by itself could not be saved"
            );
            let _ = ReplyNotSaved { notice: error }.emit(&page);
        }
        SessionEvent::BackgroundWorkChanged { session_id, work } => {
            let _ = BackgroundWorkChanged { session_id, work }.emit(&page);
        }
    }));
}

/// Tells the page that a session's agent started a turn by itself, when background work finished
/// (ADR 0077): the turn, which the session now ends with, and when the session was last used,
/// which is then. Only the turn, so that a long session is not sent whole (#334). Its events follow
/// as [`TurnChangedByItself`].
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct TurnStartedByItself {
    pub session_id: String,
    pub turn: Turn,
    pub updated_at: String,
}

/// Tells the page that a session's background work changed: what runs, and what ended (ADR 0077).
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundWorkChanged {
    pub session_id: String,
    pub work: BackgroundWork,
}

/// An event of a turn a session's agent started by itself, as a reply's come to whoever sent the
/// message.
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct TurnChangedByItself {
    pub session_id: String,
    pub event: TurnEvent,
}

/// Lets Bypass permissions be chosen while Settings → Agents allows it (ADR 0044), from now on.
pub fn follow_bypass_setting(settings: &SettingsService, sessions: &Sessions) {
    let allowed = settings.get().agents.allow_bypass_permissions;
    sessions.allow_bypass_permissions(allowed);
    let sessions = Arc::clone(sessions);
    let was_allowed = AtomicBool::new(allowed);
    settings.subscribe(move |settings, _| {
        let allowed = settings.agents.allow_bypass_permissions;
        // Only a change of this setting is acted on.
        if was_allowed.swap(allowed, Ordering::AcqRel) != allowed {
            sessions.allow_bypass_permissions(allowed);
        }
    });
}

/// Starts an empty session in a project, the Playground when none is given, as `start` says, or as
/// a new session there starts (ADR 0039, 0041 and 0044). Answers all of it, so the page opens it
/// with nothing left to read.
///
/// # Errors
///
/// Returns an error when the project does not exist, Bypass permissions is asked for while Settings
/// does not allow it, or the session cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn create_session(
    project_id: Option<String>,
    start: Option<NewSession>,
    sessions: State<'_, Sessions>,
    detections: State<'_, crate::agents::Detections>,
) -> Result<Session, AppError> {
    let project = project_id.as_deref().unwrap_or(PLAYGROUND_ID);
    let start =
        start.unwrap_or_else(|| sessions.new_session(project, None, detections.claude_installed()));
    let agent = start.agent;
    let made = sessions.create_session(project, start).map_err(app_error)?;
    tracing::info!(session = %made.id, ?agent, "session created");
    sessions.session(&made.id).map_err(app_error)
}

/// Changes the agent of a session that has had no message yet (ADR 0039).
///
/// # Errors
///
/// Returns an error when there is no such session, it is archived or has had a message, or the
/// change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn set_session_agent(
    id: String,
    agent: AgentKind,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.set_agent(&id, agent).map_err(app_error)?;
    tracing::info!(session = %id, ?agent, "the session's agent changed");
    Ok(())
}

/// Moves a session that has had no message yet to another project (ADR 0039).
///
/// # Errors
///
/// Returns an error when there is no such session or project, the session is archived or has had a
/// message, or the change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn set_session_project(
    id: String,
    project_id: String,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.set_project(&id, &project_id).map_err(app_error)?;
    tracing::info!(session = %id, project = %project_id, "the session's project changed");
    Ok(())
}

/// Asks the person for a folder with the system's dialog, and adds it as a project (ADR 0039). Nothing
/// when they cancel. A folder opened before is the same project.
///
/// # Errors
///
/// Returns an error when the project cannot be saved.
/// `ARD-APP-001` when the system's dialog failed.
#[tauri::command]
#[specta::specta]
pub async fn pick_folder(
    app: tauri::AppHandle,
    sessions: State<'_, Sessions>,
    saves: State<'_, crate::saves::Saves>,
) -> Result<Option<Project>, AppError> {
    let Some(folder) = crate::commands::choose_folder(&app).await? else {
        return Ok(None);
    };
    // Saving the project takes its turn after the changes sent before it (ADR 0101).
    let sessions = Arc::clone(&sessions);
    let project = saves
        .run(move || sessions.open_folder(&folder))
        .await?
        .map_err(app_error)?;
    tracing::info!(project = %project.id, "a folder was opened as a project");
    Ok(Some(project))
}

/// Starts an empty session linked to another one, in its project and with its agent (ADR 0036).
///
/// # Errors
///
/// Returns an error when there is no session to start from, or the new one cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn create_linked_session(
    from_id: String,
    sessions: State<'_, Sessions>,
) -> Result<SessionSummary, AppError> {
    let session = sessions
        .create_linked_session(&from_id)
        .map_err(app_error)?;
    tracing::info!(session = %session.id, from = %from_id, "linked session created");
    Ok(session)
}

/// Copies a Claude session into a new linked session with its turns so far, named `name`, else as
/// the original is (ADR 0076). Claude Code makes the copy of the conversation at the copy's first
/// message.
///
/// # Errors
///
/// Returns an error when there is no such session, it is not a Claude session, Claude has not
/// answered in it yet, a reply runs in it, or the copy cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn copy_session(
    from_id: String,
    name: Option<String>,
    sessions: State<'_, Sessions>,
) -> Result<SessionSummary, AppError> {
    let name = name
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty());
    let session = sessions
        .copy_session(&from_id, name.as_deref())
        .map_err(app_error)?;
    tracing::info!(session = %session.id, from = %from_id, "session copied");
    Ok(session)
}

/// How many turns the page is sent at a time: a long session comes by page (ADR 0101).
pub const TURN_PAGE: u32 = 50;

/// A session with its latest `turns` turns, and how many came before them (ADR 0101). The page
/// asks for at least [`TURN_PAGE`], and for as many as it has when it reads a session again.
///
/// # Errors
///
/// Returns an error when there is no such session, or its turns cannot be read.
#[tauri::command]
#[specta::specta]
pub fn get_session(
    id: String,
    turns: u32,
    sessions: State<'_, Sessions>,
) -> Result<Session, AppError> {
    let count = usize::try_from(turns.max(TURN_PAGE)).unwrap_or(usize::MAX);
    sessions.latest_turns(&id, count).map_err(app_error)
}

/// The [`TURN_PAGE`] turns of a session that came before the turn `before`, and how many came
/// before them (ADR 0101).
///
/// # Errors
///
/// Returns an error when there is no such session, or its turns cannot be read.
#[tauri::command]
#[specta::specta]
pub fn earlier_turns(
    session_id: String,
    before: String,
    sessions: State<'_, Sessions>,
) -> Result<TurnPage, AppError> {
    let count = usize::try_from(TURN_PAGE).unwrap_or(usize::MAX);
    sessions
        .earlier_turns(&session_id, &before, count)
        .map_err(app_error)
}

/// Saves a turn that cannot be read, as it is in the sessions file, to a file the person chooses,
/// to keep or report (ADR 0085, ADR 0101). Returns where, or nothing when the person cancelled.
///
/// # Errors
///
/// Returns an error when there is no such session or turn, it cannot be read from the sessions
/// file, the file chosen cannot be written, or the system's dialog failed.
#[tauri::command]
#[specta::specta]
pub async fn save_unreadable_turn(
    app: tauri::AppHandle,
    session_id: String,
    turn_id: String,
    sessions: State<'_, Sessions>,
) -> Result<Option<String>, AppError> {
    let Some(path) =
        crate::commands::choose_file(&app, crate::commands::FileKind::TurnToSave).await?
    else {
        return Ok(None);
    };
    let sessions = Arc::clone(&sessions);
    off_the_main_thread(move || {
        let saved = sessions
            .saved_turn(&session_id, &turn_id)
            .map_err(app_error)?;
        std::fs::write(&path, saved).map_err(|error| {
            AppError::new(ErrorCode::TurnNotSaved).with_details(error.to_string())
        })?;
        tracing::info!(session = %session_id, turn = %turn_id, "an unreadable turn was saved to a file");
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await?
}

/// Remembers that the page opened a session, to open it again at the next start (ADR 0036).
///
/// # Errors
///
/// Returns an error when there is no such session, or it cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn remember_open_session(id: String, sessions: State<'_, Sessions>) -> Result<(), AppError> {
    sessions.remember_open(&id).map_err(app_error)
}

/// Gives a session a name (ADR 0036).
///
/// # Errors
///
/// Returns an error when the name is empty or too long, there is no such session, or the name
/// cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn rename_session(
    id: String,
    name: String,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.rename(&id, &name).map_err(app_error)
}

/// Pins a session to the top of the sidebar, or unpins it (ADR 0036).
///
/// # Errors
///
/// Returns an error when there is no such session, or the change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn set_session_pinned(
    id: String,
    pinned: bool,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.set_pinned(&id, pinned).map_err(app_error)
}

/// Archives a session, or unarchives it (ADR 0036). Archiving stops a reply that is still running.
///
/// # Errors
///
/// Returns an error when there is no such session, or the change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn set_session_archived(
    id: String,
    archived: bool,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.set_archived(&id, archived).map_err(app_error)
}

/// Undoes archiving a session, from the notice that said it was archived (ADR 0094): it is back
/// where it was, pinned in its place if it was pinned.
///
/// # Errors
///
/// Returns an error when there is no such session, or the change cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn undo_archive_session(id: String, sessions: State<'_, Sessions>) -> Result<(), AppError> {
    sessions.undo_archive(&id).map_err(app_error)
}

/// Deletes a session for good, after the person confirmed it (ADR 0036). A reply that is still
/// running stops.
///
/// # Errors
///
/// Returns an error when there is no such session, or the file cannot be written.
#[tauri::command]
#[specta::specta]
pub fn delete_session(id: String, sessions: State<'_, Sessions>) -> Result<(), AppError> {
    sessions.delete(&id).map_err(app_error)?;
    tracing::info!(session = %id, "session deleted");
    Ok(())
}

/// Removes a folder project and deletes its sessions, archived ones too, ending their agents
/// (#72). Claude Code keeps its own copies of the conversations; the folder is not touched.
///
/// # Errors
///
/// Returns an error when there is no such project, for the Playground, or when the file cannot
/// be written, in which case nothing is removed.
#[tauri::command]
#[specta::specta]
pub fn remove_project(project_id: String, sessions: State<'_, Sessions>) -> Result<(), AppError> {
    let removed = sessions.remove_project(&project_id).map_err(app_error)?;
    tracing::info!(project = %project_id, sessions = removed.len(), "project removed");
    Ok(())
}

/// Remembers that the person trusts a project's folder, so Claude may work in it (ADR 0039).
///
/// # Errors
///
/// Returns an error when there is no such project, or the file cannot be written.
#[tauri::command]
#[specta::specta]
pub fn trust_project(project_id: String, sessions: State<'_, Sessions>) -> Result<(), AppError> {
    sessions.trust_project(&project_id).map_err(app_error)?;
    tracing::info!(project = %project_id, "project trusted");
    Ok(())
}

/// Stops the reply that is running in a session. The turn ends as stopped, and the reply's channel
/// is told.
///
/// # Errors
///
/// Returns an error when there is no such session.
#[tauri::command]
#[specta::specta]
pub fn stop_reply(session_id: String, sessions: State<'_, Sessions>) -> Result<(), AppError> {
    sessions.stop_turn(&session_id).map_err(app_error)
}

/// A session's background work, as its agent last told it (ADR 0077); later changes come as
/// [`BackgroundWorkChanged`].
///
/// # Errors
///
/// Returns an error when there is no such session.
#[tauri::command]
#[specta::specta]
pub fn background_work(
    session_id: String,
    sessions: State<'_, Sessions>,
) -> Result<BackgroundWork, AppError> {
    sessions.background_work(&session_id).map_err(app_error)
}

/// How many pieces of a session's background work run in its agent, which starting the agent again
/// would stop (ADR 0077), as `/restart` does. With `next_message`, only when the session's next
/// message would start it again, after a change of model, effort or Bypass permissions.
///
/// # Errors
///
/// Returns an error when there is no such session.
#[tauri::command]
#[specta::specta]
pub fn live_background_tasks(
    session_id: String,
    next_message: bool,
    sessions: State<'_, Sessions>,
) -> Result<u32, AppError> {
    let live = sessions
        .live_background_tasks(&session_id, next_message)
        .map_err(app_error)?;
    Ok(u32::try_from(live).unwrap_or(u32::MAX))
}

/// Asks a session's agent to stop one piece of its background work (ADR 0077), and answers once
/// the agent took the request. Its end comes as [`BackgroundWorkChanged`].
///
/// # Errors
///
/// Returns an error when there is no such session, or its agent could not be asked, refused, or
/// did not answer in time.
#[tauri::command]
#[specta::specta]
pub async fn stop_background_task(
    session_id: String,
    task_id: String,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    let sessions = Arc::clone(&sessions);
    off_the_main_thread(move || {
        sessions
            .stop_background_task(&session_id, &task_id)
            .map_err(app_error)?;
        tracing::info!(session = %session_id, "the person stopped a piece of background work");
        Ok(())
    })
    .await?
}

/// Asks a session's agent a side question (ADR 0075): answered from the conversation so far, with
/// no tools, and kept out of the session. Answers the question's number, for
/// [`stop_side_question`]. The answer streams through `on_event` from another thread; a side
/// question still being answered in the session stops. One the session can no longer take by the
/// time it is answered, deleted or archived since, fails there with what happened.
///
/// # Errors
///
/// Returns an error when there is no such session, it is archived, or there is nothing to ask
/// about in it yet.
#[tauri::command]
#[specta::specta]
pub fn ask_side_question(
    session_id: String,
    question: String,
    earlier: Vec<AnsweredSideQuestion>,
    on_event: Channel<SideAnswerEvent>,
    sessions: State<'_, Sessions>,
) -> Result<u32, AppError> {
    let number = sessions
        .begin_side_question(&session_id)
        .map_err(app_error)?;
    let store = Arc::clone(sessions.inner());
    thread::spawn(move || {
        let asked = store.answer_side_question(&session_id, number, &question, &earlier, |event| {
            on_event.send(event.clone()).is_ok()
        });
        if let Err(error) = asked {
            tracing::warn!(session = %session_id, ?error, "the side question was not asked");
            let _ = on_event.send(side_failed(&app_error(error)));
        }
        tracing::debug!(session = %session_id, "side question ended");
    });
    Ok(number)
}

/// A side question's failure, from the error that kept it from being asked.
fn side_failed(error: &AppError) -> SideAnswerEvent {
    SideAnswerEvent::Failed {
        message: error.details.clone().unwrap_or_default(),
        code: Some(error.code),
    }
}

/// Stops the side question `number` if a session's agent is still answering it (ADR 0075). A
/// newer one goes on.
///
/// # Errors
///
/// Never fails; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn stop_side_question(
    session_id: String,
    number: u32,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    sessions.stop_side_question(&session_id, number);
    Ok(())
}

/// Ends what the session's agent keeps running, so that the next message starts it again with any
/// update installed since (`/restart`, ADR 0072).
///
/// # Errors
///
/// Returns an error when there is no such session, it is archived, or a reply runs or waits for an
/// answer.
#[tauri::command]
#[specta::specta]
pub fn restart_agent(session_id: String, sessions: State<'_, Sessions>) -> Result<(), AppError> {
    sessions.restart_agent(&session_id).map_err(app_error)
}

/// The folder a person typed after `/add-dir` or `/cd`, as a project: a full path as it is, else
/// from the folder of the project the session is in, with `~` for the home folder (ADR 0074). A
/// folder opened before is the same project.
///
/// # Errors
///
/// Returns an error when there is no such project, the folder is not there or is a network folder,
/// or the project cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn resolve_folder(
    app: tauri::AppHandle,
    project_id: String,
    typed: String,
    sessions: State<'_, Sessions>,
) -> Result<Project, AppError> {
    use tauri::Manager;

    let project = sessions
        .project(&project_id)
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound))?;
    let home = app.path().home_dir().ok();
    let folder = arden_agents::folders::resolve(&typed, Path::new(&project.path), home.as_deref())
        .map_err(|problem| match problem {
            FolderProblem::NotFound => AppError::new(ErrorCode::FolderNotFound),
            FolderProblem::Network => AppError::new(ErrorCode::NetworkFolder),
        })?;
    sessions.open_folder(&folder).map_err(app_error)
}

/// Gives a Claude session a project's folder as an added folder (ADR 0074). Its Claude Code ends,
/// so the next message starts it with the folder. Answers whether it was added: a folder the
/// session has already, or its own project's, changes nothing.
///
/// # Errors
///
/// Returns an error when there is no such session or project, it is not a Claude session, it is
/// archived, a reply runs or waits for an answer, the folder is not trusted, or the change cannot
/// be saved.
#[tauri::command]
#[specta::specta]
pub fn add_folder(
    session_id: String,
    project_id: String,
    sessions: State<'_, Sessions>,
) -> Result<bool, AppError> {
    let added = sessions
        .add_folder(&session_id, &project_id)
        .map_err(folder_error)?;
    if added {
        tracing::info!(session = %session_id, project = %project_id, "a folder was added to the session");
    }
    Ok(added)
}

/// Moves a Claude session to another project, keeping its turns and its agent's conversation
/// (`/cd`, ADR 0074). Answers whether it moved: a session in that project already stays.
///
/// # Errors
///
/// As [`add_folder`].
#[tauri::command]
#[specta::specta]
pub fn move_to_folder(
    session_id: String,
    project_id: String,
    sessions: State<'_, Sessions>,
) -> Result<bool, AppError> {
    let moved = sessions
        .move_to_folder(&session_id, &project_id)
        .map_err(folder_error)?;
    if moved {
        tracing::info!(session = %session_id, project = %project_id, "the session moved to another project");
    }
    Ok(moved)
}

/// Takes an added folder, by its full path, away from a Claude session (ADR 0074). Answers whether
/// it was removed: a folder the session does not have changes nothing.
///
/// # Errors
///
/// As [`add_folder`], apart from those about the folder's project.
#[tauri::command]
#[specta::specta]
pub fn remove_folder(
    session_id: String,
    folder: String,
    sessions: State<'_, Sessions>,
) -> Result<bool, AppError> {
    let removed = sessions
        .remove_folder(&session_id, &folder)
        .map_err(folder_error)?;
    if removed {
        tracing::info!(session = %session_id, "an added folder was removed from the session");
    }
    Ok(removed)
}

/// An added folder of a session, and whether it is there now (ADR 0074).
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AddedFolder {
    /// Its full path.
    pub path: String,
    /// Whether it is there, so the agent can work in it.
    pub found: bool,
}

/// A session's added folders, in the order they were added, each saying whether it is there
/// (ADR 0074). Its turns are not read, and the folders are looked at away from the main thread, as
/// a drive that is gone can take a while to say so (#314).
///
/// # Errors
///
/// Returns an error when there is no such session.
#[tauri::command]
#[specta::specta]
pub async fn added_folders(
    session_id: String,
    sessions: State<'_, Sessions>,
) -> Result<Vec<AddedFolder>, AppError> {
    let folders = sessions.added_folders(&session_id).map_err(app_error)?;
    off_the_main_thread(move || {
        folders
            .into_iter()
            .map(|path| AddedFolder {
                found: Path::new(&path).is_dir(),
                path,
            })
            .collect()
    })
    .await
}

/// Answers an approval request that waits in a session's running turn (ADR 0039), once the agent
/// took the answer: away from the main thread, as that can take a while (#292).
///
/// # Errors
///
/// Returns an error when there is no such session, no such request waits for an answer, or the
/// answer did not reach the agent, so the request still waits.
#[tauri::command]
#[specta::specta]
pub async fn answer_approval(
    session_id: String,
    item_id: String,
    answer: Answer,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    let sessions = Arc::clone(&sessions);
    off_the_main_thread(move || sessions.answer(&session_id, &item_id, answer))
        .await?
        .map_err(app_error)
}

/// Hands the person's answers to questions that wait in a session's running turn (ADR 0039), once
/// the agent took them, as [`answer_approval`] does.
///
/// # Errors
///
/// Returns an error when there is no such session, no such questions wait for answers, or the
/// answers did not reach the agent, so the questions still wait.
#[tauri::command]
#[specta::specta]
pub async fn answer_questions(
    session_id: String,
    item_id: String,
    answers: Vec<QuestionAnswer>,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    let sessions = Arc::clone(&sessions);
    off_the_main_thread(move || sessions.answer_questions(&session_id, &item_id, answers))
        .await?
        .map_err(app_error)
}

/// Hands the person's answer to a plan that waits in a session's running turn (ADR 0044), with
/// what should change when they keep planning, once the agent took it, as [`answer_approval`]
/// does.
///
/// # Errors
///
/// Returns an error when there is no such session, no such plan waits for an answer, or the
/// answer did not reach the agent, so the plan still waits.
#[tauri::command]
#[specta::specta]
pub async fn answer_plan(
    session_id: String,
    item_id: String,
    answer: PlanAnswer,
    feedback: Option<String>,
    sessions: State<'_, Sessions>,
) -> Result<(), AppError> {
    let sessions = Arc::clone(&sessions);
    off_the_main_thread(move || {
        sessions
            .answer_plan(&session_id, &item_id, answer, feedback)
            .map_err(app_error)?;
        tracing::info!(session = %session_id, ?answer, "the plan was answered");
        Ok(())
    })
    .await?
}

/// What rewinding a Claude session to one of the person's messages would do (ADR 0071): the turns
/// that would go and whether they can, and the files with the lines added and removed, or why the
/// files cannot be rewound, from a dry run of the session's Claude Code. Nothing changes.
///
/// # Errors
///
/// Returns an error when there is no such session, it is archived, a reply runs or waits for an
/// answer, or the message cannot be rewound to: it is not a Claude session's, the session does not
/// hold it, or it was sent before Arden Code kept what a rewind needs.
#[tauri::command]
#[specta::specta]
pub async fn preview_rewind(
    session_id: String,
    turn_id: String,
    sessions: State<'_, Sessions>,
) -> Result<RewindPreview, AppError> {
    let sessions = Arc::clone(&sessions);
    tauri::async_runtime::spawn_blocking(move || sessions.preview_rewind(&session_id, &turn_id))
        .await
        .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))?
        .map_err(rewind_error)
}

/// Rewinds a Claude session to just before one of the person's messages (ADR 0071): its turns
/// since, the files Claude edited since, or both, as `scope` says. Answers the message's text, for
/// the message box.
///
/// # Errors
///
/// As [`preview_rewind`], and also when the turns are to be rewound and cannot be, when Claude
/// Code did not rewind the files (then nothing was rewound), and when the change cannot be saved.
#[tauri::command]
#[specta::specta]
pub async fn rewind_session(
    session_id: String,
    turn_id: String,
    scope: RewindScope,
    sessions: State<'_, Sessions>,
) -> Result<Rewound, AppError> {
    let sessions = Arc::clone(&sessions);
    tauri::async_runtime::spawn_blocking(move || sessions.rewind(&session_id, &turn_id, scope))
        .await
        .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))?
        .map_err(rewind_error)
}

/// What a notification says when an agent waits for the person's answer, if the event is a
/// request, questions or a plan that start waiting. The words come from the translation catalog.
fn waiting_notice(agent: AgentKind, event: &TurnEvent) -> Option<String> {
    let TurnEvent::ItemAdded { item, .. } = event else {
        return None;
    };
    let key = match item {
        Item::Approval {
            state: ApprovalState::Waiting,
            action,
            ..
        } => match action {
            ApprovalAction::RunCommand => "native.notifications.approval.runCommand",
            ApprovalAction::EditFile => "native.notifications.approval.editFile",
            ApprovalAction::CreateFile => "native.notifications.approval.createFile",
            ApprovalAction::OpenPage => "native.notifications.approval.openPage",
            ApprovalAction::SearchWeb => "native.notifications.approval.searchWeb",
            ApprovalAction::UseTool => "native.notifications.approval.useTool",
        },
        Item::Questions {
            state: QuestionState::Waiting,
            ..
        } => "native.notifications.question",
        Item::Plan {
            state: PlanState::Waiting,
            ..
        } => "native.notifications.plan",
        _ => return None,
    };
    let name = crate::catalog::text(
        match agent {
            AgentKind::Claude => "native.notifications.agents.claude",
            AgentKind::Demo => "native.notifications.agents.demo",
        },
        &[],
    );
    Some(crate::catalog::text(key, &[("agent", &name)]))
}

/// Makes a session with `count` finished turns, to test long conversations. Debug builds only.
///
/// # Errors
///
/// Returns an error when the Playground does not exist, or the session cannot be saved.
#[cfg(debug_assertions)]
#[tauri::command]
#[specta::specta]
pub fn debug_fill_session(
    count: u32,
    sessions: State<'_, Sessions>,
) -> Result<SessionSummary, AppError> {
    let session = sessions
        .create_session(PLAYGROUND_ID, AgentKind::Demo.into())
        .map_err(app_error)?;
    let replies = (1..=count)
        .map(|number| {
            (
                format!("Message number {number}"),
                vec![Item::Text {
                    id: format!("filled-{number}"),
                    text: format!(
                        "Reply number {number}. It is a short answer with **bold** text."
                    ),
                }],
            )
        })
        .collect();
    sessions
        .add_finished_turns(&session.id, replies)
        .map_err(app_error)?;
    Ok(session)
}

/// Tells the page that a reply could not be written to the sessions file (ADR 0035). The session
/// holds it until the app closes.
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct ReplyNotSaved {
    pub notice: AppError,
}

/// Sends a message. The session, with the new turn still running, is returned at once; the reply
/// streams through `on_event` from another thread. With an `instruction`, the agent is told that
/// in place of the message, which the turn keeps as typed, as for `/subtask` (ADR 0077).
///
/// # Errors
///
/// Returns an error when there is no such session, its agent is still answering, or the message
/// cannot be saved.
#[tauri::command]
#[specta::specta]
pub fn send_message(
    app: tauri::AppHandle,
    session_id: String,
    text: String,
    instruction: Option<String>,
    on_event: Channel<TurnEvent>,
    sessions: State<'_, Sessions>,
) -> Result<Session, AppError> {
    let turn = sessions.start_turn(&session_id, &text).map_err(app_error)?;
    let told = instruction.unwrap_or(text);
    // Taken before the reply starts, so the events that follow never overlap with it.
    let snapshot = sessions.session(&session_id).map_err(app_error)?;

    let store = Arc::clone(sessions.inner());
    let agent = snapshot.agent;
    let running = turn.clone();
    thread::spawn(move || {
        let saved = store.stream_reply_telling(&session_id, &running, &told, |event| {
            if let Some(body) = waiting_notice(agent, event) {
                crate::notifications::notify_when_away(&app, arden_core::APP_NAME, &body);
            }
            on_event.send(event.clone()).is_ok()
        });
        if let Err(error) = saved {
            use tauri_specta::Event;

            let error = app_error(error);
            tracing::error!(
                code = error.code.as_str(),
                details = error.details.as_deref().unwrap_or_default(),
                session = %session_id,
                turn = %running.id,
                "the reply could not be saved"
            );
            let _ = ReplyNotSaved { notice: error }.emit(&app);
        }
        tracing::debug!(session = %session_id, turn = %running.id, "reply ended");
    });
    Ok(snapshot)
}

/// Only an automatic restore yields to navigation while the page starts.
#[derive(Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(tag = "origin", rename_all = "camelCase")]
pub enum SessionOpen {
    Restore { id: String },
    Folder { id: String },
}

/// The session the page should open when it comes up, until it has asked for it: the session that
/// was open last time, or the one made for a folder the app was asked to open. The page may not be
/// there yet when the first launch is asked to open a folder.
#[derive(Default)]
pub struct PendingOpen(Mutex<Option<SessionOpen>>);

impl PendingOpen {
    /// The session to open at start: the one that was open last time, when the person asked for it
    /// to be restored. A folder opened from the terminal replaces it later.
    pub fn at_start(on_startup: OnStartup, sessions: &SessionStore) -> Self {
        let restored = match on_startup {
            OnStartup::Restore => sessions.last_open().map(|id| SessionOpen::Restore { id }),
            OnStartup::Fresh => None,
        };
        Self(Mutex::new(restored))
    }

    /// The session waiting for the page, taken: it is never handed over twice.
    fn take(&self) -> Option<SessionOpen> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take()
    }

    fn request_folder(&self, id: String) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(SessionOpen::Folder { id });
    }
}

/// Tells the page a session is waiting for it, such as the one made for a folder that was opened.
/// It carries no session: the page takes the waiting one with `take_pending_open`, the only way it
/// is handed over, so it is shown once however the event and the page's start cross.
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
pub struct SessionRequested;

/// Opens a folder as a project, starts a session in it as a new session there starts
/// (ADR 0039), and asks the page to show it.
pub fn open_folder(app: &tauri::AppHandle, folder: &std::path::Path) {
    use tauri::Manager;

    // A new session's agent is Claude Code when it is installed, so it waits for the first look
    // for it to settle: before, Claude Code would always seem missing.
    let (app, folder) = (app.clone(), folder.to_path_buf());
    app.clone()
        .state::<crate::agents::Detections>()
        .when_settled(move |claude_installed| {
            open_folder_with(&app, &folder, claude_installed);
        });
}

/// Opens a folder as a project, with a new session in it whose agent depends on whether Claude
/// Code is installed.
fn open_folder_with(app: &tauri::AppHandle, folder: &std::path::Path, claude_installed: bool) {
    use tauri::Manager;
    use tauri_specta::Event;

    let store = app.state::<Sessions>();
    let session = store.open_folder(folder).and_then(|project| {
        store.create_session(
            &project.id,
            store.new_session(&project.id, None, claude_installed),
        )
    });
    let session = match session {
        Ok(session) => session,
        Err(error) => {
            let error = app_error(error);
            tracing::error!(
                code = error.code.as_str(),
                details = error.details.as_deref().unwrap_or_default(),
                "a folder could not be opened as a project"
            );
            return;
        }
    };
    tracing::info!(project = %session.project_id, session = %session.id, "a folder was opened as a project");
    app.state::<PendingOpen>().request_folder(session.id);
    let _ = SessionRequested.emit(app);
}

/// The session the page should show: the one open last time, or one made for a folder that was
/// opened. Asking takes it: it is never returned twice, so a page that comes up later, after a
/// reload, does not open it again.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Tauri hands commands their state by value; every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn take_pending_open(pending: State<'_, PendingOpen>) -> Result<Option<SessionOpen>, AppError> {
    Ok(pending.take())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use arden_agents::demo::DemoDriver;
    use arden_agents::driver::Agents;
    use arden_agents::playground;

    use super::*;

    /// A store kept in memory, with its Playground in `folder`.
    fn store_in(folder: &str) -> SessionStore {
        let demo = Arc::new(DemoDriver::instant());
        SessionStore::new(
            vec![playground::describe(Path::new(folder))],
            Agents {
                demo: demo.clone(),
                claude: demo,
            },
        )
    }

    fn store_with_a_session_opened() -> (SessionStore, String) {
        let store = store_in(r"C:\Playground");
        let session = store
            .create_session(PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        store.remember_open(&session.id).expect("remembered");
        (store, session.id)
    }

    #[test]
    fn a_folder_change_while_a_reply_runs_says_the_folders_did_not_change() {
        assert_eq!(
            folder_error(StoreError::TurnRunning).code,
            ErrorCode::FoldersWhileReplying
        );
        assert_eq!(
            folder_error(StoreError::Archived).code,
            ErrorCode::SessionArchived
        );
    }

    #[test]
    fn an_answer_that_did_not_reach_the_agent_says_so_and_why() {
        let error = app_error(StoreError::NotDelivered("the pipe is closed".into()));

        assert_eq!(error.code, ErrorCode::AnswerNotDelivered);
        assert_eq!(error.details.as_deref(), Some("the pipe is closed"));
    }

    #[test]
    fn a_stop_the_agent_did_not_take_says_the_work_may_still_run_and_why() {
        let error = app_error(StoreError::NotStopped("No task found with ID: t1".into()));

        assert_eq!(error.code, ErrorCode::TaskNotStopped);
        assert_eq!(error.details.as_deref(), Some("No task found with ID: t1"));
    }

    #[test]
    fn a_rewind_that_cannot_be_done_says_why_with_its_own_codes() {
        let code = |error: StoreError| rewind_error(error).code;

        assert_eq!(
            code(StoreError::TurnRunning),
            ErrorCode::RewindWhileReplying
        );
        assert_eq!(code(StoreError::Archived), ErrorCode::SessionArchived);
        assert_eq!(
            code(StoreError::NotRewindable("no such turn".into())),
            ErrorCode::RewindUnavailable
        );
        assert_eq!(
            code(StoreError::FilesNotRewound(FilesRefusal::NoCheckpoint)),
            ErrorCode::FilesNotRewound
        );
        assert_eq!(
            code(StoreError::TurnsNotRewound("the disk is full".into())),
            ErrorCode::TurnsNotRewound
        );
        assert_eq!(
            code(StoreError::FilesRewindUnsettled),
            ErrorCode::FilesRewindUnsettled
        );
        let refused = rewind_error(StoreError::FilesNotRewound(FilesRefusal::Refused {
            reason: "rewindFiles: no turn received yet".into(),
        }));
        assert_eq!(refused.code, ErrorCode::FilesNotRewound);
        assert_eq!(
            refused.details.as_deref(),
            Some("rewindFiles: no turn received yet")
        );
        assert_eq!(
            code(StoreError::FilesNotRewound(FilesRefusal::Unreachable {
                code: ErrorCode::ClaudeNotInstalled,
                details: "claude was not found on PATH".into(),
            })),
            ErrorCode::ClaudeNotInstalled,
            "why Claude Code could not be asked"
        );
    }

    #[test]
    fn the_session_open_last_time_waits_for_the_page_when_it_is_to_be_restored() {
        let (store, id) = store_with_a_session_opened();

        let pending = PendingOpen::at_start(OnStartup::Restore, &store);

        assert_eq!(
            serde_json::to_value(pending.take()).expect("serialized request"),
            serde_json::json!({"origin": "restore", "id": id})
        );
        assert_eq!(pending.take(), None, "it is handed over once");
    }

    #[test]
    fn a_folder_replaces_the_restore_and_is_handed_over_once() {
        let (store, _) = store_with_a_session_opened();
        let pending = PendingOpen::at_start(OnStartup::Restore, &store);
        pending.request_folder("folder-session".into());
        assert_eq!(
            serde_json::to_value(pending.take()).expect("serialized request"),
            serde_json::json!({"origin": "folder", "id": "folder-session"})
        );
        assert_eq!(pending.take(), None);
    }

    fn approval(state: ApprovalState) -> TurnEvent {
        approval_to(ApprovalAction::RunCommand, state)
    }

    fn approval_to(action: ApprovalAction, state: ApprovalState) -> TurnEvent {
        TurnEvent::ItemAdded {
            turn_id: "t".to_owned(),
            item: Item::Approval {
                id: "t-approval-1".to_owned(),
                tool_call_id: None,
                action,
                subject: "npm test".to_owned(),
                detail: None,
                rule: None,
                folder: None,
                state,
            },
        }
    }

    #[test]
    fn questions_that_start_waiting_are_worth_a_notification() {
        let asking = TurnEvent::ItemAdded {
            turn_id: "t".to_owned(),
            item: Item::Questions {
                id: "t-questions-1".to_owned(),
                tool_call_id: None,
                questions: Vec::new(),
                answers: Vec::new(),
                state: QuestionState::Waiting,
            },
        };

        assert_eq!(
            waiting_notice(AgentKind::Claude, &asking).as_deref(),
            Some("Claude asks you a question.")
        );
    }

    #[test]
    fn a_plan_that_starts_waiting_is_worth_a_notification() {
        let asking = TurnEvent::ItemAdded {
            turn_id: "t".to_owned(),
            item: Item::Plan {
                id: "t-plan-1".to_owned(),
                tool_call_id: None,
                plan: Some("1. Fix it".to_owned()),
                feedback: None,
                state: PlanState::Waiting,
            },
        };

        assert_eq!(
            waiting_notice(AgentKind::Claude, &asking).as_deref(),
            Some("Claude has a plan.")
        );
    }

    #[test]
    fn a_request_that_starts_waiting_is_worth_a_notification() {
        assert_eq!(
            waiting_notice(AgentKind::Claude, &approval(ApprovalState::Waiting)).as_deref(),
            Some("Claude asks to run a command.")
        );
        assert_eq!(
            waiting_notice(AgentKind::Claude, &approval(ApprovalState::Allowed)),
            None,
            "an answered request needs no one"
        );
        assert_eq!(
            waiting_notice(
                AgentKind::Claude,
                &TurnEvent::Finished {
                    turn_id: "t".to_owned()
                }
            ),
            None
        );
    }

    #[test]
    fn each_request_says_what_it_asks_in_the_words_of_the_translation_catalog() {
        let said = |agent, action| {
            waiting_notice(agent, &approval_to(action, ApprovalState::Waiting)).unwrap_or_default()
        };

        assert_eq!(
            said(AgentKind::Demo, ApprovalAction::EditFile),
            "The Demo agent asks to edit a file."
        );
        for (action, words) in [
            (ApprovalAction::RunCommand, "Claude asks to run a command."),
            (ApprovalAction::EditFile, "Claude asks to edit a file."),
            (ApprovalAction::CreateFile, "Claude asks to create a file."),
            (ApprovalAction::OpenPage, "Claude asks to open a web page."),
            (ApprovalAction::SearchWeb, "Claude asks to search the web."),
            (ApprovalAction::UseTool, "Claude asks to use a tool."),
        ] {
            assert_eq!(said(AgentKind::Claude, action), words);
        }
    }

    #[test]
    fn nothing_waits_for_the_page_when_the_person_starts_fresh() {
        let (store, _) = store_with_a_session_opened();

        assert_eq!(PendingOpen::at_start(OnStartup::Fresh, &store).take(), None);
    }

    #[test]
    fn a_side_question_its_session_no_longer_takes_fails_with_what_happened() {
        assert_eq!(
            side_failed(&app_error(StoreError::Archived)),
            SideAnswerEvent::Failed {
                message: String::new(),
                code: Some(ErrorCode::SessionArchived),
            }
        );
    }
}
