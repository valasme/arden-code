//! Projects and sessions (ADR 0016), kept in a file between starts (ADR 0035). The store holds them
//! in memory while the app runs, and writes each change to the file.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;

use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::background::BackgroundWork;
use crate::database::{Database, DatabaseError, Fault, Order};
use crate::driver::{
    Agents, Answer, AnsweredSideQuestion, Control, FilesRewindRequest, Flow, PlanAnswer, Receipt,
    ReplyRequest, SessionChange, SideAnswerEvent, SideQuestionRequest,
};
use crate::model::{
    AgentKind, ApprovalState, Choices, Effort, FolderChange, Item, Model, NewSession,
    PermissionMode, PlanState, Project, ProjectKind, ProjectListing, QuestionAnswer, QuestionState,
    RewindIds, Session, SessionList, SessionSummary, Turn, TurnEvent, TurnOrigin, TurnPage,
    TurnStatus,
};
use crate::rewind::{
    self, FilesRefusal, FilesRewind, Landing, RewindPreview, RewindScope, Rewound, TurnsRefusal,
};

/// How many characters of the first message become the session's title.
const TITLE_LENGTH: usize = 60;

/// The most characters a name given to a session can have.
pub const NAME_LENGTH: usize = 100;

/// How long the person's answer may take to reach the agent before it is taken as lost (#292).
/// A reply hears it at once, even while its agent works.
const ANSWER_PATIENCE: std::time::Duration = std::time::Duration::from_secs(10);

/// Why the store could not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    UnknownProject,
    UnknownSession,
    /// The session has no such turn.
    UnknownTurn,
    /// The session's agent is still replying to the last message.
    TurnRunning,
    /// A name for a session is empty, or longer than [`NAME_LENGTH`].
    InvalidName,
    /// The session is archived: it takes no message, name or pin until it is unarchived.
    Archived,
    /// The session has had a message, so its agent and project cannot change (ADR 0039).
    NotEmpty,
    /// The approval request that was answered no longer waits for an answer.
    NotWaiting,
    /// Claude was asked to work in a project whose folder the person has not trusted (ADR 0039).
    NotTrusted,
    /// Bypass permissions was chosen while the setting that allows it is off (ADR 0044).
    BypassNotAllowed,
    /// Only a Claude session can have added folders or move to another project (ADR 0074).
    ClaudeOnly,
    /// A session was to be copied before Claude has answered a message in it (ADR 0076).
    NothingToCopy,
    /// A side question was asked where there is no Claude conversation to ask about: in another
    /// agent's session, or before Claude has answered a message (ADR 0075).
    NothingToAsk,
    /// The Playground was to be removed. It always stays, since a new session starts there.
    Playground,
    /// A session was to be rewound to a turn in a way it cannot be (ADR 0071): it is not a Claude
    /// session, it does not hold the turn, the turn did not keep what a rewind needs, or its turns
    /// cannot be rewound. Says why, for the logs.
    NotRewindable(String),
    /// Claude Code did not rewind the files, so nothing was rewound (ADR 0071).
    FilesNotRewound(FilesRefusal),
    /// Claude Code did not answer a rewind of the files in time, and was ended: some of the files
    /// may be back, so the turns stay (ADR 0071).
    FilesRewindUnsettled,
    /// Claude Code rewound the files, but the turns could not be cut back, as the change could not
    /// be written: the session keeps its turns (ADR 0071). Says why, for the logs.
    TurnsNotRewound(String),
    /// The change could not be written to the file, so it was not made. Says why, for the logs.
    NotSaved(String),
    /// What the file holds could not be read. Says why, for the logs.
    NotRead(String),
    /// The person's answer did not reach the agent, so the request still waits (#292). Says why,
    /// for the logs.
    NotDelivered(String),
    /// The agent was not asked to stop a piece of background work, refused, or did not answer in
    /// time, so it may still run (#328). Says why.
    NotStopped(String),
}

/// Marks a session as being rewound for as long as it lives, so it takes no message meanwhile.
struct RewindMark<'a> {
    store: &'a SessionStore,
    session_id: &'a str,
}

impl Drop for RewindMark<'_> {
    fn drop(&mut self) {
        self.store.lock().rewinding.remove(self.session_id);
    }
}

/// Marks a session whose agent is being ended for as long as it lives, so it takes no message
/// meanwhile: a reply that began then, perhaps set up differently, would be ended with it.
struct EndMark<'a> {
    store: &'a SessionStore,
    session_id: &'a str,
}

impl<'a> EndMark<'a> {
    /// Marks the session, under the lock the caller holds while it checks that the session may
    /// have its agent ended.
    fn new(store: &'a SessionStore, ending: &mut HashSet<String>, session_id: &'a str) -> Self {
        ending.insert(session_id.to_owned());
        Self { store, session_id }
    }
}

impl Drop for EndMark<'_> {
    fn drop(&mut self) {
        self.store.lock().ending.remove(self.session_id);
    }
}

fn not_saved(error: DatabaseError) -> StoreError {
    StoreError::NotSaved(error.message)
}

/// What went wrong with the file when the store was opened. The store works either way.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenProblem {
    /// SQLite found the file damaged. It was kept, with the files SQLite keeps beside it, in the
    /// folder `kept_as`, and the store started empty.
    SetAside { kept_as: PathBuf, reason: String },
    /// The file was made by a newer Arden Code. It was left as it is, and the sessions are kept in
    /// memory until the app closes.
    Newer { reason: String },
    /// The file could not be opened or written, so the sessions are kept in memory until the app
    /// closes.
    NotSaving { reason: String },
}

/// A store just opened, and what went wrong with its file, if anything.
pub struct Opened {
    pub store: SessionStore,
    pub problem: Option<OpenProblem>,
}

/// The current time in UTC, as `2026-09-30T14:05:09Z`. Times are stored this way and shown in
/// local time by the UI.
#[must_use]
pub fn now_utc() -> String {
    OffsetDateTime::now_utc()
        .replace_nanosecond(0)
        .ok()
        .and_then(|now| now.format(&Rfc3339).ok())
        .unwrap_or_default()
}

/// A name given to a session, trimmed of spaces at either end, as every way of naming one takes it.
///
/// # Errors
///
/// Returns [`StoreError::InvalidName`] when it is empty or longer than [`NAME_LENGTH`] characters.
fn checked_name(name: &str) -> Result<&str, StoreError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > NAME_LENGTH {
        return Err(StoreError::InvalidName);
    }
    Ok(name)
}

fn title_of(prompt: &str) -> Option<String> {
    let line = prompt.lines().find(|line| !line.trim().is_empty())?.trim();
    let mut characters = line.chars();
    let mut title: String = characters.by_ref().take(TITLE_LENGTH).collect();
    if characters.next().is_some() {
        title.push('…');
    }
    Some(title)
}

/// A session as the store holds it.
struct Entry {
    session: Session,
    /// Whether `session.turns` holds its turns: they are read from the file when it is first opened.
    loaded: bool,
    /// How many turns the file holds for it, for the list until its turns are read.
    saved_turns: usize,
    /// Where it stands in the lists.
    order: Order,
    /// The agent's own conversation, once the agent has answered in it (ADR 0039).
    conversation: Option<String>,
    /// The entry of that conversation to resume at, after a rewind of the turns, until the agent
    /// has answered there (ADR 0071).
    resume_at: Option<String>,
    /// Whether that conversation is the one of the session it was copied from, which the agent
    /// carries on in a copy of, until it has answered there (ADR 0076).
    copied: bool,
    /// Whether the person chose its name, which a name from its agent then leaves (ADR 0097).
    named: bool,
}

impl Entry {
    /// Whether its name is still the one its first message gave it, which its agent may replace
    /// (ADR 0050): the person has not chosen one, whatever its text.
    fn named_by_its_first_message(&self) -> bool {
        let given = self
            .session
            .turns
            .first()
            .and_then(|turn| title_of(&turn.prompt));
        !self.named && given.is_some() && self.session.title == given
    }

    /// The session without its turns: what the file keeps of it, apart from them. The turns are not
    /// copied, however many there are.
    fn header(&self) -> Session {
        let session = &self.session;
        Session {
            id: session.id.clone(),
            project_id: session.project_id.clone(),
            agent: session.agent,
            title: session.title.clone(),
            created_at: session.created_at.clone(),
            updated_at: session.updated_at.clone(),
            pinned: session.pinned,
            archived_at: session.archived_at.clone(),
            linked_from: session.linked_from.clone(),
            model: session.model.clone(),
            effort: session.effort,
            context_window: session.context_window.clone(),
            permission_mode: session.permission_mode,
            added_folders: session.added_folders.clone(),
            folder_changes: session.folder_changes.clone(),
            turns: Vec::new(),
            earlier_turns: 0,
        }
    }

    /// What the agent works with. An added folder that is not there is left out until it is back,
    /// as Claude Code would skip it (ADR 0074).
    fn choices(&self) -> Choices {
        Choices {
            model: self.session.model.clone(),
            effort: self.session.effort,
            added_folders: self
                .session
                .added_folders
                .iter()
                .map(PathBuf::from)
                .filter(|folder| folder.is_dir())
                .collect(),
        }
    }

    /// The agent conversation a reply carries on in: the session's own, else the one it was copied
    /// from (ADR 0076), with the entry to resume it at, if any.
    fn carried(&self) -> (Option<String>, Option<String>, bool) {
        (
            self.conversation.clone(),
            self.resume_at.clone(),
            self.copied,
        )
    }

    /// What a session passes on to one that follows it: all it has, except Bypass permissions
    /// (ADR 0044).
    fn passed_on(&self) -> NewSession {
        NewSession {
            agent: self.session.agent,
            model: self.session.model.clone(),
            effort: self.session.effort,
            permission_mode: self.session.permission_mode.inherited(),
        }
    }

    fn summary(&self) -> SessionSummary {
        let session = &self.session;
        SessionSummary {
            id: session.id.clone(),
            project_id: session.project_id.clone(),
            agent: session.agent,
            title: session.title.clone(),
            created_at: session.created_at.clone(),
            updated_at: session.updated_at.clone(),
            pinned: session.pinned,
            archived_at: session.archived_at.clone(),
            linked_from: session.linked_from.clone(),
            model: session.model.clone(),
            turns: u32::try_from(self.turn_count()).unwrap_or(u32::MAX),
        }
    }

    /// How many turns it has, read from the file or not.
    fn turn_count(&self) -> usize {
        if self.loaded {
            self.session.turns.len()
        } else {
            self.saved_turns
        }
    }

    /// Reads its turns from the file, the first time they are needed.
    fn load(&mut self, database: &Database) -> Result<(), StoreError> {
        if !self.loaded {
            self.session.turns = database
                .turns(&self.session.id)
                .map_err(|error| StoreError::NotRead(error.message))?;
            self.loaded = true;
        }
        Ok(())
    }
}

/// Asks for a reply still running in a session to stop. Its driver hears it at once, and its next
/// event, if it sends one, is not recorded.
fn stop_running(
    session: &Session,
    stopping: &mut HashSet<String>,
    controls: &HashMap<String, Sender<Control>>,
) {
    for turn in &session.turns {
        if turn.status == TurnStatus::Running {
            stop(&turn.id, stopping, controls);
        }
    }
}

/// Asks for the reply to a turn to stop.
fn stop(
    turn_id: &str,
    stopping: &mut HashSet<String>,
    controls: &HashMap<String, Sender<Control>>,
) {
    stopping.insert(turn_id.to_owned());
    if let Some(driver) = controls.get(turn_id) {
        // A driver that has already ended no longer listens; nothing is lost.
        let _ = driver.send(Control::Stop);
    }
}

/// Whether a reply is settled before it began, and how: `Some(true)` when it is to end as stopped,
/// as it was stopped or its session archived; `Some(false)` when its turn already ended or is gone;
/// `None` when it is to begin.
fn settled_before_it_began(
    entry: Option<&Entry>,
    stopping: &HashSet<String>,
    turn_id: &str,
) -> Option<bool> {
    let entry = entry?;
    let status = entry
        .session
        .turns
        .iter()
        .find(|known| known.id == turn_id)
        .map(|known| known.status);
    if status != Some(TurnStatus::Running) {
        return Some(false);
    }
    (entry.session.archived_at.is_some() || stopping.contains(turn_id)).then_some(true)
}

fn find<'a>(sessions: &'a mut [Entry], id: &str) -> Result<&'a mut Entry, StoreError> {
    sessions
        .iter_mut()
        .find(|entry| entry.session.id == id)
        .ok_or(StoreError::UnknownSession)
}

/// The Claude conversation a side question about a session is answered from (ADR 0075): none in
/// another agent's session, or before Claude has answered in it.
fn side_conversation(entry: &Entry) -> Result<String, StoreError> {
    match (entry.session.agent, &entry.conversation) {
        (AgentKind::Claude, Some(conversation)) => Ok(conversation.clone()),
        _ => Err(StoreError::NothingToAsk),
    }
}

/// Notes a change to a session's folders for its next reply to say (ADR 0074). A folder removed
/// after it was added since the last message, or added again after it was removed, goes unsaid;
/// of two moves, only where the session went last is said.
fn note(changes: &mut Vec<FolderChange>, change: FolderChange) {
    let undone = match &change {
        FolderChange::Added { folder } => FolderChange::Removed {
            folder: folder.clone(),
        },
        FolderChange::Removed { folder } => FolderChange::Added {
            folder: folder.clone(),
        },
        FolderChange::Moved { .. } => {
            changes.retain(|noted| !matches!(noted, FolderChange::Moved { .. }));
            changes.push(change);
            return;
        }
        FolderChange::NotFound { .. } => {
            changes.push(change);
            return;
        }
    };
    if let Some(at) = changes.iter().position(|noted| *noted == undone) {
        changes.remove(at);
    } else {
        changes.push(change);
    }
}

/// The items that open a reply to say how the session's folders changed since the last message,
/// and which added folders are not there (ADR 0074).
fn folder_items(turn_id: &str, session: &Session) -> Vec<Item> {
    let missing = session
        .added_folders
        .iter()
        .filter(|folder| !Path::new(folder).is_dir())
        .map(|folder| FolderChange::NotFound {
            folder: folder.clone(),
        });
    session
        .folder_changes
        .iter()
        .cloned()
        .chain(missing)
        .enumerate()
        .map(|(number, change)| Item::Folders {
            id: format!("{turn_id}-folders-{}", number + 1),
            change,
        })
        .collect()
}

/// The project of that id, once the person trusts its folder (ADR 0074).
fn trusted<'a>(projects: &'a [Project], id: &str) -> Result<&'a Project, StoreError> {
    let project = projects
        .iter()
        .find(|project| project.id == id)
        .ok_or(StoreError::UnknownProject)?;
    if project.trusted {
        Ok(project)
    } else {
        Err(StoreError::NotTrusted)
    }
}

/// The session a new one is started from, and what it passes on besides what a new session
/// starts with: its added folders (ADR 0074).
struct Link {
    from: String,
    added_folders: Vec<String>,
}

/// Whether a session's folders may change now: only a Claude session's, not archived, with no
/// reply running or waiting for an answer, and not being rewound (ADR 0074).
fn at_rest(session: &Session, rewinding: &HashSet<String>) -> Result<(), StoreError> {
    if session.agent != AgentKind::Claude {
        return Err(StoreError::ClaudeOnly);
    }
    if session.archived_at.is_some() {
        return Err(StoreError::Archived);
    }
    // A rewind uses the session's Claude Code until it is done (ADR 0071).
    if rewinding.contains(&session.id)
        || session
            .turns
            .iter()
            .any(|turn| turn.status == TurnStatus::Running)
    {
        return Err(StoreError::TurnRunning);
    }
    Ok(())
}

struct Inner {
    projects: Vec<Project>,
    sessions: Vec<Entry>,
    /// The last number given to an id or an order. Kept in the file, so no number is used twice.
    last_id: u64,
    /// The turns whose reply the person has asked to stop, until their driver has noticed.
    stopping: HashSet<String>,
    /// How to reach the driver of each reply that is running, by its turn.
    controls: HashMap<String, Sender<Control>>,
    /// The session that was opened last, to open again at the next start.
    last_open: Option<String>,
    /// Whether the person allows Bypass permissions, in Settings (ADR 0044). Off until they do.
    bypass_allowed: bool,
    /// The sessions being rewound, which take no message until the rewind is done (ADR 0071).
    rewinding: HashSet<String>,
    /// The sessions whose agent is being ended (`EndMark`).
    ending: HashSet<String>,
    /// The side question each session is answering, by its number: one at a time (ADR 0075).
    side_questions: HashMap<String, u32>,
    /// The last number given to a side question.
    side_asked: u32,
    /// Each session's background work, as its agent last told it (ADR 0077). Kept in memory only:
    /// it ends with the agent.
    background: HashMap<String, BackgroundWork>,
    /// The place in Pinned of each session archiving unpinned, for Undo to put back (ADR 0094).
    /// Kept in memory only: the notice that offers Undo does not outlast the app.
    archived_pins: HashMap<String, u64>,
    /// Whether agents worked when the listener was last told (`Shared::tell_working`).
    working: bool,
    database: Database,
}

/// What a rewind to one of a session's turns works with, read as it begins (ADR 0071).
struct RewindTarget {
    /// The turn's message.
    prompt: String,
    /// The agent's id for it.
    message_id: String,
    /// The turn and every later one.
    turn_ids: Vec<String>,
    /// Where a rewind of the turns takes the agent conversation, or why it cannot.
    landing: Result<Landing, TurnsRefusal>,
    /// What starting the session's agent needs, as for a reply.
    folder: PathBuf,
    conversation: Option<String>,
    resume_at: Option<String>,
    copied: bool,
    choices: Choices,
    permission_mode: PermissionMode,
}

impl Inner {
    /// Whether an agent works in any session: see [`SessionStore::working`].
    fn working(&self) -> bool {
        self.background.values().any(BackgroundWork::working)
            || self
                .sessions
                .iter()
                .any(|entry| entry.session.turns.iter().any(Turn::working))
    }

    fn next_number(&mut self) -> u64 {
        self.last_id += 1;
        self.last_id
    }

    fn next_id(&mut self, kind: &str) -> String {
        format!("{kind}-{}", self.next_number())
    }

    /// The place in its list of a session that is to be pinned or archived (`wanted`), or not: the
    /// place it has already, or a new one at the end.
    fn place(&mut self, wanted: bool, known: Option<u64>) -> Option<u64> {
        match (wanted, known) {
            (true, Some(place)) => Some(place),
            (true, None) => Some(self.next_number()),
            (false, _) => None,
        }
    }

    /// The session the agent rule follows for a new session in a project (ADR 0039): that
    /// project's latest session, else the latest anywhere.
    fn latest_for(&self, project_id: &str) -> Option<&Entry> {
        let latest = |in_project: bool| {
            self.sessions
                .iter()
                .filter(|entry| !in_project || entry.session.project_id == project_id)
                .max_by_key(|entry| entry.order.used)
        };
        latest(true).or_else(|| latest(false))
    }

    /// What a new session in a project starts with: see [`SessionStore::new_session`].
    fn new_session(
        &self,
        project_id: &str,
        agent: Option<AgentKind>,
        claude_installed: bool,
    ) -> NewSession {
        let source = self.latest_for(project_id);
        let fallback = if claude_installed {
            AgentKind::Claude
        } else {
            AgentKind::Demo
        };
        let agent = agent
            .or_else(|| source.map(|entry| entry.session.agent))
            .unwrap_or(fallback);
        // The rest comes from that session only when it has the same agent (ADR 0041).
        source
            .filter(|entry| entry.session.agent == agent)
            .map_or_else(|| NewSession::from(agent), Entry::passed_on)
    }

    /// Saves a session's permission mode. Answers whether it changed.
    fn keep_permission_mode(
        &mut self,
        session_id: &str,
        mode: PermissionMode,
    ) -> Result<bool, StoreError> {
        let last_id = self.last_id;
        let entry = find(&mut self.sessions, session_id)?;
        if entry.session.permission_mode == mode {
            return Ok(false);
        }
        let mut header = entry.header();
        header.permission_mode = mode;
        self.database
            .save_session(&header, entry.order, last_id)
            .map_err(not_saved)?;
        entry.session.permission_mode = mode;
        Ok(true)
    }

    /// Keeps a session's background work, in memory (ADR 0077). Answers whether it changed.
    fn keep_background_work(
        &mut self,
        session_id: &str,
        work: &BackgroundWork,
    ) -> Result<bool, StoreError> {
        find(&mut self.sessions, session_id)?;
        let kept = self.background.get(session_id);
        if kept.unwrap_or(&BackgroundWork::default()) == work {
            return Ok(false);
        }
        if *work == BackgroundWork::default() {
            self.background.remove(session_id);
        } else {
            self.background.insert(session_id.to_owned(), work.clone());
        }
        Ok(true)
    }

    /// Opens a turn the session's agent started by itself, when background work finished, with the
    /// summary of each piece of it that finished (ADR 0077). It has no message, and is written at
    /// once, as a turn the person starts is; one that cannot be written is kept in memory all the
    /// same. Answers the session as it is then, with the turn last.
    fn open_by_itself(
        &mut self,
        session_id: &str,
        summaries: Vec<String>,
    ) -> Result<(AgentKind, Turn), StoreError> {
        let turn_id = self.next_id("turn");
        let last_id = self.last_id;
        let Self {
            sessions, database, ..
        } = self;
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        let turn = Turn {
            id: turn_id,
            prompt: String::new(),
            origin: TurnOrigin::BackgroundWork { summaries },
            started_at: now_utc(),
            status: TurnStatus::Running,
            items: Vec::new(),
            rewind: RewindIds::default(),
        };
        let mut header = entry.header();
        header.updated_at.clone_from(&turn.started_at);
        let position = entry.session.turns.len();
        if let Err(error) =
            database.save_session_and_turns(&header, entry.order, &[(position, &turn)], last_id)
        {
            tracing::warn!(session = %session_id, error = %error.message, "a turn the agent started by itself could not be written yet");
        }
        entry.session.updated_at = header.updated_at;
        entry.session.turns.push(turn.clone());
        Ok((entry.session.agent, turn))
    }

    /// Gives a session the name its agent suggested for its first message (ADR 0050), trimmed, but
    /// only while its name is still the one its first message gave it: a session the person named,
    /// before or after that message, keeps their name. Answers the name it took, if it took one.
    fn name_from_agent(
        &mut self,
        session_id: &str,
        name: &str,
    ) -> Result<Option<String>, StoreError> {
        let Ok(name) = checked_name(name) else {
            return Ok(None);
        };
        let last_id = self.last_id;
        let Self {
            sessions, database, ..
        } = self;
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        if entry.session.archived_at.is_some() || !entry.named_by_its_first_message() {
            return Ok(None);
        }
        let mut header = entry.header();
        header.title = Some(name.to_owned());
        database
            .save_session(&header, entry.order, last_id)
            .map_err(not_saved)?;
        entry.session.title = header.title;
        Ok(Some(name.to_owned()))
    }

    /// Starts an empty session in a project as `start` says, linked to the session it was started
    /// from, if any, whose added folders it has too (ADR 0074).
    fn create_session(
        &mut self,
        project_id: &str,
        start: NewSession,
        link: Option<Link>,
    ) -> Result<SessionSummary, StoreError> {
        let entry = self.new_entry(project_id, start, link)?;
        self.database
            .create_session(&entry.session, entry.order, self.last_id)
            .map_err(not_saved)?;
        let summary = entry.summary();
        self.sessions.push(entry);
        Ok(summary)
    }

    /// An empty session in a project as `start` says, linked to the session it was started from, if
    /// any, whose added folders it has too (ADR 0074). It has its ids, but is neither written nor
    /// listed yet.
    fn new_entry(
        &mut self,
        project_id: &str,
        start: NewSession,
        link: Option<Link>,
    ) -> Result<Entry, StoreError> {
        let (linked_from, added_folders) = link.map_or_else(Default::default, |link| {
            (Some(link.from), link.added_folders)
        });
        if !self.projects.iter().any(|project| project.id == project_id) {
            return Err(StoreError::UnknownProject);
        }
        if start.permission_mode == PermissionMode::BypassPermissions && !self.bypass_allowed {
            return Err(StoreError::BypassNotAllowed);
        }
        let NewSession {
            agent,
            model,
            effort,
            permission_mode,
        } = start;
        let now = now_utc();
        let entry = Entry {
            session: Session {
                id: self.next_id("session"),
                project_id: project_id.to_owned(),
                agent,
                title: None,
                created_at: now.clone(),
                updated_at: now,
                pinned: false,
                archived_at: None,
                linked_from,
                model,
                effort,
                context_window: None,
                permission_mode,
                added_folders,
                folder_changes: Vec::new(),
                turns: Vec::new(),
                earlier_turns: 0,
            },
            loaded: true,
            saved_turns: 0,
            order: Order {
                used: self.next_number(),
                pinned: None,
                archived: None,
            },
            conversation: None,
            resume_at: None,
            copied: false,
            named: false,
        };
        Ok(entry)
    }

    /// What a rewind of a session to one of its turns works with (ADR 0071), once it is sure the
    /// session can be rewound to that turn now.
    fn rewind_target(
        &mut self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<RewindTarget, StoreError> {
        let Self {
            sessions,
            database,
            projects,
            rewinding,
            ..
        } = self;
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        let session = &entry.session;
        if session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        // A turn waiting for the person's answer is running too.
        if rewinding.contains(session_id)
            || session
                .turns
                .iter()
                .any(|turn| turn.status == TurnStatus::Running)
        {
            return Err(StoreError::TurnRunning);
        }
        if session.agent != AgentKind::Claude {
            return Err(StoreError::NotRewindable(
                "only a Claude session can be rewound".into(),
            ));
        }
        // A turn a rewind dropped is not held any more, though Claude Code keeps its checkpoint.
        let Some(position) = session.turns.iter().position(|turn| turn.id == turn_id) else {
            return Err(StoreError::NotRewindable(
                "the session holds no such turn".into(),
            ));
        };
        let turn = &session.turns[position];
        let Some(message_id) = turn.rewind.message.clone() else {
            return Err(StoreError::NotRewindable(
                "the turn was sent before Arden Code kept what a rewind needs".into(),
            ));
        };
        let folder = projects
            .iter()
            .find(|project| project.id == session.project_id)
            .map(|project| PathBuf::from(&project.path))
            .unwrap_or_default();
        Ok(RewindTarget {
            prompt: turn.prompt.clone(),
            message_id,
            turn_ids: session.turns[position..]
                .iter()
                .map(|turn| turn.id.clone())
                .collect(),
            landing: rewind::landing(&session.turns, position, entry.conversation.as_deref()),
            folder,
            conversation: entry.conversation.clone(),
            resume_at: entry.resume_at.clone(),
            copied: entry.copied,
            choices: entry.choices(),
            permission_mode: session.permission_mode,
        })
    }

    /// Drops a turn of a session and every later one (ADR 0071), and keeps where the agent
    /// conversation goes on from: a new one, or the one it has, from an entry.
    fn cut_turns(
        &mut self,
        session_id: &str,
        turn_id: &str,
        landing: &Landing,
    ) -> Result<(), StoreError> {
        let last_id = self.last_id;
        let Self {
            sessions, database, ..
        } = self;
        let entry = find(sessions, session_id)?;
        let position = entry
            .session
            .turns
            .iter()
            .position(|turn| turn.id == turn_id)
            .ok_or_else(|| StoreError::NotRewindable("the turn is gone".into()))?;
        let (conversation, resume_at) = match landing {
            Landing::Fresh => (None, None),
            Landing::At(at) => (entry.conversation.clone(), Some(at.clone())),
        };
        let mut header = entry.header();
        // How full the context window was is from before the rewind; the next reply reports it.
        header.context_window = None;
        database
            .cut_turns(
                &header,
                entry.order,
                position,
                conversation.as_deref(),
                resume_at.as_deref(),
                last_id,
            )
            .map_err(not_saved)?;
        entry.session.turns.truncate(position);
        entry.session.context_window = None;
        entry.conversation = conversation;
        entry.resume_at = resume_at;
        Ok(())
    }
}

/// Moves a damaged file out of the way, with the files SQLite keeps beside it, into a folder of
/// their own that is kept for the person. Answers where they went.
fn set_aside(file: &Path, now: OffsetDateTime) -> std::io::Result<PathBuf> {
    let stamp = format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    );
    let folder = file.parent().unwrap_or_else(|| Path::new("."));
    let mut target = folder.join(format!("sessions.invalid-{stamp}"));
    let mut attempt = 2;
    while target.exists() {
        target = folder.join(format!("sessions.invalid-{stamp}-{attempt}"));
        attempt += 1;
    }
    move_together(file, &target)?;
    Ok(target)
}

/// The file and the files SQLite keeps beside it: its log of changes and that log's index. They
/// belong together: the file without its log can lose changes, and a log beside another file is
/// wrong for it.
fn with_companions(file: &Path) -> Vec<PathBuf> {
    let mut files = vec![file.to_path_buf()];
    for companion in ["-wal", "-shm"] {
        let mut path = file.as_os_str().to_owned();
        path.push(companion);
        files.push(PathBuf::from(path));
    }
    files
}

/// Moves `file` and its companions into the folder `into`, all of them or none: what was moved is
/// put back when one cannot follow. When even that fails, the error says where each one is.
fn move_together(file: &Path, into: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(into)?;
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for from in with_companions(file) {
        if !from.exists() {
            continue;
        }
        let to = into.join(from.file_name().unwrap_or_default());
        if let Err(error) = std::fs::rename(&from, &to) {
            let stuck: Vec<String> = moved
                .iter()
                .rev()
                .filter_map(|(from, to)| {
                    std::fs::rename(to, from)
                        .err()
                        .map(|_| format!("{} is at {}", from.display(), to.display()))
                })
                .collect();
            let _ = std::fs::remove_dir(into);
            let place = if stuck.is_empty() {
                format!("everything was put back beside {}", file.display())
            } else {
                stuck.join("; ")
            };
            return Err(std::io::Error::new(
                error.kind(),
                format!("{} could not be moved ({error}); {place}", from.display()),
            ));
        }
        moved.push((from, to));
    }
    Ok(())
}

/// What the store tells about a session that changed other than by the person's own command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionEvent {
    /// The session's permission mode is now `mode` (ADR 0044): its agent changed it, or Bypass
    /// permissions was turned off. When its agent refused the one chosen, `refused` holds the
    /// agent's own words and `mode` the one it kept.
    PermissionModeChanged {
        session_id: String,
        mode: PermissionMode,
        refused: Option<String>,
    },
    /// The session's agent named it from its first message (ADR 0050).
    Named { session_id: String, title: String },
    /// The session's agent started a turn by itself, when background work finished (ADR 0077):
    /// `turn`, which the session now ends with, and when the session was last used, which is then.
    /// Its events follow as [`SessionEvent::TurnChanged`].
    TurnStarted {
        session_id: String,
        turn: Turn,
        updated_at: String,
    },
    /// An event of a turn the session's agent started by itself, as a reply's go to whoever sent
    /// the message.
    TurnChanged {
        session_id: String,
        agent: AgentKind,
        event: TurnEvent,
    },
    /// A turn the session's agent started by itself could not be written when it ended. It is
    /// kept in memory all the same.
    ReplyNotSaved {
        session_id: String,
        error: StoreError,
    },
    /// The session's background work changed (ADR 0077).
    BackgroundWorkChanged {
        session_id: String,
        work: BackgroundWork,
    },
}

/// Hears what the store tells about its sessions, from whichever thread it happens on.
pub type SessionEventListener = Arc<dyn Fn(SessionEvent) + Send + Sync>;

/// Hears that agents started or stopped working, from whichever thread it happens on. It asks
/// [`SessionStore::working`] which: two changes at once can reach it in either order.
pub type WorkingListener = Arc<dyn Fn() + Send + Sync>;

/// What the store shares with its agents, which tell it about sessions from their own threads.
struct Shared {
    inner: Mutex<Inner>,
    listener: Mutex<Option<SessionEventListener>>,
    working_listener: Mutex<Option<WorkingListener>>,
    /// The driver of each agent, which the store hands each session's work to.
    agents: Agents,
    /// Called while a session's turns are read from the file, for a test to use the store then.
    #[cfg(test)]
    while_reading: Mutex<Option<Box<dyn Fn() + Send>>>,
}

impl Shared {
    // A panic while the lock is held cannot leave the sessions half changed in a way that matters
    // more than losing the whole app to a poisoned lock.
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Tells the listener, if there is one, with no lock held.
    fn tell(&self, event: SessionEvent) {
        let listener = self
            .listener
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(listener) = listener {
            listener(event);
        }
    }

    /// Tells the listener for it, if there is one, when agents started or stopped working since it
    /// was last told, with no lock held. Called after each change that can make them.
    fn tell_working(&self) {
        {
            let mut inner = self.lock();
            let working = inner.working();
            if inner.working == working {
                return;
            }
            inner.working = working;
        }
        let listener = self
            .working_listener
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(listener) = listener {
            listener();
        }
    }

    /// Keeps what an agent says about a session, and tells the listener what changed.
    fn hear(self: &Arc<Self>, session_id: &str, change: SessionChange) {
        let event = match change {
            SessionChange::TurnStartedByItself { id, summaries } => {
                let opened = self.lock().open_by_itself(session_id, summaries);
                let (agent, turn) = match opened {
                    Ok(opened) => opened,
                    Err(error) => {
                        // No session shows it: its agent has nothing left to do for the session.
                        tracing::warn!(session = %session_id, ?error, "a turn the agent started by itself has no session to show it, so the agent is ended");
                        for agent in self.agents.all() {
                            agent.end(session_id);
                        }
                        return;
                    }
                };
                self.tell_working();
                // Told before any of its events.
                self.tell(SessionEvent::TurnStarted {
                    session_id: session_id.to_owned(),
                    turn: turn.clone(),
                    updated_at: turn.started_at.clone(),
                });
                let store = SessionStore {
                    shared: Arc::clone(self),
                };
                let session_id = session_id.to_owned();
                thread::spawn(move || store.stream_by_itself(&session_id, agent, &turn, &id));
                return;
            }
            SessionChange::Named(name) => match self.lock().name_from_agent(session_id, &name) {
                Ok(Some(title)) => SessionEvent::Named {
                    session_id: session_id.to_owned(),
                    title,
                },
                Ok(None) => return,
                Err(error) => {
                    tracing::warn!(session = %session_id, ?error, "the name the agent gave the session was not kept");
                    return;
                }
            },
            SessionChange::PermissionMode(mode) => {
                match self.lock().keep_permission_mode(session_id, mode) {
                    Ok(true) => SessionEvent::PermissionModeChanged {
                        session_id: session_id.to_owned(),
                        mode,
                        refused: None,
                    },
                    Ok(false) => return,
                    Err(error) => {
                        tracing::warn!(session = %session_id, ?error, "the permission mode the agent reported was not kept");
                        return;
                    }
                }
            }
            SessionChange::BackgroundWorkChanged(work) => {
                let kept = self.lock().keep_background_work(session_id, &work);
                // As it was, or the work of a session that is gone.
                if !matches!(kept, Ok(true)) {
                    return;
                }
                self.tell_working();
                SessionEvent::BackgroundWorkChanged {
                    session_id: session_id.to_owned(),
                    work,
                }
            }
            SessionChange::PermissionModeRefused { kept, reason } => {
                tracing::warn!(session = %session_id, %reason, "the agent refused the permission mode");
                if let Err(error) = self.lock().keep_permission_mode(session_id, kept) {
                    tracing::warn!(session = %session_id, ?error, "the permission mode the agent kept was not kept");
                    return;
                }
                SessionEvent::PermissionModeChanged {
                    session_id: session_id.to_owned(),
                    mode: kept,
                    refused: Some(reason),
                }
            }
        };
        self.tell(event);
    }
}

/// Every project and session the app knows, and the agents that work in the sessions.
///
/// The store calls an agent's driver only once a change is written and its lock is let go: a change
/// that cannot be written reaches no agent, and an agent that calls back into the store, or takes
/// its time, holds nothing up.
pub struct SessionStore {
    shared: Arc<Shared>,
}

impl SessionStore {
    /// A store with the given projects and no sessions, kept in memory only: nothing is saved.
    /// Each session's work goes to its agent's driver in `agents`.
    ///
    /// # Panics
    ///
    /// When SQLite cannot keep a database in memory, which only happens when memory runs out.
    #[must_use]
    pub fn new(projects: Vec<Project>, agents: Agents) -> Self {
        let mut database = Database::in_memory();
        for (position, project) in projects.iter().enumerate() {
            database
                .save_project(project, position, 0)
                .expect("a database in memory takes a project");
        }
        Self::with(database, projects, Vec::new(), 0, None, agents)
    }

    fn with(
        database: Database,
        projects: Vec<Project>,
        sessions: Vec<Entry>,
        last_id: u64,
        last_open: Option<String>,
        agents: Agents,
    ) -> Self {
        let shared = Arc::new(Shared {
            inner: Mutex::new(Inner {
                projects,
                sessions,
                last_id,
                stopping: HashSet::new(),
                controls: HashMap::new(),
                last_open,
                bypass_allowed: false,
                rewinding: HashSet::new(),
                ending: HashSet::new(),
                side_questions: HashMap::new(),
                side_asked: 0,
                background: HashMap::new(),
                archived_pins: HashMap::new(),
                working: false,
                database,
            }),
            listener: Mutex::new(None),
            working_listener: Mutex::new(None),
            agents,
            #[cfg(test)]
            while_reading: Mutex::new(None),
        });
        // An agent outliving the store tells nobody.
        for agent in shared.agents.all() {
            let shared: Weak<Shared> = Arc::downgrade(&shared);
            agent.on_session_changes(Arc::new(move |session_id: &str, change: SessionChange| {
                if let Some(shared) = shared.upgrade() {
                    shared.hear(session_id, change);
                }
            }));
        }
        Self { shared }
    }

    /// The driver of each agent.
    fn agents(&self) -> &Agents {
        &self.shared.agents
    }

    /// Has `listener` hear what the store tells about its sessions, in place of whoever heard it
    /// before.
    pub fn on_events(&self, listener: SessionEventListener) {
        *self
            .shared
            .listener
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(listener);
    }

    /// Whether an agent works, in any session: a reply runs and does not wait for the person, or a
    /// subagent, a workflow or an MCP call runs in the background (ADR 0111).
    #[must_use]
    pub fn working(&self) -> bool {
        self.lock().working()
    }

    /// Has `listener` hear each time agents start or stop working, in place of whoever heard it
    /// before.
    pub fn on_working_changed(&self, listener: WorkingListener) {
        *self
            .shared
            .working_listener
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(listener);
    }

    /// Opens the store kept in `file`, which is made when it is not there. The Playground is the
    /// built-in project, as it is described on this start. It never fails: a file that cannot be
    /// read is set aside and the store starts empty, and a file that cannot be opened at all leaves
    /// the store in memory.
    #[must_use]
    pub fn open(file: &Path, playground: &Project, agents: &Agents) -> Opened {
        Self::open_at(file, playground, OffsetDateTime::now_utc(), agents)
    }

    /// [`Self::open`] with the time given, so that tests can predict the name of a file set aside.
    #[must_use]
    pub fn open_at(
        file: &Path,
        playground: &Project,
        now: OffsetDateTime,
        agents: &Agents,
    ) -> Opened {
        let error = match Self::read(file, playground, agents.clone()) {
            Ok(store) => {
                return Opened {
                    store,
                    problem: None,
                };
            }
            Err(error) => error,
        };
        let in_memory = |problem: OpenProblem| Opened {
            store: Self::new(vec![playground.clone()], agents.clone()),
            problem: Some(problem),
        };
        let reason = error.message;
        // Only a file SQLite found damaged is set aside. One that is newer, in use, or out of
        // reach is left as it is, for the version that made it or for the next start.
        match error.fault {
            Fault::Damaged if file.is_file() => {}
            Fault::Newer => return in_memory(OpenProblem::Newer { reason }),
            _ => return in_memory(OpenProblem::NotSaving { reason }),
        }
        let kept_as = match set_aside(file, now) {
            Ok(kept_as) => kept_as,
            Err(error) => {
                return in_memory(OpenProblem::NotSaving {
                    reason: format!("{reason}; it could not be set aside: {error}"),
                });
            }
        };
        match Self::read(file, playground, agents.clone()) {
            Ok(store) => Opened {
                store,
                problem: Some(OpenProblem::SetAside { kept_as, reason }),
            },
            Err(error) => in_memory(OpenProblem::NotSaving {
                reason: error.message,
            }),
        }
    }

    fn read(file: &Path, playground: &Project, agents: Agents) -> Result<Self, DatabaseError> {
        let mut database = Database::open(file)?;
        let saved = database.load(playground)?;
        let mut projects = saved.projects;
        // The Playground is listed first, as it is described on this start.
        projects.retain(|project| project.id != playground.id);
        projects.insert(0, playground.clone());
        let sessions = saved
            .sessions
            .into_iter()
            .map(|saved| Entry {
                session: saved.session,
                loaded: false,
                saved_turns: saved.turns,
                order: saved.order,
                conversation: saved.conversation,
                resume_at: saved.resume_at,
                copied: saved.copied,
                named: saved.named,
            })
            .collect();
        Ok(Self::with(
            database,
            projects,
            sessions,
            saved.last_id,
            saved.last_open,
            agents,
        ))
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.shared.lock()
    }

    /// The sessions as the sidebar lists them: the pinned ones in the order they were pinned, then
    /// the projects, each with its other sessions, the most recently used first, and the archived
    /// ones apart, the last archived first.
    #[must_use]
    pub fn list(&self) -> SessionList {
        let inner = self.lock();
        let mut archived: Vec<&Entry> = inner
            .sessions
            .iter()
            .filter(|entry| entry.order.archived.is_some())
            .collect();
        archived.sort_by_key(|entry| std::cmp::Reverse(entry.order.archived));
        let mut pinned: Vec<&Entry> = inner
            .sessions
            .iter()
            .filter(|entry| entry.order.pinned.is_some())
            .collect();
        pinned.sort_by_key(|entry| entry.order.pinned);
        let mut sessions: Vec<&Entry> = inner
            .sessions
            .iter()
            .filter(|entry| entry.order.pinned.is_none() && entry.order.archived.is_none())
            .collect();
        sessions.sort_by_key(|entry| std::cmp::Reverse(entry.order.used));
        // Each session goes to its project's listing once, in the order of use.
        let mut by_project: HashMap<&str, Vec<SessionSummary>> = HashMap::new();
        for entry in sessions {
            by_project
                .entry(entry.session.project_id.as_str())
                .or_default()
                .push(entry.summary());
        }
        SessionList {
            archived: archived.iter().map(|entry| entry.summary()).collect(),
            pinned: pinned.iter().map(|entry| entry.summary()).collect(),
            projects: inner
                .projects
                .iter()
                .map(|project| ProjectListing {
                    project: project.clone(),
                    sessions: by_project.remove(project.id.as_str()).unwrap_or_default(),
                })
                .collect(),
        }
    }

    /// The project with this id, of either kind, as it is now: the one project, without the
    /// listing of every session.
    #[must_use]
    pub fn project(&self, project_id: &str) -> Option<Project> {
        self.lock()
            .projects
            .iter()
            .find(|project| project.id == project_id)
            .cloned()
    }

    /// Adds a folder as a project, and returns it. A folder that is a project already (the same
    /// path, whatever the case of its letters or a closing backslash) is returned as it is.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::NotSaved`] when the project cannot be written.
    pub fn open_folder(&self, folder: &Path) -> Result<Project, StoreError> {
        let path = folder.display().to_string();
        let same = |other: &str| {
            let plain = |text: &str| text.trim_end_matches(['\\', '/']).to_lowercase();
            plain(other) == plain(&path)
        };
        let mut inner = self.lock();
        if let Some(known) = inner.projects.iter().find(|project| same(&project.path)) {
            return Ok(known.clone());
        }
        let name = folder
            .file_name()
            .map_or_else(|| path.clone(), |name| name.to_string_lossy().into_owned());
        let project = Project {
            id: inner.next_id("folder"),
            kind: ProjectKind::Folder,
            name,
            path,
            trusted: false,
        };
        let (position, last_id) = (inner.projects.len(), inner.last_id);
        inner
            .database
            .save_project(&project, position, last_id)
            .map_err(not_saved)?;
        inner.projects.push(project.clone());
        Ok(project)
    }

    /// Remembers that the person trusts a project's folder, so Claude may work in it (ADR 0039).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownProject`] when there is no such project, and
    /// [`StoreError::NotSaved`] when it cannot be written.
    pub fn trust_project(&self, project_id: &str) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let project = inner
            .projects
            .iter_mut()
            .find(|project| project.id == project_id)
            .ok_or(StoreError::UnknownProject)?;
        if project.trusted {
            return Ok(());
        }
        project.trusted = true;
        inner
            .database
            .save_trust(project_id, last_id)
            .map_err(not_saved)
    }

    /// Removes a folder project and deletes all of its sessions, archived and pinned ones too, with
    /// their turns, overwritten in the file as deleting a session does (#72). Its trust goes with
    /// it: the same folder opened again is a new project. Replies running in its sessions stop at
    /// their driver's next event, their agents end, and links to its sessions from other projects
    /// are dropped.
    ///
    /// Returns the ids of the sessions it deleted.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownProject`] when there is no such project,
    /// [`StoreError::Playground`] for the Playground, and [`StoreError::NotSaved`] when the file
    /// cannot be written, in which case nothing is removed.
    pub fn remove_project(&self, project_id: &str) -> Result<Vec<String>, StoreError> {
        let mut inner = self.lock();
        let position = inner
            .projects
            .iter()
            .position(|project| project.id == project_id)
            .ok_or(StoreError::UnknownProject)?;
        if inner.projects[position].kind == ProjectKind::Playground {
            return Err(StoreError::Playground);
        }
        let removed: Vec<(String, AgentKind)> = inner
            .sessions
            .iter()
            .filter(|entry| entry.session.project_id == project_id)
            .map(|entry| (entry.session.id.clone(), entry.session.agent))
            .collect();
        let gone = |id: &String| removed.iter().any(|(removed, _)| removed == id);
        let forget = inner.last_open.as_ref().is_some_and(gone);
        let last_id = inner.last_id;
        inner
            .database
            .delete_project(project_id, position, forget, last_id)
            .map_err(not_saved)?;
        inner.projects.remove(position);
        let Inner {
            sessions,
            stopping,
            controls,
            background,
            side_questions,
            ..
        } = &mut *inner;
        sessions.retain(|entry| {
            let goes = entry.session.project_id == project_id;
            if goes {
                stop_running(&entry.session, stopping, controls);
                background.remove(&entry.session.id);
                side_questions.remove(&entry.session.id);
            }
            !goes
        });
        // The file drops the links to them by itself; the sessions in memory follow.
        for other in &mut inner.sessions {
            if other.session.linked_from.as_ref().is_some_and(gone) {
                other.session.linked_from = None;
            }
        }
        if forget {
            inner.last_open = None;
        }
        drop(inner);
        self.shared.tell_working();
        for (session_id, agent) in &removed {
            self.agents().of(*agent).end(session_id);
        }
        Ok(removed
            .into_iter()
            .map(|(session_id, _)| session_id)
            .collect())
    }

    /// Remembers that a session was opened, so that it can be opened again at the next start.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotSaved`] when it cannot be written.
    pub fn remember_open(&self, session_id: &str) -> Result<(), StoreError> {
        let mut inner = self.lock();
        find(&mut inner.sessions, session_id)?;
        let last_id = inner.last_id;
        inner
            .database
            .save_last_open(session_id, last_id)
            .map_err(not_saved)?;
        inner.last_open = Some(session_id.to_owned());
        Ok(())
    }

    /// The session that was opened last, if it is still there and not archived.
    #[must_use]
    pub fn last_open(&self) -> Option<String> {
        let inner = self.lock();
        inner.last_open.clone().filter(|id| {
            inner
                .sessions
                .iter()
                .any(|entry| &entry.session.id == id && entry.order.archived.is_none())
        })
    }

    /// Gives a session a name, trimmed of spaces at either end. A session that has a name keeps it
    /// when its first message is sent.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::InvalidName`] when the name is empty or longer than [`NAME_LENGTH`],
    /// [`StoreError::UnknownSession`] when there is no such session, [`StoreError::Archived`] when
    /// it is archived, and [`StoreError::NotSaved`] when the name cannot be written.
    pub fn rename(&self, session_id: &str, name: &str) -> Result<(), StoreError> {
        let name = checked_name(name)?;
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        let mut header = entry.header();
        header.title = Some(name.to_owned());
        database
            .save_name(&header, entry.order, last_id)
            .map_err(not_saved)?;
        entry.session.title = header.title;
        entry.named = true;
        Ok(())
    }

    /// Pins a session to the top of the sidebar, or unpins it (ADR 0036). Pinned sessions are
    /// listed in the order they were pinned; pinning a pinned session leaves it where it is.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, and [`StoreError::NotSaved`] when the change
    /// cannot be written.
    pub fn set_pinned(&self, session_id: &str, pinned: bool) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let entry = find(&mut inner.sessions, session_id)?;
        if pinned && entry.order.archived.is_some() {
            return Err(StoreError::Archived);
        }
        let known = entry.order.pinned;
        let pin = inner.place(pinned, known);
        let last_id = inner.last_id;
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        let mut header = entry.header();
        header.pinned = pin.is_some();
        let order = Order {
            pinned: pin,
            ..entry.order
        };
        database
            .save_session(&header, order, last_id)
            .map_err(not_saved)?;
        entry.session.pinned = header.pinned;
        entry.order = order;
        Ok(())
    }

    /// Archives a session, or unarchives it (ADR 0036). An archived session leaves the sidebar's
    /// lists for the archived ones, is no longer pinned, and takes no message, name or pin until it
    /// is unarchived; a reply that is still running stops at its driver's next event, and its agent
    /// ends until the session is used again (ADR 0039). Archiving an archived session leaves it
    /// where it is, with its date. Unarchived, a session that was pinned stays unpinned: only
    /// [`Self::undo_archive`] pins it again.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotSaved`] when the change cannot be written.
    pub fn set_archived(&self, session_id: &str, archived: bool) -> Result<(), StoreError> {
        self.archive(session_id, archived, false)
    }

    /// Undoes archiving a session, from the notice that said it was archived (ADR 0094): unarchived,
    /// it is back where it was, pinned in its place if archiving unpinned it.
    ///
    /// # Errors
    ///
    /// As [`Self::set_archived`].
    pub fn undo_archive(&self, session_id: &str) -> Result<(), StoreError> {
        self.archive(session_id, false, true)
    }

    /// Archives or unarchives a session; unarchiving pins it again in its place when `repin`.
    fn archive(&self, session_id: &str, archived: bool, repin: bool) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let known = find(&mut inner.sessions, session_id)?.order.archived;
        let place = inner.place(archived, known);
        let last_id = inner.last_id;
        let Inner {
            sessions,
            database,
            stopping,
            controls,
            ending,
            archived_pins,
            side_questions,
            ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        let mut header = entry.header();
        let pinned = if archived {
            None
        } else if repin {
            archived_pins.get(session_id).copied()
        } else {
            entry.order.pinned
        };
        header.pinned = pinned.is_some();
        if archived {
            if known.is_none() {
                header.archived_at = Some(now_utc());
            }
        } else {
            header.archived_at = None;
        }
        let order = Order {
            pinned,
            archived: place,
            ..entry.order
        };
        database
            .save_session(&header, order, last_id)
            .map_err(not_saved)?;
        if archived {
            if let Some(pin) = entry.order.pinned {
                archived_pins.insert(session_id.to_owned(), pin);
            }
        } else {
            archived_pins.remove(session_id);
        }
        entry.session.pinned = header.pinned;
        entry.session.archived_at = header.archived_at;
        entry.order = order;
        let agent = entry.session.agent;
        let _ending = archived.then(|| {
            stop_running(&entry.session, stopping, controls);
            // An archived session takes no side question, and the one it was answering stops.
            side_questions.remove(session_id);
            EndMark::new(self, ending, session_id)
        });
        drop(inner);
        // An archived session needs no agent running until it is used again (ADR 0039).
        if archived {
            self.agents().of(agent).end(session_id);
        }
        Ok(())
    }

    /// Ends what the session's agent keeps running, so that its next message starts it again,
    /// carrying on the conversation with an agent CLI updated since (`/restart`, ADR 0072).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, and [`StoreError::TurnRunning`] while a reply
    /// runs or waits for an answer, or the session is being rewound.
    pub fn restart_agent(&self, session_id: &str) -> Result<(), StoreError> {
        let (agent, _ending) = {
            let mut inner = self.lock();
            let Inner {
                sessions,
                rewinding,
                ending,
                ..
            } = &mut *inner;
            let session = &find(sessions, session_id)?.session;
            if session.archived_at.is_some() {
                return Err(StoreError::Archived);
            }
            // A rewind uses the session's Claude Code until it is done (ADR 0071).
            if rewinding.contains(session_id)
                || session
                    .turns
                    .iter()
                    .any(|turn| turn.status == TurnStatus::Running)
            {
                return Err(StoreError::TurnRunning);
            }
            (session.agent, EndMark::new(self, ending, session_id))
        };
        self.agents().of(agent).end(session_id);
        Ok(())
    }

    /// Changes a Claude session's folders while it is at rest (ADR 0074). `change` edits a copy of
    /// the session, the projects at hand, and answers whether it changed anything, and what to
    /// answer. What changed is saved, and the session's Claude Code ends, so the next message
    /// starts it as the session now is.
    fn change_folders<T>(
        &self,
        session_id: &str,
        change: impl FnOnce(&mut Session, &[Project]) -> Result<(bool, T), StoreError>,
    ) -> Result<T, StoreError> {
        let (answer, _ending) = {
            let mut inner = self.lock();
            let last_id = inner.last_id;
            let Inner {
                sessions,
                database,
                projects,
                rewinding,
                ending,
                ..
            } = &mut *inner;
            let entry = find(sessions, session_id)?;
            entry.load(database)?;
            at_rest(&entry.session, rewinding)?;
            let mut header = entry.header();
            let (changed, answer) = change(&mut header, projects)?;
            if !changed {
                return Ok(answer);
            }
            database
                .save_session(&header, entry.order, last_id)
                .map_err(not_saved)?;
            entry.session.project_id = header.project_id;
            entry.session.added_folders = header.added_folders;
            entry.session.folder_changes = header.folder_changes;
            (answer, EndMark::new(self, ending, session_id))
        };
        self.agents().of(AgentKind::Claude).end(session_id);
        Ok(answer)
    }

    /// Gives a Claude session a project's folder as an added folder, which Claude may also read and
    /// edit (ADR 0074). The session's Claude Code ends, so the next message starts it with the
    /// folder. A folder the session has already, or its own project's, changes nothing. Answers
    /// whether it was added.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] or [`StoreError::UnknownProject`] when there is no
    /// such session or project, [`StoreError::ClaudeOnly`] for another agent's session,
    /// [`StoreError::Archived`] when it is archived, [`StoreError::TurnRunning`] while a reply runs
    /// or waits for an answer, or the session is being rewound, [`StoreError::NotTrusted`] when
    /// the person has not trusted the folder, and [`StoreError::NotSaved`] when the change cannot
    /// be written.
    pub fn add_folder(&self, session_id: &str, project_id: &str) -> Result<bool, StoreError> {
        self.change_folders(session_id, |session, projects| {
            // Claude Code loads an added folder's skills, commands and plugins.
            let project = trusted(projects, project_id)?;
            if session.project_id == project.id || session.added_folders.contains(&project.path) {
                return Ok((false, false));
            }
            session.added_folders.push(project.path.clone());
            note(
                &mut session.folder_changes,
                FolderChange::Added {
                    folder: project.path.clone(),
                },
            );
            Ok((true, true))
        })
    }

    /// Moves a Claude session to another project, keeping its turns and its agent's conversation
    /// (`/cd`, ADR 0074). The session's Claude Code ends, so the next message starts it in the
    /// project's folder. Its added folders stay, apart from the new project's own. Answers whether
    /// it moved: a session in that project already stays as it is.
    ///
    /// # Errors
    ///
    /// As [`Self::add_folder`].
    pub fn move_to_folder(&self, session_id: &str, project_id: &str) -> Result<bool, StoreError> {
        self.change_folders(session_id, |session, projects| {
            // Claude Code runs the new folder's hooks, MCP servers and environment.
            let project = trusted(projects, project_id)?;
            if session.project_id == project.id {
                return Ok((false, false));
            }
            project.id.clone_into(&mut session.project_id);
            let joined = FolderChange::Added {
                folder: project.path.clone(),
            };
            session.added_folders.retain(|added| *added != project.path);
            session.folder_changes.retain(|change| *change != joined);
            note(
                &mut session.folder_changes,
                FolderChange::Moved {
                    project: project.name.clone(),
                },
            );
            Ok((true, true))
        })
    }

    /// Takes an added folder, by its full path, away from a Claude session (ADR 0074). The
    /// session's Claude Code ends, so the next message starts it without the folder. A folder the
    /// session does not have changes nothing. Answers whether it was removed.
    ///
    /// # Errors
    ///
    /// As [`Self::add_folder`], apart from those about the folder's project.
    pub fn remove_folder(&self, session_id: &str, folder: &str) -> Result<bool, StoreError> {
        self.change_folders(session_id, |session, _| {
            if !session.added_folders.iter().any(|added| added == folder) {
                return Ok((false, false));
            }
            session.added_folders.retain(|added| added != folder);
            note(
                &mut session.folder_changes,
                FolderChange::Removed {
                    folder: folder.to_owned(),
                },
            );
            Ok((true, true))
        })
    }

    /// Deletes a session for good (ADR 0036): from the list, and from the file, where its text is
    /// overwritten. A reply that is still running stops at its driver's next event, and its agent
    /// ends; the agent keeps its own conversation.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotSaved`] when the file cannot be written, in which case nothing is deleted.
    pub fn delete(&self, session_id: &str) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let position = inner
            .sessions
            .iter()
            .position(|entry| entry.session.id == session_id)
            .ok_or(StoreError::UnknownSession)?;
        let forget = inner.last_open.as_deref() == Some(session_id);
        let last_id = inner.last_id;
        inner
            .database
            .delete_session(session_id, forget, last_id)
            .map_err(not_saved)?;
        let entry = inner.sessions.remove(position);
        inner.background.remove(session_id);
        inner.archived_pins.remove(session_id);
        inner.side_questions.remove(session_id);
        let Inner {
            stopping, controls, ..
        } = &mut *inner;
        stop_running(&entry.session, stopping, controls);
        // The file drops the links to it by itself; the sessions in memory follow.
        for other in &mut inner.sessions {
            if other.session.linked_from.as_deref() == Some(session_id) {
                other.session.linked_from = None;
            }
        }
        if forget {
            inner.last_open = None;
        }
        drop(inner);
        self.shared.tell_working();
        self.agents().of(entry.session.agent).end(session_id);
        Ok(())
    }

    /// Starts an empty session in a project with the agent, model, effort and permission mode
    /// given, in one write: what [`Self::new_session`] says, with what the person chose instead.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownProject`] when there is no such project,
    /// [`StoreError::BypassNotAllowed`] for Bypass permissions while the setting that allows it is
    /// off, and [`StoreError::NotSaved`] when the session cannot be written. No session is made.
    pub fn create_session(
        &self,
        project_id: &str,
        start: NewSession,
    ) -> Result<SessionSummary, StoreError> {
        self.lock().create_session(project_id, start, None)
    }

    /// What a new session in a project starts with (ADR 0039). Its agent is the one given, else
    /// that of the project's latest session, else of the latest session anywhere, else Claude when
    /// Claude Code is installed, else the Demo agent. Its model, effort and permission mode are that
    /// session's when it has the same agent, else Default, Default and Manual (ADR 0041), and never
    /// Bypass permissions (ADR 0044).
    #[must_use]
    pub fn new_session(
        &self,
        project_id: &str,
        agent: Option<AgentKind>,
        claude_installed: bool,
    ) -> NewSession {
        self.lock().new_session(project_id, agent, claude_installed)
    }

    /// Changes the model of a session (ADR 0041), also after its first message. The agent takes it
    /// from the next message on.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, [`StoreError::TurnRunning`] while a reply
    /// runs, and [`StoreError::NotSaved`] when the change cannot be written.
    // Taken by value like the effort, which the page sends; the change is made twice, so it is
    // cloned.
    #[allow(clippy::needless_pass_by_value)]
    pub fn set_model(&self, session_id: &str, model: Option<Model>) -> Result<(), StoreError> {
        self.set_choice(session_id, |session| session.model.clone_from(&model))
    }

    /// Changes the effort of a session, as [`Self::set_model`] changes its model.
    ///
    /// # Errors
    ///
    /// As [`Self::set_model`].
    pub fn set_effort(&self, session_id: &str, effort: Option<Effort>) -> Result<(), StoreError> {
        self.set_choice(session_id, |session| session.effort = effort)
    }

    /// Changes the permission mode of a session the person chose (ADR 0044). Unlike its model, it
    /// can change while a reply runs: a running agent takes it at once, and what becomes of it is
    /// told as a [`SessionEvent::PermissionModeChanged`].
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, [`StoreError::BypassNotAllowed`] for Bypass
    /// permissions while Settings does not allow it, and [`StoreError::NotSaved`] when the change
    /// cannot be written.
    pub fn set_permission_mode(
        &self,
        session_id: &str,
        mode: PermissionMode,
    ) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let entry = find(&mut inner.sessions, session_id)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        let agent = entry.session.agent;
        if mode == PermissionMode::BypassPermissions && !inner.bypass_allowed {
            return Err(StoreError::BypassNotAllowed);
        }
        inner.keep_permission_mode(session_id, mode)?;
        drop(inner);
        // A running agent takes it at once, and says what became of it.
        self.agents()
            .of(agent)
            .set_permission_mode(session_id, mode);
        Ok(())
    }

    /// Lets Bypass permissions be chosen, or not, as Settings says (ADR 0044), and has every agent
    /// start so that it can be chosen, or not. Turned off, every session in it goes to Manual at
    /// once, its running agent too, and is told as a [`SessionEvent::PermissionModeChanged`].
    pub fn allow_bypass_permissions(&self, allowed: bool) {
        let mut inner = self.lock();
        inner.bypass_allowed = allowed;
        let bypassed: Vec<(String, AgentKind)> = inner
            .sessions
            .iter()
            .filter(|entry| {
                !allowed && entry.session.permission_mode == PermissionMode::BypassPermissions
            })
            .map(|entry| (entry.session.id.clone(), entry.session.agent))
            .collect();
        let moved: Vec<(String, AgentKind)> = bypassed
            .into_iter()
            .filter(|(id, _)| match inner.keep_permission_mode(id, PermissionMode::Manual) {
                Ok(_) => true,
                Err(error) => {
                    tracing::warn!(session = %id, ?error, "a session in Bypass permissions could not be moved to Manual");
                    false
                }
            })
            .collect();
        drop(inner);
        for agent in self.agents().all() {
            agent.allow_bypass_permissions(allowed);
        }
        for (session_id, agent) in moved {
            self.agents()
                .of(agent)
                .set_permission_mode(&session_id, PermissionMode::Manual);
            tracing::info!(session = %session_id, "Bypass permissions was turned off, so the session is in Manual");
            self.shared.tell(SessionEvent::PermissionModeChanged {
                session_id,
                mode: PermissionMode::Manual,
                refused: None,
            });
        }
    }

    /// Changes what a session's agent works with, between messages (ADR 0041).
    fn set_choice(
        &self,
        session_id: &str,
        change: impl Fn(&mut Session),
    ) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        if entry
            .session
            .turns
            .iter()
            .any(|turn| turn.status == TurnStatus::Running)
        {
            return Err(StoreError::TurnRunning);
        }
        let mut header = entry.header();
        change(&mut header);
        database
            .save_session(&header, entry.order, last_id)
            .map_err(not_saved)?;
        change(&mut entry.session);
        Ok(())
    }

    /// Changes the agent of a session that has had no message yet (ADR 0039).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, [`StoreError::NotEmpty`] once it has had a
    /// message, and [`StoreError::NotSaved`] when the change cannot be written.
    pub fn set_agent(&self, session_id: &str, agent: AgentKind) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        if !entry.session.turns.is_empty() {
            return Err(StoreError::NotEmpty);
        }
        let mut header = entry.header();
        header.agent = agent;
        database
            .save_session(&header, entry.order, last_id)
            .map_err(not_saved)?;
        entry.session.agent = agent;
        Ok(())
    }

    /// Moves a session that has had no message yet to another project (ADR 0039).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] or [`StoreError::UnknownProject`] when there is no
    /// such session or project, [`StoreError::Archived`] when the session is archived,
    /// [`StoreError::NotEmpty`] once it has had a message, and [`StoreError::NotSaved`] when the
    /// change cannot be written.
    pub fn set_project(&self, session_id: &str, project_id: &str) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let Inner {
            sessions,
            database,
            projects,
            ..
        } = &mut *inner;
        if !projects.iter().any(|project| project.id == project_id) {
            return Err(StoreError::UnknownProject);
        }
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        if !entry.session.turns.is_empty() {
            return Err(StoreError::NotEmpty);
        }
        let mut header = entry.header();
        project_id.clone_into(&mut header.project_id);
        database
            .save_session(&header, entry.order, last_id)
            .map_err(not_saved)?;
        project_id.clone_into(&mut entry.session.project_id);
        Ok(())
    }

    /// Starts an empty session linked to another one (ADR 0036): in the same project, with the same
    /// agent, keeping a link back to it. Nothing is copied. An archived session can start one too.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no session to start from, and
    /// [`StoreError::NotSaved`] when the new session cannot be written.
    pub fn create_linked_session(&self, from: &str) -> Result<SessionSummary, StoreError> {
        let mut inner = self.lock();
        let original = find(&mut inner.sessions, from)?;
        let (project_id, start) = (original.session.project_id.clone(), original.passed_on());
        let link = Link {
            from: from.to_owned(),
            added_folders: original.session.added_folders.clone(),
        };
        inner.create_session(&project_id, start, Some(link))
    }

    /// Copies a session into a new linked session (ADR 0076): in the same project, with the same
    /// agent, added folders and choices, and a copy of its turns. The agent carries on in a copy of
    /// its conversation, made at the copy's first message and cut at the last answer Claude gave in
    /// it so far. The copy is named `name`, trimmed, else as the original is: the page gives the
    /// name it shows (ADR 0076).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no session to copy,
    /// [`StoreError::ClaudeOnly`] when it is not a Claude session, [`StoreError::NothingToCopy`]
    /// before Claude has answered in the conversation it carries on, [`StoreError::TurnRunning`]
    /// while a reply runs in it or it is being rewound, [`StoreError::InvalidName`] when `name` is
    /// empty or longer than [`NAME_LENGTH`], and [`StoreError::NotSaved`] when the copy cannot be
    /// written, which leaves nothing of it.
    pub fn copy_session(
        &self,
        from: &str,
        name: Option<&str>,
    ) -> Result<SessionSummary, StoreError> {
        let mut inner = self.lock();
        let Inner {
            sessions,
            database,
            rewinding,
            ..
        } = &mut *inner;
        let original = find(sessions, from)?;
        original.load(database)?;
        if original.session.agent != AgentKind::Claude {
            return Err(StoreError::ClaudeOnly);
        }
        if original.conversation.is_none() {
            return Err(StoreError::NothingToCopy);
        }
        // A reply or a rewind would leave the copy halfway through a turn.
        if rewinding.contains(from)
            || original
                .session
                .turns
                .iter()
                .any(|turn| turn.status == TurnStatus::Running)
        {
            return Err(StoreError::TurnRunning);
        }
        let (title, named) = match name {
            Some(name) => (Some(checked_name(name)?.to_owned()), true),
            None => (original.session.title.clone(), original.named),
        };
        // The copy stops where the original is: at the last answer Claude gave in the conversation
        // it carries on, whatever the original goes on to (ADR 0076).
        let Some(resume_at) = rewind::copy_point(&original.session.turns) else {
            return Err(StoreError::NothingToCopy);
        };
        let (project_id, start) = (original.session.project_id.clone(), original.passed_on());
        let link = Link {
            from: from.to_owned(),
            added_folders: original.session.added_folders.clone(),
        };
        let turns = original.session.turns.clone();
        let conversation = original.conversation.clone();
        // The copy is written whole, with its turns, before it is listed, so a copy that cannot be
        // written leaves nothing of it behind.
        let mut entry = inner.new_entry(&project_id, start, Some(link))?;
        entry.session.turns = turns
            .into_iter()
            .map(|turn| Turn {
                id: inner.next_id("turn"),
                ..turn
            })
            .collect();
        entry.session.title = title;
        entry.conversation = conversation;
        entry.resume_at = Some(resume_at);
        entry.copied = true;
        entry.named = named;
        let last_id = inner.last_id;
        inner
            .database
            .save_copy(
                &entry.session,
                entry.order,
                entry.conversation.as_deref(),
                entry.resume_at.as_deref(),
                entry.named,
                last_id,
            )
            .map_err(not_saved)?;
        let summary = entry.summary();
        inner.sessions.push(entry);
        Ok(summary)
    }

    /// A session with all of its turns.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotRead`] when its turns cannot be read from the file.
    pub fn session(&self, id: &str) -> Result<Session, StoreError> {
        self.read_turns(id)?;
        let mut inner = self.lock();
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, id)?;
        entry.load(database)?;
        Ok(entry.session.clone())
    }

    /// A session with only its latest `count` turns, and how many came before them, for the page
    /// (ADR 0101).
    ///
    /// # Errors
    ///
    /// As [`Self::session`].
    pub fn latest_turns(&self, id: &str, count: usize) -> Result<Session, StoreError> {
        self.read_turns(id)?;
        let mut inner = self.lock();
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, id)?;
        entry.load(database)?;
        let all = &entry.session.turns;
        let from = all.len().saturating_sub(count);
        let mut session = entry.header();
        session.turns = all[from..].to_vec();
        session.earlier_turns = u32::try_from(from).unwrap_or(u32::MAX);
        Ok(session)
    }

    /// The `count` turns of a session that came before the turn `before`, and how many came
    /// before them (ADR 0101). A turn the session no longer has has none before it.
    ///
    /// # Errors
    ///
    /// As [`Self::session`].
    pub fn earlier_turns(
        &self,
        id: &str,
        before: &str,
        count: usize,
    ) -> Result<TurnPage, StoreError> {
        self.read_turns(id)?;
        let mut inner = self.lock();
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, id)?;
        entry.load(database)?;
        let all = &entry.session.turns;
        let Some(end) = all.iter().position(|turn| turn.id == before) else {
            return Ok(TurnPage {
                turns: Vec::new(),
                earlier: 0,
            });
        };
        let from = end.saturating_sub(count);
        Ok(TurnPage {
            turns: all[from..end].to_vec(),
            earlier: u32::try_from(from).unwrap_or(u32::MAX),
        })
    }

    /// A turn of a session as it is in the file, every column as it was written, as JSON: for a
    /// turn that cannot be read, to keep or report (ADR 0085, ADR 0101).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::UnknownTurn`] when the file has no such turn of it, and
    /// [`StoreError::NotRead`] when it cannot be read.
    pub fn saved_turn(&self, session_id: &str, turn_id: &str) -> Result<String, StoreError> {
        let reader = {
            let mut inner = self.lock();
            find(&mut inner.sessions, session_id)?;
            inner.database.reader()
        };
        let read = match reader {
            Some(reader) => reader.saved_turn(session_id, turn_id),
            None => self.lock().database.saved_turn(session_id, turn_id),
        };
        read.map_err(|error| StoreError::NotRead(error.message))?
            .ok_or(StoreError::UnknownTurn)
    }

    /// Reads a session's turns from the file the first time it is opened, without holding the
    /// store's lock meanwhile (ADR 0101). A change that read them first, under the lock, keeps
    /// what it read. A database in memory is read under the lock, by the caller.
    fn read_turns(&self, id: &str) -> Result<(), StoreError> {
        let reader = {
            let mut inner = self.lock();
            let loaded = find(&mut inner.sessions, id)?.loaded;
            if loaded {
                return Ok(());
            }
            inner.database.reader()
        };
        let Some(reader) = reader else {
            return Ok(());
        };
        let turns = reader.turns(id);
        #[cfg(test)]
        if let Some(hook) = &*self.shared.while_reading.lock().expect("the hook") {
            hook();
        }
        let turns = turns.map_err(|error| StoreError::NotRead(error.message))?;
        let mut inner = self.lock();
        let entry = find(&mut inner.sessions, id)?;
        if !entry.loaded {
            entry.session.turns = turns;
            entry.loaded = true;
        }
        Ok(())
    }

    /// A session's added folders, in the order they were added (ADR 0074), without reading its
    /// turns.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session.
    pub fn added_folders(&self, id: &str) -> Result<Vec<String>, StoreError> {
        let mut inner = self.lock();
        Ok(find(&mut inner.sessions, id)?.session.added_folders.clone())
    }

    /// Adds the person's message to a session as a turn that is still running. The session takes
    /// its title from the first message, unless it has one, and becomes the most recently used.
    /// While the agent runs a turn it started by itself, the message waits for it (ADR 0077).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, [`StoreError::TurnRunning`] while the agent is
    /// still answering the last message or the session is being rewound, and
    /// [`StoreError::NotSaved`] when the message cannot be written.
    pub fn start_turn(&self, session_id: &str, prompt: &str) -> Result<Turn, StoreError> {
        let mut inner = self.lock();
        let turn_id = inner.next_id("turn");
        let used = inner.next_number();
        let last_id = inner.last_id;
        let Inner {
            sessions,
            database,
            projects,
            rewinding,
            ending,
            ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        // Claude Code runs a project's own hooks, MCP servers and environment (ADR 0039).
        let trusted = projects
            .iter()
            .any(|project| project.id == entry.session.project_id && project.trusted);
        if entry.session.agent == AgentKind::Claude && !trusted {
            return Err(StoreError::NotTrusted);
        }
        // A message sent while the agent runs a turn it started by itself waits for it, and gets
        // a turn of its own (ADR 0077).
        if rewinding.contains(session_id)
            || ending.contains(session_id)
            || entry.session.turns.iter().any(|turn| {
                turn.status == TurnStatus::Running && turn.origin == TurnOrigin::Message
            })
        {
            return Err(StoreError::TurnRunning);
        }
        let now = now_utc();
        let turn = Turn {
            items: folder_items(&turn_id, &entry.session),
            id: turn_id,
            prompt: prompt.to_owned(),
            origin: TurnOrigin::Message,
            started_at: now.clone(),
            status: TurnStatus::Running,
            rewind: RewindIds::default(),
        };
        let mut header = entry.header();
        if header.title.is_none() {
            header.title = title_of(prompt);
        }
        header.updated_at = now;
        header.folder_changes.clear();
        let position = entry.session.turns.len();
        database
            .save_session_and_turns(
                &header,
                Order {
                    used,
                    ..entry.order
                },
                &[(position, &turn)],
                last_id,
            )
            .map_err(not_saved)?;
        entry.session.title = header.title;
        entry.session.updated_at = header.updated_at;
        entry.session.folder_changes = header.folder_changes;
        entry.order.used = used;
        entry.session.turns.push(turn.clone());
        drop(inner);
        self.shared.tell_working();
        Ok(turn)
    }

    /// Records an event of a reply. Events for a session or turn that is gone are ignored. The turn
    /// is written when its reply ends.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::NotSaved`] when the turn that ended cannot be written. The event is
    /// recorded in memory all the same.
    pub fn apply(&self, session_id: &str, event: &TurnEvent) -> Result<(), StoreError> {
        let applied = self.record(session_id, event);
        // More text never changes it, and comes many times a second (#334).
        if !matches!(event, TurnEvent::TextDelta { .. }) {
            self.shared.tell_working();
        }
        applied
    }

    fn record(&self, session_id: &str, event: &TurnEvent) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let Ok(entry) = find(sessions, session_id) else {
            return Ok(());
        };
        // What the agent reported about the session itself is the session's to keep (ADR 0044),
        // while the turn it came with is still the session's: a late report from a turn rewound
        // away tells of a conversation that is not this one any more.
        if let TurnEvent::ContextWindowChanged {
            turn_id,
            context_window,
        } = event
        {
            if !entry.session.turns.iter().any(|turn| &turn.id == turn_id) {
                return Ok(());
            }
            entry.session.context_window = Some(context_window.clone());
            return database
                .save_session(&entry.header(), entry.order, last_id)
                .map_err(not_saved);
        }
        // A reply streams into the last turn, or one near it: it is looked for from the end, so a
        // long session is not gone through for each piece of a reply (#334).
        let Some(position) = entry
            .session
            .turns
            .iter()
            .rposition(|turn| turn.id == event.turn_id())
        else {
            return Ok(());
        };
        let turn = &mut entry.session.turns[position];
        turn.apply(event);
        // A reply is written when it ends, and also when the agent starts waiting for the person,
        // so that a request still waiting when Arden Code closes comes back with its turn (ADR 0039).
        let asks = matches!(event, TurnEvent::ItemAdded { item, .. } if item.waits_for_answer());
        if turn.status == TurnStatus::Running && !asks {
            return Ok(());
        }
        database
            .save_turn(session_id, position, turn, last_id)
            .map_err(not_saved)
    }

    /// Adds turns that are already over, each a message with its reply, in one write. The debug
    /// tools use it to make long sessions.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotSaved`] when the turns cannot be written.
    pub fn add_finished_turns(
        &self,
        session_id: &str,
        replies: Vec<(String, Vec<Item>)>,
    ) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let now = now_utc();
        let mut turns = Vec::with_capacity(replies.len());
        for (prompt, items) in replies {
            turns.push(Turn {
                id: inner.next_id("turn"),
                prompt,
                origin: TurnOrigin::Message,
                started_at: now.clone(),
                status: TurnStatus::Done,
                items,
                rewind: RewindIds::default(),
            });
        }
        let used = inner.next_number();
        let last_id = inner.last_id;
        let Inner {
            sessions, database, ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        entry.load(database)?;
        let mut header = entry.header();
        if header.title.is_none() {
            header.title = turns.first().and_then(|turn| title_of(&turn.prompt));
        }
        header.updated_at = now;
        let first = entry.session.turns.len();
        let placed: Vec<(usize, &Turn)> = turns
            .iter()
            .enumerate()
            .map(|(offset, turn)| (first + offset, turn))
            .collect();
        database
            .save_session_and_turns(
                &header,
                Order {
                    used,
                    ..entry.order
                },
                &placed,
                last_id,
            )
            .map_err(not_saved)?;
        entry.session.title = header.title;
        entry.session.updated_at = header.updated_at;
        entry.order.used = used;
        entry.session.turns.extend(turns);
        Ok(())
    }

    /// The session's background work, as its agent last told it (ADR 0077): none until it does.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session.
    pub fn background_work(&self, session_id: &str) -> Result<BackgroundWork, StoreError> {
        let mut inner = self.lock();
        find(&mut inner.sessions, session_id)?;
        Ok(inner
            .background
            .get(session_id)
            .cloned()
            .unwrap_or_default())
    }

    /// How many pieces of the session's background work run in its agent, which starting the agent
    /// again would stop (ADR 0077), as `/restart` does. With `next_message`, only when the
    /// session's next message would start it again: after a change of model or effort, or of
    /// Bypass permissions in an agent not started for it.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session.
    pub fn live_background_tasks(
        &self,
        session_id: &str,
        next_message: bool,
    ) -> Result<usize, StoreError> {
        let (agent, next) = {
            let mut inner = self.lock();
            let entry = find(&mut inner.sessions, session_id)?;
            let next = next_message.then(|| (entry.choices(), entry.session.permission_mode));
            (entry.session.agent, next)
        };
        let next = next.as_ref().map(|(choices, mode)| (choices, *mode));
        Ok(self
            .agents()
            .of(agent)
            .live_background_tasks(session_id, next))
    }

    /// Asks the session's agent to stop a piece of its background work, by the agent's id for it
    /// (ADR 0077), once the agent took the request. What becomes of the work is told as
    /// [`SessionEvent::BackgroundWorkChanged`].
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotStopped`] when its agent was not asked, refused, or did not answer in time.
    pub fn stop_background_task(&self, session_id: &str, task_id: &str) -> Result<(), StoreError> {
        let agent = find(&mut self.lock().sessions, session_id)?.session.agent;
        self.agents()
            .of(agent)
            .stop_task(session_id, task_id)
            .map_err(StoreError::NotStopped)
    }

    /// Asks for the reply that is running in a session to stop. The driver notices at its next
    /// event, and the turn then ends as stopped. Nothing happens when no reply is running.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session.
    pub fn stop_turn(&self, session_id: &str) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let running = find(&mut inner.sessions, session_id)?
            .session
            .turns
            .iter()
            .find(|turn| turn.status == TurnStatus::Running)
            .map(|turn| turn.id.clone());
        if let Some(turn_id) = running {
            let Inner {
                stopping, controls, ..
            } = &mut *inner;
            stop(&turn_id, stopping, controls);
        }
        Ok(())
    }

    /// Answers an approval request of the reply that is running in a session: its driver hears
    /// it at once (ADR 0039). Allow and add folder first keeps the request's folder among the
    /// session's added folders (ADR 0078).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::NotWaiting`] when no running reply waits for an answer to that item, or it
    /// names no folder to add, [`StoreError::NotTrusted`] when the folder is not a trusted
    /// project, and [`StoreError::NotSaved`] when the folder cannot be kept.
    pub fn answer(
        &self,
        session_id: &str,
        item_id: &str,
        answer: Answer,
    ) -> Result<(), StoreError> {
        if answer == Answer::AllowAndAddFolder {
            self.keep_folder_of(session_id, item_id)?;
        }
        self.hand_to_driver(
            session_id,
            item_id,
            |item| {
                matches!(
                    item,
                    Item::Approval {
                        state: ApprovalState::Waiting,
                        ..
                    }
                )
            },
            |receipt| Control::Answer {
                item_id: item_id.to_owned(),
                answer,
                receipt,
            },
        )
    }

    /// Keeps the folder a waiting approval request names among the session's added folders, so
    /// every later start passes it (ADR 0078). Its Claude Code keeps running: the answer gives it
    /// the folder at once, so no reply says it was added.
    fn keep_folder_of(&self, session_id: &str, item_id: &str) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let Inner {
            sessions,
            database,
            projects,
            ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        let folder = entry
            .session
            .turns
            .iter()
            .filter(|turn| turn.status == TurnStatus::Running)
            .flat_map(|turn| &turn.items)
            .find_map(|item| match item {
                Item::Approval {
                    id,
                    folder: Some(folder),
                    state: ApprovalState::Waiting,
                    ..
                } if id == item_id => Some(folder.clone()),
                _ => None,
            })
            .ok_or(StoreError::NotWaiting)?;
        let project = projects
            .iter()
            .find(|project| Path::new(&project.path) == Path::new(&folder))
            .ok_or(StoreError::NotTrusted)?;
        // Claude Code loads an added folder's skills, commands and plugins at its next start.
        let project = trusted(projects, &project.id)?;
        let mut header = entry.header();
        if header.project_id == project.id || header.added_folders.contains(&project.path) {
            return Ok(());
        }
        header.added_folders.push(project.path.clone());
        database
            .save_session(&header, entry.order, last_id)
            .map_err(not_saved)?;
        entry.session.added_folders = header.added_folders;
        Ok(())
    }

    /// Hands the person's answers to the questions that are `item_id` to the reply that waits for
    /// them (ADR 0039).
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotWaiting`] when no running reply waits for answers to that item.
    pub fn answer_questions(
        &self,
        session_id: &str,
        item_id: &str,
        answers: Vec<QuestionAnswer>,
    ) -> Result<(), StoreError> {
        self.hand_to_driver(
            session_id,
            item_id,
            |item| {
                matches!(
                    item,
                    Item::Questions {
                        state: QuestionState::Waiting,
                        ..
                    }
                )
            },
            |receipt| Control::Answers {
                item_id: item_id.to_owned(),
                answers,
                receipt,
            },
        )
    }

    /// Hands the person's answer to the plan that is `item_id` to the reply that waits for it
    /// (ADR 0044). What should change, when they keep planning, is trimmed; empty, it is none.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session, and
    /// [`StoreError::NotWaiting`] when no running reply waits for an answer to that plan.
    pub fn answer_plan(
        &self,
        session_id: &str,
        item_id: &str,
        answer: PlanAnswer,
        feedback: Option<String>,
    ) -> Result<(), StoreError> {
        let feedback = feedback
            .map(|feedback| feedback.trim().to_owned())
            .filter(|feedback| !feedback.is_empty());
        self.hand_to_driver(
            session_id,
            item_id,
            |item| {
                matches!(
                    item,
                    Item::Plan {
                        state: PlanState::Waiting,
                        ..
                    }
                )
            },
            |receipt| Control::Plan {
                item_id: item_id.to_owned(),
                answer,
                feedback,
                receipt,
            },
        )
    }

    /// Hands the person's answer to the running reply whose item `item_id` still waits, and says
    /// whether it reached the agent (#292): when it did not, the item still waits for an answer.
    fn hand_to_driver(
        &self,
        session_id: &str,
        item_id: &str,
        waits: fn(&Item) -> bool,
        control: impl FnOnce(Receipt) -> Control,
    ) -> Result<(), StoreError> {
        let (receipt, said) = Receipt::new();
        self.send_control(session_id, item_id, waits, control(receipt))?;
        // The store is let go first: the reply takes it to show the answer.
        match said.recv_timeout(ANSWER_PATIENCE) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(why)) => Err(StoreError::NotDelivered(why)),
            Err(RecvTimeoutError::Timeout) => Err(StoreError::NotDelivered(
                "the agent did not take the answer in time".into(),
            )),
            // The reply had nothing waiting for it any more.
            Err(RecvTimeoutError::Disconnected) => Err(StoreError::NotWaiting),
        }
    }

    /// Hands a control to the running reply whose item `item_id` still waits.
    fn send_control(
        &self,
        session_id: &str,
        item_id: &str,
        waits: fn(&Item) -> bool,
        control: Control,
    ) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let waiting = find(&mut inner.sessions, session_id)?
            .session
            .turns
            .iter()
            .filter(|turn| turn.status == TurnStatus::Running)
            .find(|turn| {
                turn.items
                    .iter()
                    .any(|item| item.id() == item_id && waits(item))
            })
            .map(|turn| turn.id.clone())
            .ok_or(StoreError::NotWaiting)?;
        let driver = inner.controls.get(&waiting).ok_or(StoreError::NotWaiting)?;
        driver.send(control).map_err(|_| StoreError::NotWaiting)
    }

    /// Remembers the agent's own conversation for a session, so it carries on there after a
    /// restart (ADR 0039). The agent has answered in it as it is now, so an entry it was to resume
    /// at after a rewind is done with (ADR 0071).
    fn remember_conversation(&self, session_id: &str, id: &str) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let last_id = inner.last_id;
        let entry = find(&mut inner.sessions, session_id)?;
        entry.conversation = Some(id.to_owned());
        entry.resume_at = None;
        entry.copied = false;
        inner
            .database
            .save_conversation(session_id, id, last_id)
            .map_err(|error| StoreError::NotSaved(error.message))
    }

    /// [`Self::remember_conversation`], saying whether it was saved. One that was not is saved when
    /// the agent answers again.
    fn remembered(&self, session_id: &str, id: &str) -> bool {
        self.remember_conversation(session_id, id)
            .inspect_err(|error| {
                tracing::warn!(session = %session_id, error = ?error, "the agent's conversation could not be saved; it is saved when the agent answers again");
            })
            .is_ok()
    }

    fn is_stopping(&self, turn_id: &str) -> bool {
        self.lock().stopping.contains(turn_id)
    }

    /// Has the session's agent answer a turn, recording each event and passing it to `on_event`.
    /// A false
    /// answer from `on_event` means nobody is listening any more, and stops the reply; the turn is
    /// then marked as failed, so the session is not left waiting for it. A reply that the person
    /// stopped ends as stopped, and `on_event` is told.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::NotSaved`] when the turn could not be written when it ended. The reply
    /// still reached `on_event`, and the session holds it until the app closes.
    pub fn stream_reply(
        &self,
        session_id: &str,
        turn: &Turn,
        on_event: impl FnMut(&TurnEvent) -> bool,
    ) -> Result<(), StoreError> {
        self.stream(session_id, turn, &turn.prompt, None, on_event)
    }

    /// [`Self::stream_reply`], telling the agent `told` in place of the turn's message, which the
    /// session keeps as the person typed it: what `/subtask` asks Claude for (ADR 0077).
    ///
    /// # Errors
    ///
    /// As [`Self::stream_reply`].
    pub fn stream_reply_telling(
        &self,
        session_id: &str,
        turn: &Turn,
        told: &str,
        on_event: impl FnMut(&TurnEvent) -> bool,
    ) -> Result<(), StoreError> {
        self.stream(session_id, turn, told, None, on_event)
    }

    /// Streams a turn the session's agent started by itself (ADR 0077), by the driver's id for it,
    /// as a reply, telling each event as [`SessionEvent::TurnChanged`].
    fn stream_by_itself(&self, session_id: &str, agent: AgentKind, turn: &Turn, id: &str) {
        let saved = self.stream(session_id, turn, &turn.prompt, Some(id), |event| {
            self.shared.tell(SessionEvent::TurnChanged {
                session_id: session_id.to_owned(),
                agent,
                event: event.clone(),
            });
            true
        });
        // Whoever hears it says so, as for a reply that could not be saved.
        if let Err(error) = saved {
            self.shared.tell(SessionEvent::ReplyNotSaved {
                session_id: session_id.to_owned(),
                error,
            });
        }
    }

    /// Settles a reply that never began: as stopped, telling `on_event`, when `stopped`.
    fn settle_unbegun(
        &self,
        session_id: &str,
        turn_id: &str,
        stopped: bool,
        on_event: &mut impl FnMut(&TurnEvent) -> bool,
    ) -> Result<(), StoreError> {
        let mut applied = Ok(());
        if stopped {
            let event = TurnEvent::Stopped {
                turn_id: turn_id.to_owned(),
            };
            applied = self.apply(session_id, &event);
            on_event(&event);
        }
        self.lock().stopping.remove(turn_id);
        applied
    }

    /// [`Self::stream_reply`], telling the agent `told`, for a turn the agent started by itself
    /// too, by the driver's id for it.
    fn stream(
        &self,
        session_id: &str,
        turn: &Turn,
        told: &str,
        by_itself: Option<&str>,
        mut on_event: impl FnMut(&TurnEvent) -> bool,
    ) -> Result<(), StoreError> {
        let mut ended = false;
        let mut saved = Ok(());
        let (sender, controls) = mpsc::channel();
        let (agent, folder, (conversation, resume_at, copied), choices, permission_mode, names) = {
            let mut inner = self.lock();
            let entry = inner
                .sessions
                .iter()
                .find(|entry| entry.session.id == session_id);
            // A session deleted before its reply began has nothing left to answer.
            let Some(agent) = entry.map(|entry| entry.session.agent) else {
                inner.stopping.remove(&turn.id);
                return Ok(());
            };
            // A reply stopped, or whose session was archived, before it began is settled here,
            // under the same lock that stopping takes, and the agent is never asked: it would be
            // started only to be stopped. One that already ended has nothing left to do.
            if let Some(stopped) = settled_before_it_began(entry, &inner.stopping, &turn.id) {
                drop(inner);
                return self.settle_unbegun(session_id, &turn.id, stopped, &mut on_event);
            }
            let folder = entry
                .and_then(|entry| {
                    inner
                        .projects
                        .iter()
                        .find(|project| project.id == entry.session.project_id)
                })
                .map(|project| PathBuf::from(&project.path))
                .unwrap_or_default();
            let chosen = (
                agent,
                folder,
                entry.map(Entry::carried).unwrap_or_default(),
                entry.map(Entry::choices).unwrap_or_default(),
                entry
                    .map(|entry| entry.session.permission_mode)
                    .unwrap_or_default(),
                // The first message, while the session's name is still the one it gave.
                by_itself.is_none()
                    && entry.is_some_and(|entry| {
                        entry.session.turns.first().map(|first| &first.id) == Some(&turn.id)
                            && entry.named_by_its_first_message()
                    }),
            );
            inner.controls.insert(turn.id.clone(), sender);
            chosen
        };
        let remember = |id: &str| self.remembered(session_id, id);
        let request = ReplyRequest {
            session_id,
            turn_id: &turn.id,
            prompt: told,
            folder: &folder,
            conversation: conversation.as_deref(),
            resume_at: resume_at.as_deref(),
            copied,
            choices,
            permission_mode,
            names,
            remember: &remember,
            by_itself,
            controls,
        };
        self.agents().of(agent).reply(request, &mut |event| {
            if self.is_stopping(&turn.id) {
                return Flow::Stop;
            }
            let applied = self.apply(session_id, &event);
            if saved.is_ok() {
                saved = applied;
            }
            // A driver ends a reply as stopped itself when the person's answer stopped it. What it
            // reports after the end, such as the context window (ADR 0044), leaves it ended.
            ended |= matches!(
                event,
                TurnEvent::Finished { .. } | TurnEvent::Failed { .. } | TurnEvent::Stopped { .. }
            );
            if on_event(&event) {
                Flow::Continue
            } else {
                Flow::Stop
            }
        });
        if !ended {
            let stopped = self.is_stopping(&turn.id);
            let event = if stopped {
                TurnEvent::Stopped {
                    turn_id: turn.id.clone(),
                }
            } else {
                TurnEvent::Failed {
                    turn_id: turn.id.clone(),
                }
            };
            let applied = self.apply(session_id, &event);
            if saved.is_ok() {
                saved = applied;
            }
            if stopped {
                on_event(&event);
            }
        }
        let mut inner = self.lock();
        inner.stopping.remove(&turn.id);
        inner.controls.remove(&turn.id);
        saved
    }

    /// Asks a session's agent a side question (ADR 0075): [`Self::begin_side_question`], then
    /// [`Self::answer_side_question`]. Blocks while the agent answers.
    ///
    /// # Errors
    ///
    /// As [`Self::begin_side_question`] and [`Self::answer_side_question`].
    pub fn ask_side_question(
        &self,
        session_id: &str,
        question: &str,
        earlier: &[AnsweredSideQuestion],
        on_event: impl FnMut(&SideAnswerEvent) -> bool,
    ) -> Result<(), StoreError> {
        let number = self.begin_side_question(session_id)?;
        self.answer_side_question(session_id, number, question, earlier, on_event)
    }

    /// Takes a side question in a session (ADR 0075), before it is answered on a thread of its own,
    /// and answers its number, which [`Self::answer_side_question`] and
    /// [`Self::stop_side_question`] take. It takes the place of one still being answered, which
    /// stops: taken in the order they are asked, they are never answered out of it.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, and [`StoreError::NothingToAsk`] when it is not
    /// a Claude session, or Claude has not answered in it yet.
    pub fn begin_side_question(&self, session_id: &str) -> Result<u32, StoreError> {
        let mut inner = self.lock();
        let Inner {
            sessions,
            side_questions,
            side_asked,
            ..
        } = &mut *inner;
        let entry = find(sessions, session_id)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        side_conversation(entry)?;
        *side_asked = side_asked.wrapping_add(1);
        side_questions.insert(session_id.to_owned(), *side_asked);
        Ok(*side_asked)
    }

    /// Answers the side question taken as `number` (ADR 0075): from the session's conversation so
    /// far, with no tools, and kept out of the session. Each event of the answer goes to
    /// `on_event`, which answers whether anyone still listens. One stopped, or replaced by a newer
    /// one, before or while it is answered, sends nothing more. Blocks while the agent answers, so
    /// the app calls it on a thread of its own.
    ///
    /// # Errors
    ///
    /// As [`Self::begin_side_question`], for a session deleted, archived or changed since, before
    /// or while the question is answered.
    pub fn answer_side_question(
        &self,
        session_id: &str,
        number: u32,
        question: &str,
        earlier: &[AnsweredSideQuestion],
        mut on_event: impl FnMut(&SideAnswerEvent) -> bool,
    ) -> Result<(), StoreError> {
        let (folder, conversation, resume_at, choices, permission_mode) = {
            let mut inner = self.lock();
            let Inner {
                sessions,
                projects,
                side_questions,
                ..
            } = &mut *inner;
            if side_questions.get(session_id) != Some(&number) {
                return Ok(());
            }
            let checked = find(sessions, session_id).and_then(|entry| {
                if entry.session.archived_at.is_some() {
                    return Err(StoreError::Archived);
                }
                let conversation = side_conversation(entry)?;
                Ok((entry, conversation))
            });
            let (entry, conversation) = match checked {
                Ok(checked) => checked,
                Err(error) => {
                    side_questions.remove(session_id);
                    return Err(error);
                }
            };
            let folder = projects
                .iter()
                .find(|project| project.id == entry.session.project_id)
                .map(|project| PathBuf::from(&project.path))
                .unwrap_or_default();
            (
                folder,
                conversation,
                entry.resume_at.clone(),
                entry.choices(),
                entry.session.permission_mode,
            )
        };
        let stopped = || self.lock().side_questions.get(session_id) != Some(&number);
        let request = SideQuestionRequest {
            session_id,
            folder: &folder,
            conversation: &conversation,
            resume_at: resume_at.as_deref(),
            choices,
            permission_mode,
            question,
            earlier,
            stopped: &stopped,
        };
        self.agents()
            .of(AgentKind::Claude)
            .side_question(request, &mut |event| {
                if !stopped() && on_event(&event) {
                    Flow::Continue
                } else {
                    Flow::Stop
                }
            });
        let mut inner = self.lock();
        if inner.side_questions.get(session_id) == Some(&number) {
            inner.side_questions.remove(session_id);
            return Ok(());
        }
        // Stopped: by the person, or a newer one, which need no word; or because its session was
        // archived or deleted meanwhile, which the person hears.
        let entry = find(&mut inner.sessions, session_id)?;
        if entry.session.archived_at.is_some() {
            return Err(StoreError::Archived);
        }
        Ok(())
    }

    /// Stops the side question taken as `number`, if a session's agent is still answering it
    /// (ADR 0075). A newer one, asked since, goes on.
    pub fn stop_side_question(&self, session_id: &str, number: u32) {
        let mut inner = self.lock();
        if inner.side_questions.get(session_id) == Some(&number) {
            inner.side_questions.remove(session_id);
        }
    }

    /// What rewinding a Claude session to one of its turns would do (ADR 0071): the turns that go,
    /// whether they can, and what rewinding the files would change, from a dry run of the session's
    /// Claude Code, which is started for it when none is running. Nothing changes. Blocks while
    /// Claude Code answers, so the app calls it on a thread of its own; the session takes no message
    /// meanwhile.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::UnknownSession`] when there is no such session,
    /// [`StoreError::Archived`] when it is archived, [`StoreError::TurnRunning`] while a reply runs
    /// or waits for the person's answer, or the session is being rewound,
    /// [`StoreError::NotRewindable`] when it is not a Claude session, does not hold the turn, or
    /// the turn did not keep its message's id, and [`StoreError::NotRead`] when its turns cannot be
    /// read.
    pub fn preview_rewind(
        &self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<RewindPreview, StoreError> {
        let target = {
            let mut inner = self.lock();
            let target = inner.rewind_target(session_id, turn_id)?;
            // The dry run asks the session's Claude Code, and hears its answer among what it
            // writes: a reply begun meanwhile would be heard by neither (#325).
            inner.rewinding.insert(session_id.to_owned());
            target
        };
        let _marked = RewindMark {
            store: self,
            session_id,
        };
        let files = self.rewind_files(session_id, &target, true);
        Ok(RewindPreview {
            turn_ids: target.turn_ids,
            turns_refusal: target.landing.err(),
            files,
        })
    }

    /// Rewinds a Claude session to just before one of its turns (ADR 0071): the files Claude
    /// edited since, first, then the turn and every later one, as `scope` says. Dropping the turns
    /// ends the session's Claude Code; the next one carries on the agent conversation from the
    /// kept turn's last entry, or starts a new one when no turn is kept. Answers the turn's message,
    /// for the message box. Blocks while Claude Code rewinds the files, during which the session
    /// takes no message.
    ///
    /// # Errors
    ///
    /// As [`Self::preview_rewind`], and also [`StoreError::NotRewindable`] when the turns are to
    /// be rewound and cannot be, [`StoreError::FilesNotRewound`] when Claude Code did not rewind
    /// the files, in which case the turns stay, [`StoreError::FilesRewindUnsettled`] when it did not
    /// say in time whether it did, and was ended, in which case the turns stay too, and [`StoreError::NotSaved`] when dropping the
    /// turns cannot be written.
    pub fn rewind(
        &self,
        session_id: &str,
        turn_id: &str,
        scope: RewindScope,
    ) -> Result<Rewound, StoreError> {
        let target = {
            let mut inner = self.lock();
            let target = inner.rewind_target(session_id, turn_id)?;
            if let (true, Err(refusal)) = (scope.turns(), &target.landing) {
                return Err(StoreError::NotRewindable(format!(
                    "the turns cannot be rewound: {refusal:?}"
                )));
            }
            inner.rewinding.insert(session_id.to_owned());
            target
        };
        // The mark goes however the rewind ends, a panic included, or the session would refuse
        // every message after.
        let _marked = RewindMark {
            store: self,
            session_id,
        };
        self.rewind_marked(session_id, turn_id, scope, &target)
    }

    /// Rewinds a session marked as being rewound.
    fn rewind_marked(
        &self,
        session_id: &str,
        turn_id: &str,
        scope: RewindScope,
        target: &RewindTarget,
    ) -> Result<Rewound, StoreError> {
        if scope.files()
            && let FilesRewind::NotRewindable { refusal } =
                self.rewind_files(session_id, target, false)
        {
            if refusal == FilesRefusal::Unsettled {
                return Err(StoreError::FilesRewindUnsettled);
            }
            tracing::warn!(session = %session_id, ?refusal, "Claude Code did not rewind the files");
            return Err(StoreError::FilesNotRewound(refusal));
        }
        if scope.turns()
            && let Ok(landing) = &target.landing
        {
            self.lock()
                .cut_turns(session_id, turn_id, landing)
                .map_err(|error| match error {
                    // The files went back already: say so, rather than that nothing changed.
                    StoreError::NotSaved(reason) if scope.files() => {
                        tracing::warn!(session = %session_id, %reason, "the files were rewound, the turns were not");
                        StoreError::TurnsNotRewound(reason)
                    }
                    other => other,
                })?;
            // Its agent conversation goes on from elsewhere, in the next one started.
            self.agents().of(AgentKind::Claude).end(session_id);
        }
        tracing::info!(session = %session_id, turn = %turn_id, ?scope, "the session was rewound");
        Ok(Rewound {
            prompt: target.prompt.clone(),
        })
    }

    /// Has the session's Claude rewind the files it edited since the target's message, or say what
    /// that would change.
    fn rewind_files(&self, session_id: &str, target: &RewindTarget, dry_run: bool) -> FilesRewind {
        self.agents()
            .of(AgentKind::Claude)
            .rewind_files(FilesRewindRequest {
                session_id,
                folder: &target.folder,
                conversation: target.conversation.as_deref(),
                resume_at: target.resume_at.as_deref(),
                copied: target.copied,
                choices: target.choices.clone(),
                permission_mode: target.permission_mode,
                message_id: &target.message_id,
                dry_run,
            })
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use std::sync::Arc;

    use super::*;
    use crate::changes::{ChangeBody, ChangeLine, Hunk, LineKind};
    use crate::context_window::{ContextPart, ContextPartKind, ContextWindow};
    use crate::database::Saved;
    use crate::demo::DemoDriver;
    use crate::driver::{AgentDriver, SessionChange, SessionListener};
    use crate::model::{FileChangeKind, Item, StatusKind};
    use crate::playground;
    use arden_core::error::ErrorCode;
    use std::time::Duration;

    fn store() -> SessionStore {
        store_with(
            Arc::new(DemoDriver::instant()),
            Arc::new(Recording::default()),
        )
    }

    /// The Demo agent answering at once, and a Claude that answers at once and notes what it hears.
    fn agents() -> Agents {
        Agents {
            demo: Arc::new(DemoDriver::instant()),
            claude: Arc::new(Recording::default()),
        }
    }

    /// A store kept in memory whose sessions are answered by the drivers given.
    fn store_with(demo: Arc<dyn AgentDriver>, claude: Arc<dyn AgentDriver>) -> SessionStore {
        SessionStore::new(
            vec![playground::describe(Path::new(r"C:\Playground"))],
            Agents { demo, claude },
        )
    }

    /// What the store told a [`Recording`] driver.
    #[derive(Debug, Clone, PartialEq, Eq)]
    enum Heard {
        Reply(String),
        End(String),
        Mode(String, PermissionMode),
        Bypass(bool),
        StopTask(String, String),
    }

    /// An agent that answers at once, notes everything the store tells it, and reports what the
    /// test has it say about a session.
    #[derive(Default)]
    struct Recording {
        heard: Mutex<Vec<Heard>>,
        listener: Mutex<Option<SessionListener>>,
    }

    impl Recording {
        fn heard(&self) -> Vec<Heard> {
            self.heard.lock().expect("what it heard").clone()
        }

        fn note(&self, heard: Heard) {
            self.heard.lock().expect("what it heard").push(heard);
        }

        /// Says something about a session, as an agent does from its own thread.
        fn report(&self, session_id: &str, change: SessionChange) {
            let listener = self.listener.lock().expect("the listener").clone();
            listener.expect("the store listens")(session_id, change);
        }
    }

    impl AgentDriver for Recording {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            self.note(Heard::Reply(request.session_id.to_owned()));
            emit(TurnEvent::Finished {
                turn_id: request.turn_id.to_owned(),
            });
        }

        fn end(&self, session_id: &str) {
            self.note(Heard::End(session_id.to_owned()));
        }

        fn set_permission_mode(&self, session_id: &str, mode: PermissionMode) {
            self.note(Heard::Mode(session_id.to_owned(), mode));
        }

        fn allow_bypass_permissions(&self, allowed: bool) {
            self.note(Heard::Bypass(allowed));
        }

        fn stop_task(&self, session_id: &str, task_id: &str) -> Result<(), String> {
            self.note(Heard::StopTask(session_id.to_owned(), task_id.to_owned()));
            Ok(())
        }

        fn on_session_changes(&self, listener: SessionListener) {
            *self.listener.lock().expect("the listener") = Some(listener);
        }
    }

    /// A store whose Demo agent and Claude each note what they hear.
    fn recorded() -> (SessionStore, Arc<Recording>, Arc<Recording>) {
        let (demo, claude) = (
            Arc::new(Recording::default()),
            Arc::new(Recording::default()),
        );
        (store_with(demo.clone(), claude.clone()), demo, claude)
    }

    #[test]
    fn a_reply_goes_to_the_driver_of_the_sessions_agent() {
        let (store, demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");

        store
            .stream_reply(&session.id, &turn, |_| true)
            .expect("saved");

        assert_eq!(claude.heard(), vec![Heard::Reply(session.id.clone())]);
        assert_eq!(demo.heard(), Vec::new());
    }

    #[test]
    fn a_reply_stopped_before_it_began_never_reaches_the_driver_and_ends_as_stopped() {
        let (store, _demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");
        store.stop_turn(&session.id).expect("stopped");
        let mut told = Vec::new();

        store
            .stream_reply(&session.id, &turn, |event| {
                told.push(event.clone());
                true
            })
            .expect("saved");

        assert_eq!(claude.heard(), Vec::new());
        assert_eq!(
            told,
            vec![TurnEvent::Stopped {
                turn_id: turn.id.clone()
            }]
        );
        let status = store.session(&session.id).expect("the session").turns[0].status;
        assert_eq!(status, TurnStatus::Stopped);
    }

    #[test]
    fn a_reply_in_a_session_archived_before_it_began_never_reaches_the_driver() {
        let (store, _demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");
        store.set_archived(&session.id, true).expect("archived");

        store
            .stream_reply(&session.id, &turn, |_| true)
            .expect("saved");

        assert_eq!(claude.heard(), vec![Heard::End(session.id.clone())]);
        let status = store.session(&session.id).expect("the session").turns[0].status;
        assert_eq!(status, TurnStatus::Stopped);
    }

    /// An agent whose end lasts until the test lets it finish, as Claude Code's does while its
    /// process stops.
    struct SlowToEnd {
        entered: Mutex<mpsc::Sender<()>>,
        release: Mutex<mpsc::Receiver<()>>,
    }

    impl AgentDriver for SlowToEnd {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            emit(TurnEvent::Finished {
                turn_id: request.turn_id.to_owned(),
            });
        }

        fn end(&self, _session_id: &str) {
            let _ = self.entered.lock().expect("the sender").send(());
            let _ = self.release.lock().expect("the receiver").recv();
        }

        fn set_permission_mode(&self, _session_id: &str, _mode: PermissionMode) {}

        fn allow_bypass_permissions(&self, _allowed: bool) {}

        fn on_session_changes(&self, _listener: SessionListener) {}
    }

    #[test]
    fn a_session_takes_no_message_while_its_agent_is_being_ended() {
        let (entered, ending) = mpsc::channel();
        let (release, released) = mpsc::channel();
        let claude = Arc::new(SlowToEnd {
            entered: Mutex::new(entered),
            release: Mutex::new(released),
        });
        let store = Arc::new(store_with(Arc::new(Recording::default()), claude));
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let restarting = {
            let store = Arc::clone(&store);
            let id = session.id.clone();
            thread::spawn(move || store.restart_agent(&id))
        };
        ending.recv().expect("the agent is being ended");

        let refused = store.start_turn(&session.id, "hello");

        release.send(()).expect("the end finishes");
        restarting
            .join()
            .expect("the thread ends")
            .expect("restarted");
        assert_eq!(refused.err(), Some(StoreError::TurnRunning));
        assert!(
            store.start_turn(&session.id, "hello").is_ok(),
            "once it has ended"
        );
    }

    #[test]
    fn archiving_a_session_ends_its_agent_and_unarchiving_it_does_not() {
        let (store, demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        store.set_archived(&session.id, true).expect("archived");
        store.set_archived(&session.id, false).expect("unarchived");

        assert_eq!(claude.heard(), vec![Heard::End(session.id.clone())]);
        assert_eq!(demo.heard(), Vec::new());
    }

    #[test]
    fn deleting_a_session_ends_its_agent() {
        let (store, _demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        store.delete(&session.id).expect("deleted");

        assert_eq!(claude.heard(), vec![Heard::End(session.id)]);
    }

    #[test]
    fn restarting_a_sessions_agent_ends_it_for_the_next_message_to_start_again() {
        let (store, demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        store.restart_agent(&session.id).expect("restarted");

        assert_eq!(claude.heard(), vec![Heard::End(session.id)]);
        assert_eq!(demo.heard(), Vec::new());
    }

    #[test]
    fn restarting_is_refused_while_a_reply_runs_or_waits_and_for_a_missing_or_archived_session() {
        let (store, _demo, claude) = recorded();
        let replying = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        // A reply that waits for an answer is still running.
        store.start_turn(&replying.id, "hello").expect("a turn");
        let put_away = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store.set_archived(&put_away.id, true).expect("archived");

        assert_eq!(
            store.restart_agent(&replying.id),
            Err(StoreError::TurnRunning)
        );
        assert_eq!(store.restart_agent(&put_away.id), Err(StoreError::Archived));
        assert_eq!(
            store.restart_agent("no-such-session"),
            Err(StoreError::UnknownSession)
        );
        assert_eq!(
            claude.heard(),
            vec![Heard::End(put_away.id)],
            "only archiving ended one"
        );
    }

    #[test]
    fn a_project_is_found_by_its_id_as_it_is_now() {
        let store = store();
        let opened = store.open_folder(&work("found")).expect("a project");
        store.trust_project(&opened.id).expect("trusted");

        let found = store.project(&opened.id).expect("found");

        assert_eq!(found.path, opened.path);
        assert!(found.trusted, "as it is now, not as it was opened");
        assert_eq!(
            store
                .project(playground::PLAYGROUND_ID)
                .map(|project| project.kind),
            Some(ProjectKind::Playground)
        );
        assert_eq!(store.project("no-such-project"), None);
    }

    /// A folder of the person's, opened and trusted as a project of `store` (ADR 0074).
    fn trusted_project(store: &SessionStore, folder: &Path) -> Project {
        let project = store.open_folder(folder).expect("a project");
        store.trust_project(&project.id).expect("trusted");
        project
    }

    #[test]
    fn adding_a_folder_ends_the_session_s_claude_code_for_the_next_message_to_start_with_it() {
        let (store, _demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let shared = trusted_project(&store, &work("shared"));

        store.add_folder(&session.id, &shared.id).expect("added");

        assert_eq!(
            store.session(&session.id).expect("it").added_folders,
            [shared.path]
        );
        assert_eq!(claude.heard(), vec![Heard::End(session.id)]);
    }

    #[test]
    fn a_session_s_added_folders_are_kept_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (id, added) = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            let shared = trusted_project(&store, &work("shared"));
            let docs = trusted_project(&store, &work("docs"));
            store.add_folder(&session.id, &shared.id).expect("added");
            store.add_folder(&session.id, &docs.id).expect("added");
            (session.id, vec![shared.path, docs.path])
        };

        let reopened = store_in(&file);
        assert_eq!(reopened.added_folders(&id).expect("its folders"), added);
        assert_eq!(
            reopened.session(&id).expect("the session").added_folders,
            added
        );
        let turn = reopened.start_turn(&id, "hello").expect("a turn");
        assert_eq!(
            folder_changes(&turn)
                .into_iter()
                .filter(|change| matches!(change, FolderChange::Added { .. }))
                .collect::<Vec<_>>(),
            added
                .into_iter()
                .map(|folder| FolderChange::Added { folder })
                .collect::<Vec<_>>(),
            "the next reply still says what changed"
        );
    }

    #[test]
    fn a_session_s_added_folders_are_read_without_its_turns() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (id, shared) = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            let shared = trusted_project(&store, &work("shared"));
            store.add_folder(&session.id, &shared.id).expect("added");
            (session.id, shared.path)
        };
        let reopened = store_in(&file);
        // Its turns cannot be read any more: reading them would fail.
        rusqlite::Connection::open(&file)
            .expect("the file")
            .execute_batch("ALTER TABLE turns RENAME TO gone")
            .expect("the turns are out of reach");

        assert_eq!(reopened.added_folders(&id), Ok(vec![shared]));
        assert!(matches!(reopened.session(&id), Err(StoreError::NotRead(_))));
        assert_eq!(
            reopened.added_folders("no-such-session"),
            Err(StoreError::UnknownSession)
        );
    }

    #[test]
    fn the_session_s_own_project_or_a_folder_it_has_already_changes_nothing_and_says_so() {
        let (store, _demo, claude) = recorded();
        let project = trusted_project(&store, &work("my-app"));
        let session = store
            .create_session(&project.id, AgentKind::Claude.into())
            .expect("a session");
        let shared = trusted_project(&store, &work("shared"));
        assert_eq!(store.add_folder(&session.id, &shared.id), Ok(true));

        assert_eq!(store.add_folder(&session.id, &shared.id), Ok(false));
        assert_eq!(store.add_folder(&session.id, &project.id), Ok(false));

        assert_eq!(
            store.session(&session.id).expect("it").added_folders,
            [shared.path]
        );
        assert_eq!(claude.heard(), vec![Heard::End(session.id)], "ended once");
    }

    #[test]
    fn removing_an_added_folder_ends_the_session_s_claude_code_and_keeps_the_others() {
        let (store, _demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let shared = trusted_project(&store, &work("shared"));
        let docs = trusted_project(&store, &work("docs"));
        store.add_folder(&session, &shared.id).expect("added");
        store.add_folder(&session, &docs.id).expect("added");
        let heard_before = claude.heard().len();

        assert_eq!(store.remove_folder(&session, &shared.path), Ok(true));
        assert_eq!(
            store.remove_folder(&session, &shared.path),
            Ok(false),
            "one it no longer has changes nothing, and says so"
        );

        assert_eq!(
            store.session(&session).expect("it").added_folders,
            std::slice::from_ref(&docs.path)
        );
        assert_eq!(
            claude.heard()[heard_before..],
            [Heard::End(session.clone())]
        );
        store.start_turn(&session, "hello").expect("a turn");
        assert_eq!(
            store.remove_folder(&session, &docs.path),
            Err(StoreError::TurnRunning)
        );
    }

    /// The items that say how a turn's folders changed (ADR 0074).
    fn folder_changes(turn: &Turn) -> Vec<FolderChange> {
        turn.items
            .iter()
            .filter_map(|item| match item {
                Item::Folders { change, .. } => Some(change.clone()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn the_next_reply_opens_by_saying_how_the_folders_changed_and_the_one_after_does_not() {
        let (store, _demo, _claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let (shared, docs, old) = (
            tempfile::tempdir().expect("a folder"),
            tempfile::tempdir().expect("a folder"),
            tempfile::tempdir().expect("a folder"),
        );
        let [shared, docs, old] =
            [&shared, &docs, &old].map(|folder| trusted_project(&store, folder.path()));
        store.add_folder(&session, &old.id).expect("added");
        let first = store.start_turn(&session, "first").expect("a turn");
        store
            .stream_reply(&session, &first, |_| true)
            .expect("answered");

        store.add_folder(&session, &shared.id).expect("added");
        store.add_folder(&session, &docs.id).expect("added");
        store
            .remove_folder(&session, &docs.path)
            .expect("taken back");
        store.remove_folder(&session, &old.path).expect("removed");
        let second = store.start_turn(&session, "second").expect("a turn");
        store
            .stream_reply(&session, &second, |_| true)
            .expect("answered");
        let third = store.start_turn(&session, "third").expect("a turn");

        assert_eq!(
            folder_changes(&first),
            [FolderChange::Added {
                folder: old.path.clone()
            }]
        );
        assert_eq!(
            folder_changes(&second),
            [
                FolderChange::Added {
                    folder: shared.path
                },
                FolderChange::Removed { folder: old.path }
            ],
            "docs, added and taken back, is not mentioned"
        );
        assert_eq!(folder_changes(&third), []);
        assert!(matches!(second.items[0], Item::Folders { .. }), "first");
    }

    #[test]
    fn an_added_folder_that_is_not_there_is_mentioned_in_each_reply_until_it_is_back() {
        let (store, _demo, _claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let drive = tempfile::tempdir().expect("a folder");
        let added = drive.path().join("shared");
        std::fs::create_dir(&added).expect("made");
        let shared = trusted_project(&store, &added);
        store.add_folder(&session, &shared.id).expect("added");
        std::fs::remove_dir(&added).expect("unplugged");

        let mut changes = Vec::new();
        for prompt in ["first", "second", "back"] {
            if prompt == "back" {
                std::fs::create_dir(&added).expect("plugged in again");
            }
            let turn = store.start_turn(&session, prompt).expect("a turn");
            changes.push(folder_changes(&turn));
            store
                .stream_reply(&session, &turn, |_| true)
                .expect("answered");
        }

        let not_found = FolderChange::NotFound {
            folder: shared.path.clone(),
        };
        assert_eq!(
            changes,
            [
                vec![
                    FolderChange::Added {
                        folder: shared.path
                    },
                    not_found.clone()
                ],
                vec![not_found],
                vec![]
            ]
        );
    }

    #[test]
    fn moving_a_session_keeps_what_it_has_and_the_next_reply_says_where_it_moved() {
        let (store, _demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        store.rename(&session, "Fix the build").expect("named");
        store.set_pinned(&session, true).expect("pinned");
        let (app, docs) = (
            tempfile::tempdir().expect("a folder"),
            tempfile::tempdir().expect("a folder"),
        );
        let [app, docs] = [&app, &docs].map(|folder| trusted_project(&store, folder.path()));
        store.add_folder(&session, &app.id).expect("added");
        store.add_folder(&session, &docs.id).expect("added");
        let heard_before = claude.heard().len();

        assert_eq!(store.move_to_folder(&session, &app.id), Ok(true));

        let moved = store.session(&session).expect("it");
        assert_eq!(moved.project_id, app.id);
        assert_eq!(moved.title.as_deref(), Some("Fix the build"));
        assert!(moved.pinned);
        assert_eq!(
            moved.added_folders,
            std::slice::from_ref(&docs.path),
            "the new project is no longer an added folder"
        );
        assert_eq!(
            claude.heard()[heard_before..],
            [Heard::End(session.clone())]
        );
        let turn = store.start_turn(&session, "hello").expect("a turn");
        assert_eq!(
            folder_changes(&turn),
            [
                FolderChange::Added { folder: docs.path },
                FolderChange::Moved { project: app.name }
            ]
        );
    }

    #[test]
    fn after_two_moves_the_next_reply_says_only_where_the_session_is() {
        let (store, _demo, _claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let first = trusted_project(&store, &work("first"));
        let second = trusted_project(&store, &work("second"));

        store.move_to_folder(&session, &first.id).expect("moved");
        store
            .move_to_folder(&session, &second.id)
            .expect("moved again");

        let turn = store.start_turn(&session, "hello").expect("a turn");
        assert_eq!(
            folder_changes(&turn),
            [FolderChange::Moved {
                project: second.name
            }]
        );
    }

    #[test]
    fn moving_to_the_project_a_session_is_in_changes_nothing() {
        let (store, _demo, claude) = recorded();
        let project = trusted_project(&store, &work("my-app"));
        let session = store
            .create_session(&project.id, AgentKind::Claude.into())
            .expect("a session")
            .id;

        assert_eq!(store.move_to_folder(&session, &project.id), Ok(false));
        assert_eq!(claude.heard(), Vec::new());
    }

    #[test]
    fn a_session_moves_only_as_a_claude_session_at_rest_and_only_to_a_trusted_folder() {
        let (store, _demo, _claude) = recorded();
        let trusted = trusted_project(&store, &work("trusted"));
        let untrusted = store.open_folder(&work("untrusted")).expect("a project");
        let resting = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let replying = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        store.start_turn(&replying, "hello").expect("a turn");
        let demo = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session")
            .id;

        assert_eq!(
            store.move_to_folder(&resting, &untrusted.id),
            Err(StoreError::NotTrusted)
        );
        assert_eq!(
            store.move_to_folder(&replying, &trusted.id),
            Err(StoreError::TurnRunning)
        );
        assert_eq!(
            store.move_to_folder(&demo, &trusted.id),
            Err(StoreError::ClaudeOnly)
        );
        for session in [&resting, &replying, &demo] {
            assert_eq!(
                store.session(session).expect("it").project_id,
                playground::PLAYGROUND_ID
            );
        }
    }

    #[test]
    fn a_moved_session_is_in_its_new_project_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (id, project) = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            let project = trusted_project(&store, &work("my-app"));
            store
                .move_to_folder(&session.id, &project.id)
                .expect("moved");
            (session.id, project.id)
        };

        assert_eq!(
            store_in(&file)
                .session(&id)
                .expect("the session")
                .project_id,
            project
        );
    }

    #[test]
    fn a_new_linked_session_has_the_added_folders_and_a_new_session_has_none() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let shared = trusted_project(&store, &work("shared"));
        store.add_folder(&session, &shared.id).expect("added");

        let linked = store.create_linked_session(&session).expect("linked");
        let next = store
            .create_session(
                playground::PLAYGROUND_ID,
                store.new_session(playground::PLAYGROUND_ID, None, true),
            )
            .expect("a new session");

        assert_eq!(
            store.session(&linked.id).expect("it").added_folders,
            [shared.path]
        );
        assert!(
            store
                .session(&next.id)
                .expect("it")
                .added_folders
                .is_empty()
        );
    }

    #[test]
    fn a_folder_is_added_only_to_a_claude_session_at_rest_and_only_once_trusted() {
        let (store, _demo, claude) = recorded();
        let shared = trusted_project(&store, &work("shared"));
        let untrusted = store.open_folder(&work("untrusted")).expect("a project");
        let claude_session = || {
            store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session")
                .id
        };
        let resting = claude_session();
        let replying = claude_session();
        // A reply that waits for an answer is still running.
        store.start_turn(&replying, "hello").expect("a turn");
        let put_away = claude_session();
        store.set_archived(&put_away, true).expect("archived");
        let demo = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session")
            .id;
        let heard_before = claude.heard();

        assert_eq!(
            store.add_folder(&resting, &untrusted.id),
            Err(StoreError::NotTrusted)
        );
        assert_eq!(
            store.add_folder(&resting, "no-such-project"),
            Err(StoreError::UnknownProject)
        );
        assert_eq!(
            store.add_folder(&replying, &shared.id),
            Err(StoreError::TurnRunning)
        );
        assert_eq!(
            store.add_folder(&put_away, &shared.id),
            Err(StoreError::Archived)
        );
        assert_eq!(
            store.add_folder(&demo, &shared.id),
            Err(StoreError::ClaudeOnly)
        );
        assert_eq!(
            store.add_folder("no-such-session", &shared.id),
            Err(StoreError::UnknownSession)
        );
        for session in [&resting, &replying, &put_away, &demo] {
            assert!(store.session(session).expect("it").added_folders.is_empty());
        }
        assert_eq!(claude.heard(), heard_before, "no Claude Code was ended");
    }

    #[test]
    fn a_reply_to_a_session_deleted_before_it_began_reaches_no_agent() {
        let (store, _demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");
        store.delete(&session.id).expect("deleted");

        let mut heard = Vec::new();
        store
            .stream_reply(&session.id, &turn, |event| {
                heard.push(event.clone());
                true
            })
            .expect("nothing to save");

        assert_eq!(heard, Vec::new());
        assert_eq!(claude.heard(), vec![Heard::End(session.id)]);
    }

    #[test]
    fn removing_a_project_ends_the_agent_of_each_of_its_sessions_archived_ones_too() {
        let (store, demo, claude) = recorded();
        let project = store
            .open_folder(Path::new(r"C:\Work\my-app"))
            .expect("a project");
        let talking = store
            .create_session(&project.id, AgentKind::Claude.into())
            .expect("a session");
        let put_away = store
            .create_session(&project.id, AgentKind::Claude.into())
            .expect("a session");
        store.set_archived(&put_away.id, true).expect("archived");
        let trying = store
            .create_session(&project.id, AgentKind::Demo.into())
            .expect("a session");
        store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session elsewhere");

        store.remove_project(&project.id).expect("removed");

        assert_eq!(
            claude.heard(),
            vec![
                Heard::End(put_away.id.clone()),
                Heard::End(talking.id),
                Heard::End(put_away.id),
            ],
            "archiving ended one, then removing ended both"
        );
        assert_eq!(demo.heard(), vec![Heard::End(trying.id)]);
    }

    /// Has the file refuse every change from now on, as a full disk would.
    fn refuse_writes(file: &Path) {
        rusqlite::Connection::open(file)
            .expect("the file")
            .execute_batch(
                "CREATE TRIGGER refuse_insert BEFORE INSERT ON meta
                 BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;
                 CREATE TRIGGER refuse_update BEFORE UPDATE ON meta
                 BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;",
            )
            .expect("the file refuses changes");
    }

    #[test]
    fn a_change_that_cannot_be_written_reaches_no_agent() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let claude = Arc::new(Recording::default());
        let store = store_in_with(&file, &with_claude(claude.clone()));
        let project = store
            .open_folder(Path::new(r"C:\Work\my-app"))
            .expect("a project");
        let session = store
            .create_session(&project.id, AgentKind::Claude.into())
            .expect("a session");
        refuse_writes(&file);

        assert!(matches!(
            store.set_archived(&session.id, true),
            Err(StoreError::NotSaved(_))
        ));
        assert!(matches!(
            store.delete(&session.id),
            Err(StoreError::NotSaved(_))
        ));
        assert!(matches!(
            store.remove_project(&project.id),
            Err(StoreError::NotSaved(_))
        ));
        assert_eq!(claude.heard(), Vec::new());
    }

    /// An agent that reads the store's list while it ends a session, as a driver that reports
    /// back while it closes its program would.
    #[derive(Default)]
    struct CallingBack {
        store: std::sync::OnceLock<std::sync::Weak<SessionStore>>,
    }

    impl AgentDriver for CallingBack {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            emit(TurnEvent::Finished {
                turn_id: request.turn_id.to_owned(),
            });
        }

        fn end(&self, _session_id: &str) {
            if let Some(store) = self.store.get().and_then(std::sync::Weak::upgrade) {
                let _ = store.list();
            }
        }
    }

    #[test]
    fn an_agent_that_calls_back_into_the_store_while_it_ends_a_session_does_not_hold_it_up() {
        let claude = Arc::new(CallingBack::default());
        let store = Arc::new(store_with(Arc::new(DemoDriver::instant()), claude.clone()));
        claude
            .store
            .set(Arc::downgrade(&store))
            .expect("the store is set once");
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        let (done, finished) = mpsc::channel();
        std::thread::spawn(move || {
            store.set_archived(&session.id, true).expect("archived");
            store.delete(&session.id).expect("deleted");
            let _ = done.send(());
        });

        assert!(
            finished
                .recv_timeout(std::time::Duration::from_secs(5))
                .is_ok(),
            "the store called the agent while it held its lock"
        );
    }

    #[test]
    fn a_permission_mode_the_person_chooses_reaches_the_sessions_agent() {
        let (store, demo, claude) = recorded();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        store
            .set_permission_mode(&session.id, PermissionMode::Plan)
            .expect("chosen");

        assert_eq!(
            claude.heard(),
            vec![Heard::Mode(session.id, PermissionMode::Plan)]
        );
        assert_eq!(demo.heard(), Vec::new());
    }

    #[test]
    fn lists_the_playground_with_no_sessions_at_first() {
        let listing = store().list().projects;

        assert_eq!(listing.len(), 1);
        assert_eq!(listing[0].project.id, playground::PLAYGROUND_ID);
        assert!(listing[0].sessions.is_empty());
    }

    /// A folder of the person's work, as the platform writes it.
    fn work(name: &str) -> std::path::PathBuf {
        if cfg!(windows) {
            Path::new(r"C:\Work").join(name)
        } else {
            Path::new("/work").join(name)
        }
    }

    #[test]
    fn an_opened_folder_becomes_a_project_named_after_it_and_can_have_sessions() {
        let store = store();

        let project = store.open_folder(&work("my-app")).expect("a project");
        let session = store
            .create_session(&project.id, AgentKind::Demo.into())
            .expect("a session");

        assert_eq!(project.name, "my-app");
        assert_eq!(project.path, work("my-app").display().to_string());
        assert_eq!(project.kind, crate::model::ProjectKind::Folder);
        let listing = store.list().projects;
        assert_eq!(listing.len(), 2, "the Playground and the folder");
        assert_eq!(listing[1].project, project);
        assert_eq!(listing[1].sessions[0].id, session.id);
    }

    #[test]
    fn opening_the_same_folder_again_gives_the_same_project_whatever_its_spelling() {
        let store = store();

        let first = store
            .open_folder(Path::new(r"C:\Work\my-app"))
            .expect("a project");
        let again = store
            .open_folder(Path::new(r"c:\work\MY-APP\"))
            .expect("the same project");

        assert_eq!(again, first);
        assert_eq!(store.list().projects.len(), 2);
    }

    #[test]
    fn a_drive_root_is_named_by_its_path() {
        let project = store().open_folder(Path::new(r"D:\")).expect("a project");

        assert_eq!(project.name, r"D:\");
    }

    #[test]
    fn new_sessions_are_listed_newest_first() {
        let store = store();
        let first = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let second = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        let ids: Vec<String> = store.list().projects[0]
            .sessions
            .iter()
            .map(|session| session.id.clone())
            .collect();

        assert_eq!(ids, vec![second.id, first.id]);
    }

    #[test]
    fn a_session_needs_a_project_that_exists() {
        assert_eq!(
            store().create_session("nowhere", AgentKind::Demo.into()),
            Err(StoreError::UnknownProject)
        );
    }

    #[test]
    fn times_are_utc_and_in_the_rfc_3339_form() {
        let session = store()
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        // 2026-09-30T14:05:09Z
        assert_eq!(session.created_at.len(), 20, "{}", session.created_at);
        assert!(session.created_at.ends_with('Z'), "{}", session.created_at);
        assert!(OffsetDateTime::parse(&session.created_at, &Rfc3339).is_ok());
    }

    #[test]
    fn the_first_message_becomes_the_title_and_the_second_does_not_change_it() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        let turn = store
            .start_turn(&session.id, "  Fix the build\nplease ")
            .expect("a turn");
        store
            .apply(&session.id, &TurnEvent::Finished { turn_id: turn.id })
            .expect("saved");
        store
            .start_turn(&session.id, "Another thing")
            .expect("a turn");

        assert_eq!(
            store
                .session(&session.id)
                .expect("the session")
                .title
                .as_deref(),
            Some("Fix the build")
        );
        assert_eq!(
            store.list().projects[0].sessions[0].title.as_deref(),
            Some("Fix the build")
        );
    }

    #[test]
    fn a_long_first_message_is_cut_with_an_ellipsis() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        store
            .start_turn(&session.id, &"a".repeat(200))
            .expect("a turn");

        let title = store
            .session(&session.id)
            .expect("the session")
            .title
            .expect("a title");
        assert_eq!(title.chars().count(), TITLE_LENGTH + 1);
        assert!(title.ends_with('…'));
    }

    #[test]
    fn a_second_message_waits_for_the_reply_to_the_first() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        store.start_turn(&session.id, "one").expect("a turn");

        assert_eq!(
            store.start_turn(&session.id, "two"),
            Err(StoreError::TurnRunning)
        );
    }

    #[test]
    fn a_message_needs_a_session_that_exists() {
        assert_eq!(
            store().start_turn("session-99", "hi"),
            Err(StoreError::UnknownSession)
        );
    }

    #[test]
    fn a_streamed_reply_ends_up_whole_in_the_session_and_reaches_the_listener() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");

        let mut heard = Vec::new();
        store
            .stream_reply(&session.id, &turn, |event| {
                heard.push(event.clone());
                true
            })
            .expect("saved");

        let saved = store.session(&session.id).expect("the session");
        let reply = &saved.turns[0];
        assert_eq!(reply.status, TurnStatus::Done);
        let Some(Item::Text { text, .. }) = reply
            .items
            .iter()
            .find(|item| matches!(item, Item::Text { .. }))
        else {
            panic!("the reply has text");
        };
        assert!(text.starts_with("This is the **Demo agent**."));
        assert!(text.contains("> hello"));
        // What the listener heard of the text, put together, is what was saved.
        let heard_text: String = heard
            .iter()
            .filter_map(|event| match event {
                TurnEvent::TextDelta { item_id, text, .. } if item_id.ends_with("-text") => {
                    Some(text.as_str())
                }
                _ => None,
            })
            .collect();
        assert_eq!(&heard_text, text);
    }

    #[test]
    fn a_reply_nobody_listens_to_is_marked_failed_and_frees_the_session() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");

        store
            .stream_reply(&session.id, &turn, |_| false)
            .expect("saved");

        let saved = store.session(&session.id).expect("the session");
        assert_eq!(saved.turns[0].status, TurnStatus::Failed);
        assert!(store.start_turn(&session.id, "again").is_ok());
    }

    #[test]
    fn a_reply_the_person_stops_ends_as_stopped_and_says_so_to_the_listener() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");

        let mut heard = Vec::new();
        store
            .stream_reply(&session.id, &turn, |event| {
                heard.push(event.clone());
                // The person presses Esc while the first tool is running.
                if matches!(
                    event,
                    TurnEvent::ItemAdded {
                        item: Item::ToolCall { .. },
                        ..
                    }
                ) {
                    store.stop_turn(&session.id).expect("the session exists");
                }
                true
            })
            .expect("saved");

        let saved = store.session(&session.id).expect("the session");
        let reply = &saved.turns[0];
        assert_eq!(reply.status, TurnStatus::Stopped);
        assert!(matches!(heard.last(), Some(TurnEvent::Stopped { .. })));
        assert!(
            reply.items.iter().any(|item| matches!(
                item,
                Item::ToolCall {
                    status: crate::model::ToolStatus::Stopped,
                    ..
                }
            )),
            "the tool that was running stopped with the reply"
        );
        assert!(matches!(
            reply.items.last(),
            Some(Item::Status {
                kind: crate::model::StatusKind::Stopped,
                ..
            })
        ));
        assert!(
            !reply
                .items
                .iter()
                .any(|item| matches!(item, Item::Text { .. })),
            "nothing is said after the stop"
        );
        assert!(
            store.start_turn(&session.id, "again").is_ok(),
            "the session is free again"
        );
    }

    #[test]
    fn stopping_when_no_reply_is_running_does_nothing_and_stopping_a_missing_session_is_an_error() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        assert_eq!(store.stop_turn(&session.id), Ok(()));
        assert_eq!(
            store.stop_turn("session-99"),
            Err(StoreError::UnknownSession)
        );
        // A reply that starts afterwards is not affected by the earlier request.
        let turn = store.start_turn(&session.id, "hi").expect("a turn");
        store
            .stream_reply(&session.id, &turn, |_| true)
            .expect("saved");
        assert_eq!(
            store.session(&session.id).expect("the session").turns[0].status,
            TurnStatus::Done
        );
    }

    #[test]
    fn an_empty_sessions_agent_can_change_and_one_with_a_message_keeps_its_own() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        store
            .set_agent(&session.id, AgentKind::Claude)
            .expect("changed");
        assert_eq!(
            store.session(&session.id).expect("the session").agent,
            AgentKind::Claude
        );

        store.start_turn(&session.id, "hi").expect("a turn");
        assert_eq!(
            store.set_agent(&session.id, AgentKind::Demo),
            Err(StoreError::NotEmpty)
        );
        assert_eq!(
            store.set_agent("session-99", AgentKind::Demo),
            Err(StoreError::UnknownSession)
        );
    }

    #[test]
    fn an_empty_sessions_project_can_change_and_one_with_a_message_keeps_its_own() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (session, project) = {
            let store = store_in(&file);
            let project = store.open_folder(folder.path()).expect("a project");
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");

            store.set_project(&session.id, &project.id).expect("moved");
            assert_eq!(
                store.set_project(&session.id, "folder-99"),
                Err(StoreError::UnknownProject)
            );
            (session.id, project.id)
        };

        let store = store_in(&file);
        assert_eq!(
            store.session(&session).expect("the session").project_id,
            project,
            "the move is kept"
        );
        store.start_turn(&session, "hi").expect("a turn");
        assert_eq!(
            store.set_project(&session, playground::PLAYGROUND_ID),
            Err(StoreError::NotEmpty)
        );
        assert_eq!(
            store.set_project("session-99", playground::PLAYGROUND_ID),
            Err(StoreError::UnknownSession)
        );
    }

    #[test]
    fn a_changed_agent_is_there_when_the_store_is_opened_again() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store
                .set_agent(&session.id, AgentKind::Claude)
                .expect("changed");
            session.id
        };

        let store = store_in(&file);

        assert_eq!(
            store.session(&id).expect("the session").agent,
            AgentKind::Claude
        );
    }

    #[test]
    fn a_new_session_takes_the_agent_of_its_projects_latest_session_else_the_latest_anywhere() {
        let store = store();
        let agent = |project: &str, claude_installed| {
            store.new_session(project, None, claude_installed).agent
        };
        assert_eq!(
            agent(playground::PLAYGROUND_ID, true),
            AgentKind::Claude,
            "with no session at all, Claude when Claude Code is installed"
        );
        assert_eq!(
            agent(playground::PLAYGROUND_ID, false),
            AgentKind::Demo,
            "else the Demo agent"
        );

        store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let project = store
            .open_folder(Path::new(r"C:\Work\app"))
            .expect("a project");
        assert_eq!(
            agent(&project.id, false),
            AgentKind::Claude,
            "the latest session anywhere"
        );

        store
            .create_session(&project.id, AgentKind::Demo.into())
            .expect("a session");
        assert_eq!(agent(&project.id, true), AgentKind::Demo);
        assert_eq!(
            agent(playground::PLAYGROUND_ID, false),
            AgentKind::Claude,
            "the project's own latest session"
        );
    }

    /// A driver whose agent asks permission, waits for the person's answer, and ends the reply as
    /// stopped when it is denied, as Claude's does.
    struct Asking {
        heard: std::sync::Mutex<Vec<Control>>,
    }

    impl AgentDriver for Asking {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            let turn_id = request.turn_id.to_owned();
            let _ = emit(TurnEvent::ItemAdded {
                turn_id: turn_id.clone(),
                item: Item::Approval {
                    id: "ask".into(),
                    tool_call_id: None,
                    action: crate::model::ApprovalAction::RunCommand,
                    subject: "npm test".into(),
                    detail: None,
                    rule: None,
                    folder: None,
                    state: crate::model::ApprovalState::Waiting,
                },
            });
            let Ok(control) = request
                .controls
                .recv_timeout(std::time::Duration::from_secs(10))
            else {
                return;
            };
            if let Control::Answer { receipt, .. } = &control {
                receipt.delivered();
            }
            self.heard
                .lock()
                .expect("what it heard")
                .push(control.clone());
            let _ = emit(match control {
                Control::Answer {
                    answer: crate::driver::Answer::Deny,
                    ..
                } => TurnEvent::Stopped { turn_id },
                _ => TurnEvent::Finished { turn_id },
            });
        }
    }

    /// Runs a reply with the `Asking` driver until it waits, and answers what it heard.
    fn answered_with(
        answer: crate::driver::Answer,
    ) -> (Vec<Control>, Result<(), StoreError>, Turn) {
        let driver = Arc::new(Asking {
            heard: std::sync::Mutex::new(Vec::new()),
        });
        let store = Arc::new(store_with(Arc::new(DemoDriver::instant()), driver.clone()));
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "test it").expect("a turn");
        let replying = {
            let (store, id) = (store.clone(), session.id.clone());
            std::thread::spawn(move || {
                store.stream_reply(&id, &turn, |_| true).expect("saved");
            })
        };
        crate::test_support::until(
            "the reply to ask",
            std::time::Duration::from_secs(10),
            || {
                let turn = store.session(&session.id).expect("the session").turns[0].clone();
                if turn.items.is_empty() {
                    Err(Box::new(turn))
                } else {
                    Ok(())
                }
            },
        );

        let answered = store.answer(&session.id, "ask", answer);
        replying.join().expect("the reply ends");

        let heard = driver.heard.lock().expect("what it heard").clone();
        let turn = store.session(&session.id).expect("the session").turns[0].clone();
        (heard, answered, turn)
    }

    #[test]
    fn an_answer_reaches_the_driver_whose_agent_waits_for_it() {
        let (heard, answered, turn) = answered_with(crate::driver::Answer::Allow);

        assert_eq!(answered, Ok(()));
        assert_eq!(
            heard,
            vec![Control::Answer {
                item_id: "ask".into(),
                answer: crate::driver::Answer::Allow,
                receipt: crate::driver::Receipt::new().0,
            }]
        );
        assert_eq!(turn.status, TurnStatus::Done);
    }

    #[test]
    fn a_denial_that_stops_the_reply_ends_the_turn_as_stopped() {
        let (_heard, _answered, turn) = answered_with(crate::driver::Answer::Deny);

        assert_eq!(turn.status, TurnStatus::Stopped);
    }

    #[test]
    fn an_answer_to_a_request_that_does_not_wait_is_refused() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        assert_eq!(
            store.answer(&session.id, "ask", crate::driver::Answer::Allow),
            Err(StoreError::NotWaiting)
        );
        assert_eq!(
            store.answer("session-99", "ask", crate::driver::Answer::Allow),
            Err(StoreError::UnknownSession)
        );
    }

    /// A driver that says nothing until the person does something, as a real agent waiting on a
    /// long tool does, and keeps what it was asked and told.
    struct Waiting {
        heard: std::sync::Mutex<Vec<Control>>,
        folder: std::sync::Mutex<Option<std::path::PathBuf>>,
    }

    impl AgentDriver for Waiting {
        fn reply(&self, request: ReplyRequest<'_>, _emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            *self.folder.lock().expect("the folder") = Some(request.folder.to_path_buf());
            if let Ok(control) = request
                .controls
                .recv_timeout(std::time::Duration::from_secs(10))
            {
                self.heard.lock().expect("what it heard").push(control);
            }
        }
    }

    #[test]
    fn stopping_reaches_a_driver_at_once_even_between_events() {
        let driver = Arc::new(Waiting {
            heard: std::sync::Mutex::new(Vec::new()),
            folder: std::sync::Mutex::new(None),
        });
        let store = Arc::new(store_with(driver.clone(), Arc::new(Recording::default())));
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hi").expect("a turn");
        let replying = {
            let (store, id) = (store.clone(), session.id.clone());
            std::thread::spawn(move || {
                store.stream_reply(&id, &turn, |_| true).expect("saved");
            })
        };
        crate::test_support::until(
            "the driver to be given the folder",
            std::time::Duration::from_secs(10),
            || {
                if driver.folder.lock().expect("the folder").is_some() {
                    Ok(())
                } else {
                    Err(store
                        .session(&session.id)
                        .expect("the session")
                        .turns
                        .clone())
                }
            },
        );

        store.stop_turn(&session.id).expect("stopped");
        replying.join().expect("the reply ends");

        assert_eq!(
            *driver.heard.lock().expect("what it heard"),
            vec![Control::Stop]
        );
        assert_eq!(
            driver.folder.lock().expect("the folder").as_deref(),
            Some(Path::new(r"C:\Playground")),
            "the driver works in the project's folder"
        );
        assert_eq!(
            store.session(&session.id).expect("the session").turns[0].status,
            TurnStatus::Stopped
        );
    }

    /// A store kept in `file`, as the app keeps one in its data folder.
    fn store_in(file: &Path) -> SessionStore {
        store_in_with(file, &agents())
    }

    /// A store kept in `file` whose sessions are answered by `agents`.
    fn store_in_with(file: &Path, agents: &Agents) -> SessionStore {
        let opened = SessionStore::open(
            file,
            &playground::describe(Path::new(r"C:\Playground")),
            agents,
        );
        assert!(opened.problem.is_none(), "{:?}", opened.problem);
        opened.store
    }

    /// Agents of which Claude is `claude`.
    fn with_claude(claude: Arc<dyn AgentDriver>) -> Agents {
        Agents { claude, ..agents() }
    }

    /// An agent that remembers a conversation when it answers, and notes the one it was given.
    #[derive(Default)]
    struct Conversing {
        given: std::sync::Mutex<Vec<Option<String>>>,
    }

    impl AgentDriver for Conversing {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            self.given
                .lock()
                .expect("given")
                .push(request.conversation.map(str::to_owned));
            let _ = (request.remember)("conversation-1");
            emit(TurnEvent::Finished {
                turn_id: request.turn_id.to_owned(),
            });
        }
    }

    /// An agent that notes whether it was let name the session, for each message.
    #[derive(Default)]
    struct Naming {
        asked: std::sync::Mutex<Vec<bool>>,
    }

    impl AgentDriver for Naming {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            self.asked.lock().expect("asked").push(request.names);
            emit(TurnEvent::Finished {
                turn_id: request.turn_id.to_owned(),
            });
        }
    }

    fn reply_to(store: &SessionStore, session: &str, prompt: &str) {
        let turn = store.start_turn(session, prompt).expect("a turn");
        store.stream_reply(session, &turn, |_| true).expect("saved");
    }

    #[test]
    fn only_the_first_message_of_a_session_the_person_did_not_name_lets_the_agent_name_it() {
        let agent = Arc::new(Naming::default());
        let store = store_with(Arc::new(DemoDriver::instant()), agent.clone());
        let named_by_its_message = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let named_by_the_person = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        store
            .rename(&named_by_the_person, "Chosen")
            .expect("renamed");

        reply_to(&store, &named_by_its_message, "First");
        reply_to(&store, &named_by_its_message, "Second");
        reply_to(&store, &named_by_the_person, "First");

        assert_eq!(
            *agent.asked.lock().expect("asked"),
            vec![true, false, false]
        );
    }

    #[test]
    fn a_session_the_person_gave_the_name_its_first_message_would_is_not_named_by_the_agent() {
        let agent = Arc::new(Naming::default());
        let store = store_with(Arc::new(DemoDriver::instant()), agent.clone());
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        store.rename(&session, "First").expect("renamed");

        reply_to(&store, &session, "First");

        assert_eq!(*agent.asked.lock().expect("asked"), vec![false]);
    }

    /// An agent that notes what it was told, for each message.
    #[derive(Default)]
    struct Told {
        told: std::sync::Mutex<Vec<String>>,
    }

    impl AgentDriver for Told {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            self.told
                .lock()
                .expect("told")
                .push(request.prompt.to_owned());
            emit(TurnEvent::Finished {
                turn_id: request.turn_id.to_owned(),
            });
        }
    }

    #[test]
    fn a_turn_keeps_what_the_person_typed_when_the_agent_is_told_something_else() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let agent = Arc::new(Told::default());
        let agents = Agents {
            demo: Arc::new(DemoDriver::instant()),
            claude: agent.clone(),
        };
        let id = {
            let store = store_in_with(&file, &agents);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            let turn = store
                .start_turn(&session.id, "/subtask draft the tests")
                .expect("a turn");

            store
                .stream_reply_telling(
                    &session.id,
                    &turn,
                    "Start a forked subagent to do this task: draft the tests",
                    |_| true,
                )
                .expect("saved");
            session.id
        };

        assert_eq!(
            *agent.told.lock().expect("told"),
            vec!["Start a forked subagent to do this task: draft the tests"]
        );
        let session = store_in_with(&file, &agents)
            .session(&id)
            .expect("the session");
        assert_eq!(session.turns[0].prompt, "/subtask draft the tests");
        assert_eq!(session.title.as_deref(), Some("/subtask draft the tests"));
    }

    #[test]
    fn an_agents_conversation_is_remembered_and_handed_back_after_the_store_is_opened_again() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let agent = Arc::new(Conversing::default());
        let id = {
            let store = store_in_with(&file, &with_claude(agent.clone()));
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            let turn = store.start_turn(&session.id, "First").expect("a turn");
            store
                .stream_reply(&session.id, &turn, |_| true)
                .expect("saved");
            session.id
        };

        let store = store_in_with(&file, &with_claude(agent.clone()));
        let turn = store.start_turn(&id, "Second").expect("a turn");
        store.stream_reply(&id, &turn, |_| true).expect("saved");

        assert_eq!(
            *agent.given.lock().expect("given"),
            vec![None, Some("conversation-1".to_owned())]
        );
    }

    #[test]
    fn a_file_of_the_first_version_is_brought_up_to_date_and_keeps_its_sessions() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        {
            let connection = rusqlite::Connection::open(&file).expect("the file");
            connection
                .execute_batch(crate::database::TABLES)
                .expect("the first version's tables");
            connection
                .execute_batch(
                    "INSERT INTO projects VALUES ('playground', 'playground', 'Playground', 'C:\\Playground', 0);
                     INSERT INTO sessions (id, project_id, agent, title, created_at, updated_at, used)
                     VALUES ('session-1', 'playground', 'claude', 'Kept', '2026-10-01T09:00:00Z', '2026-10-01T09:00:00Z', 1);
                     PRAGMA user_version = 1;",
                )
                .expect("a session of the first version");
        }

        let agent = Arc::new(Conversing::default());
        let store = store_in_with(&file, &with_claude(agent));

        let list = store.list();
        let sessions: Vec<_> = list
            .projects
            .iter()
            .flat_map(|listing| listing.sessions.iter())
            .collect();
        assert!(
            sessions
                .iter()
                .any(|session| session.title.as_deref() == Some("Kept")),
            "{list:#?}"
        );
        let turn = store.start_turn("session-1", "Hello").expect("a turn");
        store
            .stream_reply("session-1", &turn, |_| true)
            .expect("the conversation is saved in the new column");
        store
            .rename("session-1", "Renamed")
            .expect("whether the person chose the name is saved in the new column");
        let connection = rusqlite::Connection::open(&file).expect("the file");
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .expect("the version");
        assert_eq!(version, 13);
    }

    /// A file at `version` that says it is version 9, as Arden Code kept it while versions 10 and
    /// 11 were added and the version it wrote did not move.
    fn a_file_marked_9_at(file: &Path, version: usize) {
        let connection = rusqlite::Connection::open(file).expect("the file");
        connection
            .execute_batch(crate::database::TABLES)
            .expect("the first version's tables");
        for migration in &crate::database::MIGRATIONS[..version - 1] {
            connection.execute_batch(migration).expect("a migration");
        }
        connection
            .execute_batch(
                "INSERT INTO projects (id, kind, name, path, position)
                 VALUES ('playground', 'playground', 'Playground', 'C:\\Playground', 0);
                 INSERT INTO sessions (id, project_id, agent, title, created_at, updated_at, used)
                 VALUES ('session-1', 'playground', 'claude', 'Kept', '2026-10-01T09:00:00Z', '2026-10-01T09:00:00Z', 1);
                 PRAGMA user_version = 9;",
            )
            .expect("a session");
    }

    #[test]
    fn a_file_marked_9_is_brought_up_to_date_from_the_columns_it_has() {
        for version in [9, 10, 11] {
            let folder = tempfile::tempdir().expect("a temporary folder");
            let file = folder.path().join("sessions.db");
            a_file_marked_9_at(&file, version);

            let store = store_in_with(&file, &with_claude(Arc::new(Conversing::default())));

            assert_eq!(
                store.session("session-1").expect("kept").title.as_deref(),
                Some("Kept"),
                "version {version}"
            );
            let turn = store.start_turn("session-1", "Hello").expect("a turn");
            store
                .stream_reply("session-1", &turn, |_| true)
                .expect("the turn is saved in every column");
            let connection = rusqlite::Connection::open(&file).expect("the file");
            let marked: i64 = connection
                .pragma_query_value(None, "user_version", |row| row.get(0))
                .expect("the version");
            assert_eq!(marked, 13, "version {version}");
        }
    }

    /// An agent that gives the ids a rewind needs as it replies, as Claude does (ADR 0071).
    struct Rewindable;

    fn ids_of(turn_id: &str) -> RewindIds {
        RewindIds {
            message: Some(format!("{turn_id}-message")),
            last_entry: Some(format!("{turn_id}-last-entry")),
        }
    }

    impl AgentDriver for Rewindable {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            let turn_id = request.turn_id.to_owned();
            emit(TurnEvent::Rewindable {
                turn_id: turn_id.clone(),
                ids: ids_of(&turn_id),
            });
            emit(TurnEvent::Finished { turn_id });
        }
    }

    #[test]
    fn a_turn_keeps_the_ids_a_rewind_needs_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (session, turn) = {
            let store = store_in_with(&file, &with_claude(Arc::new(Rewindable)));
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            let turn = store.start_turn(&session.id, "hello").expect("a turn");
            store
                .stream_reply(&session.id, &turn, |_| true)
                .expect("answered");
            (session.id, turn.id)
        };

        let kept = store_in(&file).session(&session).expect("the session");

        assert_eq!(kept.turns[0].rewind, ids_of(&turn));
        assert!(kept.turns[0].can_rewind());
    }

    #[test]
    fn turns_from_a_file_of_the_version_before_the_ids_were_kept_cannot_be_rewound_to() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        {
            let connection = rusqlite::Connection::open(&file).expect("the file");
            connection
                .execute_batch(crate::database::TABLES)
                .expect("the first version's tables");
            for migration in &crate::database::MIGRATIONS[..6] {
                connection.execute_batch(migration).expect("a migration");
            }
            connection
                .execute_batch(
                    "INSERT INTO projects VALUES ('playground', 'playground', 'Playground', 'C:\\Playground', 0, 1);
                     INSERT INTO sessions (id, project_id, agent, title, created_at, updated_at, used)
                     VALUES ('session-1', 'playground', 'claude', 'Older', '2026-11-01T09:00:00Z', '2026-11-01T09:00:00Z', 1);
                     INSERT INTO turns VALUES ('turn-1', 'session-1', 0, 'Hello', '2026-11-01T09:00:00Z', 'done', '[]');
                     PRAGMA user_version = 7;",
                )
                .expect("a turn of version 7");
        }

        let store = store_in(&file);

        let older = store.session("session-1").expect("the session");
        assert_eq!(older.turns[0].prompt, "Hello");
        assert_eq!(older.turns[0].rewind, RewindIds::default());
        assert!(!older.turns[0].can_rewind());
    }

    #[test]
    fn claude_works_in_a_folder_only_once_the_person_trusts_it_and_the_trust_is_kept() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (project, claude) = {
            let store = store_in(&file);
            let project = store.open_folder(folder.path()).expect("a project");
            assert!(!project.trusted, "a folder starts untrusted");
            let claude = store
                .create_session(&project.id, AgentKind::Claude.into())
                .expect("a session");
            let demo = store
                .create_session(&project.id, AgentKind::Demo.into())
                .expect("a session");

            assert_eq!(
                store.start_turn(&claude.id, "Hello").map(|_| ()),
                Err(StoreError::NotTrusted)
            );
            assert!(
                store.start_turn(&demo.id, "Hello").is_ok(),
                "the Demo agent runs nothing of the project's"
            );
            store.trust_project(&project.id).expect("trusted");
            (project.id, claude.id)
        };

        let store = store_in(&file);
        let list = store.list();
        assert!(
            list.projects
                .iter()
                .any(|listing| listing.project.id == project && listing.project.trusted),
            "{list:#?}"
        );
        assert!(store.start_turn(&claude, "Hello").is_ok());
        assert_eq!(
            store.trust_project("folder-unknown"),
            Err(StoreError::UnknownProject)
        );
    }

    #[test]
    fn a_request_still_waiting_when_the_app_closes_comes_back_cancelled_with_its_failed_turn() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            let turn = store
                .start_turn(&session.id, "Run the tests")
                .expect("a turn");
            for item in [
                Item::Text {
                    id: "t-1".into(),
                    text: "I will run them.".into(),
                },
                Item::ToolCall {
                    id: "t-2".into(),
                    name: "Bash".into(),
                    input: "npm test".into(),
                    status: crate::model::ToolStatus::Running,
                    output: None,
                },
                Item::Approval {
                    id: "t-approval-1".into(),
                    tool_call_id: Some("t-2".into()),
                    action: crate::model::ApprovalAction::RunCommand,
                    subject: "npm test".into(),
                    detail: None,
                    rule: None,
                    folder: None,
                    state: ApprovalState::Waiting,
                },
            ] {
                store
                    .apply(
                        &session.id,
                        &TurnEvent::ItemAdded {
                            turn_id: turn.id.clone(),
                            item,
                        },
                    )
                    .expect("applied");
            }
            // Arden Code closes here, with the request still waiting.
            session.id
        };

        let store = store_in(&file);

        let turn = store.session(&id).expect("the session").turns[0].clone();
        assert_eq!(turn.status, TurnStatus::Failed);
        assert!(matches!(&turn.items[0], Item::Text { text, .. } if text == "I will run them."));
        assert!(matches!(
            &turn.items[1],
            Item::ToolCall {
                status: crate::model::ToolStatus::Stopped,
                ..
            }
        ));
        assert!(matches!(
            &turn.items[2],
            Item::Approval {
                state: ApprovalState::Cancelled,
                ..
            }
        ));
    }

    #[test]
    fn a_session_and_its_reply_are_there_when_the_store_is_opened_again() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            let turn = store
                .start_turn(&session.id, "Remember me")
                .expect("a turn");
            store
                .stream_reply(&session.id, &turn, |_| true)
                .expect("the reply is saved");
            session.id
        };

        let store = store_in(&file);

        let listed = &store.list().projects[0].sessions;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, id);
        assert_eq!(listed[0].title.as_deref(), Some("Remember me"));
        let session = store.session(&id).expect("the session");
        assert_eq!(session.turns.len(), 1);
        assert_eq!(session.turns[0].prompt, "Remember me");
        assert_eq!(session.turns[0].status, TurnStatus::Done);
        assert!(
            session.turns[0].items.iter().any(
                |item| matches!(item, Item::Text { text, .. } if text.contains("> Remember me"))
            )
        );
    }

    #[test]
    fn a_reply_cut_off_by_closing_the_app_comes_back_as_failed() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store
                .start_turn(&session.id, "Never answered")
                .expect("a turn");
            session.id
        };

        let store = store_in(&file);

        let session = store.session(&id).expect("the session");
        assert_eq!(session.turns[0].prompt, "Never answered");
        assert_eq!(session.turns[0].status, TurnStatus::Failed);
        assert!(
            store.start_turn(&id, "Again").is_ok(),
            "the session is free for the next message"
        );
    }

    #[test]
    fn ids_go_on_from_where_they_were_so_none_is_used_twice() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let mut earlier = Vec::new();
        {
            let store = store_in(&file);
            for _ in 0..3 {
                let session = store
                    .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                    .expect("a session");
                let turn = store.start_turn(&session.id, "hi").expect("a turn");
                earlier.push(session.id);
                earlier.push(turn.id);
            }
        }

        let store = store_in(&file);
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hi").expect("a turn");

        assert!(
            !earlier.contains(&session.id),
            "{} was used before",
            session.id
        );
        assert!(!earlier.contains(&turn.id), "{} was used before", turn.id);
    }

    #[test]
    fn the_session_written_in_last_is_listed_first() {
        let store = store();
        let older = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let newer = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        store.start_turn(&older.id, "Back to this").expect("a turn");

        let ids: Vec<String> = store.list().projects[0]
            .sessions
            .iter()
            .map(|session| session.id.clone())
            .collect();
        assert_eq!(ids, vec![older.id.clone(), newer.id]);
        let listed = &store.list().projects[0].sessions[0];
        assert!(listed.updated_at >= older.created_at);
    }

    #[test]
    fn the_list_says_each_sessions_model_and_how_many_turns_it_has() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let listed = &store.list().projects[0].sessions[0];
        assert_eq!((listed.model.clone(), listed.turns), (None, 0));

        store
            .set_model(&session.id, Some(Model::new("opus")))
            .expect("a model");
        reply_to(&store, &session.id, "First");
        reply_to(&store, &session.id, "Second");

        let listed = &store.list().projects[0].sessions[0];
        assert_eq!(
            (listed.model.clone(), listed.turns),
            (Some(Model::new("opus")), 2)
        );
    }

    #[test]
    fn the_list_counts_the_turns_of_a_session_not_opened_since_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            for prompt in ["One", "Two", "Three"] {
                reply_to(&store, &session.id, prompt);
            }
        }

        assert_eq!(store_in(&file).list().projects[0].sessions[0].turns, 3);
    }

    #[test]
    fn the_order_of_use_is_kept_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (older, newer) = {
            let store = store_in(&file);
            let older = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            let newer = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store.start_turn(&older.id, "Back to this").expect("a turn");
            (older.id, newer.id)
        };

        let ids: Vec<String> = store_in(&file).list().projects[0]
            .sessions
            .iter()
            .map(|session| session.id.clone())
            .collect();

        assert_eq!(ids, vec![older, newer]);
    }

    #[test]
    fn an_opened_folder_is_still_a_project_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let project = {
            let store = store_in(&file);
            let project = store
                .open_folder(Path::new(r"C:\Work\my-app"))
                .expect("a project");
            store
                .create_session(&project.id, AgentKind::Demo.into())
                .expect("a session");
            project
        };

        let listing = store_in(&file).list().projects;

        assert_eq!(listing.len(), 2);
        assert_eq!(listing[0].project.id, playground::PLAYGROUND_ID);
        assert_eq!(listing[1].project, project);
        assert_eq!(listing[1].sessions.len(), 1);
    }

    #[test]
    fn the_playground_is_where_it_is_on_this_start() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        drop(store_in(&file));

        let moved = SessionStore::open(
            &file,
            &playground::describe(Path::new(r"D:\Moved")),
            &agents(),
        );

        assert!(moved.problem.is_none());
        assert_eq!(moved.store.list().projects[0].project.path, r"D:\Moved");
    }

    #[test]
    fn a_file_that_cannot_be_read_is_set_aside_and_the_store_starts_empty() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        std::fs::write(&file, "this is not a database, it is a note").expect("a broken file");
        let now = OffsetDateTime::parse("2026-09-30T14:05:09Z", &Rfc3339).expect("a time");

        let opened = SessionStore::open_at(
            &file,
            &playground::describe(Path::new(r"C:\Playground")),
            now,
            &agents(),
        );

        let kept = folder.path().join("sessions.invalid-20260930-140509");
        let Some(OpenProblem::SetAside { kept_as, reason }) = opened.problem else {
            panic!("the file is set aside, not {:?}", opened.problem);
        };
        assert_eq!(kept_as, kept);
        assert!(!reason.is_empty());
        assert_eq!(
            std::fs::read_to_string(kept.join("sessions.db")).expect("the file is kept"),
            "this is not a database, it is a note"
        );
        let listing = opened.store.list().projects;
        assert_eq!(listing.len(), 1);
        assert!(listing[0].sessions.is_empty());
        // The new file is used from now on.
        let session = opened
            .store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        drop(opened.store);
        assert_eq!(
            store_in(&file).list().projects[0].sessions[0].id,
            session.id
        );
    }

    #[test]
    fn a_damaged_file_is_set_aside_with_the_files_sqlite_keeps_beside_it() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        std::fs::write(&file, "pages").expect("a file");
        std::fs::write(folder.path().join("sessions.db-wal"), "changes").expect("a log");
        std::fs::write(folder.path().join("sessions.db-shm"), "index").expect("an index");
        let now = OffsetDateTime::parse("2026-09-30T14:05:09Z", &Rfc3339).expect("a time");

        let kept_as = set_aside(&file, now).expect("set aside");

        assert_eq!(
            kept_as,
            folder.path().join("sessions.invalid-20260930-140509")
        );
        for (name, text) in [
            ("sessions.db", "pages"),
            ("sessions.db-wal", "changes"),
            ("sessions.db-shm", "index"),
        ] {
            assert_eq!(
                std::fs::read_to_string(kept_as.join(name)).expect("kept together"),
                text
            );
            assert!(!folder.path().join(name).exists(), "{name} went with them");
        }
    }

    #[test]
    fn setting_aside_that_stops_part_way_puts_back_what_it_moved() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        std::fs::write(&file, "main").expect("a file");
        std::fs::write(folder.path().join("sessions.db-wal"), "changes").expect("a log");
        let into = folder.path().join("kept");
        // Something in the way of the log, so it cannot follow the file.
        std::fs::create_dir_all(into.join("sessions.db-wal").join("in-the-way"))
            .expect("a folder in the way");

        let error = move_together(&file, &into).expect_err("the log cannot follow");

        assert_eq!(
            std::fs::read_to_string(&file).expect("back in place"),
            "main"
        );
        assert_eq!(
            std::fs::read_to_string(folder.path().join("sessions.db-wal")).expect("in place"),
            "changes"
        );
        assert!(error.to_string().contains("sessions.db"), "{error}");
    }

    /// Writes `sql` into the sessions file at `file`, as another program could.
    fn tamper(file: &Path, sql: &str) {
        let connection = rusqlite::Connection::open(file).expect("the file opens");
        connection.execute_batch(sql).expect("the change is made");
    }

    #[test]
    fn a_file_made_by_a_newer_arden_code_is_left_as_it_is() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        drop(store_in(&file));
        tamper(&file, "PRAGMA user_version = 99;");

        let opened = SessionStore::open(
            &file,
            &playground::describe(Path::new(r"C:\Playground")),
            &agents(),
        );
        opened
            .store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session works in memory");
        drop(opened.store);

        assert!(
            matches!(opened.problem, Some(OpenProblem::Newer { .. })),
            "{:?}",
            opened.problem
        );
        let connection = rusqlite::Connection::open(&file).expect("the file is in its place");
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .expect("a version");
        assert_eq!(version, 99);
        let sessions: i64 = connection
            .query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))
            .expect("the sessions");
        assert_eq!(sessions, 0, "nothing is written to it");
        assert_eq!(
            std::fs::read_dir(folder.path())
                .expect("the folder")
                .filter(|entry| entry
                    .as_ref()
                    .expect("an entry")
                    .file_name()
                    .to_string_lossy()
                    .starts_with("sessions.invalid"))
                .count(),
            0,
            "nothing is set aside"
        );
    }

    #[test]
    fn a_lost_or_broken_count_of_ids_never_gives_an_id_again() {
        for count in [
            "DELETE FROM meta WHERE key = 'last_id';",
            "UPDATE meta SET value = 'twelve' WHERE key = 'last_id';",
            "UPDATE meta SET value = '1' WHERE key = 'last_id';",
        ] {
            let folder = tempfile::tempdir().expect("a temporary folder");
            let file = folder.path().join("sessions.db");
            let first = {
                let store = store_in(&file);
                let session = store
                    .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                    .expect("a session");
                store
                    .add_finished_turns(&session.id, vec![("Hello".into(), Vec::new())])
                    .expect("a turn");
                session.id
            };
            tamper(&file, count);

            let store = store_in(&file);
            let second = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a second session");
            store
                .add_finished_turns(&second.id, vec![("Again".into(), Vec::new())])
                .expect("its turn");
            drop(store);

            assert_ne!(second.id, first, "{count}");
            let store = store_in(&file);
            let kept = store.session(&first).expect("the first session");
            assert_eq!(kept.turns.len(), 1, "{count}");
            assert_eq!(kept.turns[0].prompt, "Hello", "{count}");
            assert_eq!(store.list().projects[0].sessions.len(), 2, "{count}");
        }
    }

    /// Two sessions saved in `file`, the first with a turn, and the file open on its own.
    fn two_saved_sessions(file: &Path) -> (Database, Saved, String, String) {
        let (first, second) = {
            let store = store_in(file);
            let first = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store
                .add_finished_turns(&first.id, vec![("Hello".into(), Vec::new())])
                .expect("a turn");
            let second = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("another session");
            (first.id, second.id)
        };
        let mut database = Database::open(file).expect("the file opens");
        let saved = database
            .load(&playground::describe(Path::new(r"C:\Playground")))
            .expect("the file reads");
        (database, saved, first, second)
    }

    #[test]
    fn a_turn_is_never_written_over_a_turn_of_another_session() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (mut database, saved, first, second) = two_saved_sessions(&file);
        let mut stray = database.turns(&first).expect("its turns").remove(0);
        stray.prompt = "Written over".into();
        let other = saved
            .sessions
            .iter()
            .find(|saved| saved.session.id == second)
            .expect("the second session");

        let written = database.save_session_and_turns(
            &other.session,
            other.order,
            &[(0, &stray)],
            saved.last_id,
        );

        assert!(written.is_err());
        assert_eq!(
            database.turns(&first).expect("its turns")[0].prompt,
            "Hello"
        );
        assert!(database.turns(&second).expect("its turns").is_empty());
    }

    #[test]
    fn a_new_session_is_never_written_over_a_saved_one() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (mut database, saved, first, _) = two_saved_sessions(&file);
        let mut again = saved
            .sessions
            .iter()
            .find(|saved| saved.session.id == first)
            .expect("the first session")
            .session
            .clone();
        again.title = Some("Written over".into());

        let written = database.create_session(&again, Order::default(), saved.last_id);

        assert!(written.is_err());
        let saved = database
            .load(&playground::describe(Path::new(r"C:\Playground")))
            .expect("the file reads");
        let kept = saved
            .sessions
            .iter()
            .find(|saved| saved.session.id == first)
            .expect("the first session");
        assert_ne!(kept.session.title.as_deref(), Some("Written over"));
    }

    #[test]
    fn one_turn_that_cannot_be_read_leaves_the_others_readable() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store
                .add_finished_turns(
                    &session.id,
                    ["One", "Two", "Three"]
                        .into_iter()
                        .map(|prompt| (prompt.to_owned(), Vec::new()))
                        .collect(),
                )
                .expect("the turns");
            session.id
        };
        tamper(
            &file,
            "UPDATE turns SET items = 'not a list' WHERE position = 1;
             UPDATE turns SET status = 'unheard-of' WHERE position = 2;",
        );

        let session = store_in(&file).session(&id).expect("the session opens");

        assert_eq!(session.turns.len(), 3);
        assert_eq!(session.turns[0].prompt, "One");
        assert_eq!(session.turns[0].status, TurnStatus::Done);
        for turn in &session.turns[1..] {
            assert_eq!(turn.status, TurnStatus::Failed);
            let [Item::Error { message, code, .. }] = turn.items.as_slice() else {
                panic!("one error in its place, not {:?}", turn.items);
            };
            assert_eq!(*code, Some(ErrorCode::TurnUnreadable));
            assert!(message.contains(&turn.id), "{message}");
        }
        assert_eq!(session.turns[1].prompt, "Two");
        let connection = rusqlite::Connection::open(&file).expect("the file opens");
        let items: String = connection
            .query_row("SELECT items FROM turns WHERE position = 1", [], |row| {
                row.get(0)
            })
            .expect("the turn");
        assert_eq!(
            items, "not a list",
            "what could not be read is kept as it was"
        );
    }

    #[test]
    fn a_file_that_cannot_be_opened_leaves_the_sessions_in_memory() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        // A folder where the file should be: nothing can be opened or set aside there.
        let file = folder.path().join("sessions.db");
        std::fs::create_dir(&file).expect("a folder in the way");

        let opened = SessionStore::open(
            &file,
            &playground::describe(Path::new(r"C:\Playground")),
            &agents(),
        );

        assert!(
            matches!(opened.problem, Some(OpenProblem::NotSaving { .. })),
            "{:?}",
            opened.problem
        );
        let session = opened
            .store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session works in memory");
        assert_eq!(opened.store.list().projects[0].sessions[0].id, session.id);
    }

    #[test]
    fn finished_turns_added_at_once_are_there_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            let replies = (1..=500)
                .map(|number| {
                    (
                        format!("Message number {number}"),
                        vec![Item::Text {
                            id: format!("reply-{number}"),
                            text: format!("Reply number {number}"),
                        }],
                    )
                })
                .collect();
            store
                .add_finished_turns(&session.id, replies)
                .expect("the turns are written");
            session.id
        };

        let session = store_in(&file).session(&id).expect("the session");

        assert_eq!(session.title.as_deref(), Some("Message number 1"));
        assert_eq!(session.turns.len(), 500);
        assert_eq!(session.turns[499].prompt, "Message number 500");
        assert!(
            session
                .turns
                .iter()
                .all(|turn| turn.status == TurnStatus::Done)
        );
    }

    /// A finished turn with one file change, which opens to `body`.
    fn a_turn_changing_a_file(file: &Path, body: Option<ChangeBody>) -> String {
        let store = store_in(file);
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let change = Item::FileChange {
            id: "change".to_owned(),
            path: "src/main.ts".to_owned(),
            change: FileChangeKind::Modified,
            added: 1,
            removed: 1,
            body,
        };
        store
            .add_finished_turns(&session.id, vec![("Fix it".to_owned(), vec![change])])
            .expect("the turn is written");
        session.id
    }

    fn body_of_the_change(file: &Path, session: &str) -> Option<ChangeBody> {
        let session = store_in(file).session(session).expect("the session");
        match &session.turns[0].items[0] {
            Item::FileChange { body, .. } => body.clone(),
            other => panic!("not a file change: {other:#?}"),
        }
    }

    #[test]
    fn a_file_changes_lines_are_there_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let lines = ChangeBody::Lines {
            hunks: vec![Hunk {
                header: "@@ -1 +1 @@".to_owned(),
                lines: vec![
                    ChangeLine {
                        kind: LineKind::Removed,
                        text: "let a = 1;".to_owned(),
                    },
                    ChangeLine {
                        kind: LineKind::Added,
                        text: "let a = 2;".to_owned(),
                    },
                ],
            }],
        };
        let session = a_turn_changing_a_file(&file, Some(lines.clone()));

        assert_eq!(body_of_the_change(&file, &session), Some(lines));
    }

    #[test]
    fn a_file_change_saved_before_lines_were_kept_has_none() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let session = a_turn_changing_a_file(&file, None);
        rusqlite::Connection::open(&file)
            .expect("the file")
            .execute(
                r#"UPDATE turns SET items = '[{"type":"fileChange","id":"change","path":"src/main.ts","change":"modified","added":1,"removed":1}]'"#,
                [],
            )
            .expect("the turn as an older Arden Code wrote it");

        assert_eq!(body_of_the_change(&file, &session), None);
    }

    #[test]
    fn the_session_opened_last_is_remembered_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let second = {
            let store = store_in(&file);
            assert_eq!(store.last_open(), None, "nothing was opened yet");
            let first = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            let second = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store.remember_open(&second.id).expect("remembered");
            store.remember_open(&first.id).expect("remembered");
            store.remember_open(&second.id).expect("remembered");
            second.id
        };

        assert_eq!(store_in(&file).last_open(), Some(second));
    }

    #[test]
    fn a_session_that_does_not_exist_is_not_remembered() {
        let store = store();

        assert_eq!(
            store.remember_open("session-99"),
            Err(StoreError::UnknownSession)
        );
        assert_eq!(store.last_open(), None);
    }

    #[test]
    fn a_renamed_session_keeps_its_name_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store
                .rename(&session.id, "  The build fix  ")
                .expect("renamed");
            session.id
        };

        let store = store_in(&file);

        assert_eq!(
            store.list().projects[0].sessions[0].title.as_deref(),
            Some("The build fix"),
            "the name is trimmed"
        );
        assert_eq!(
            store.session(&id).expect("the session").title.as_deref(),
            Some("The build fix")
        );
    }

    #[test]
    fn a_renamed_session_keeps_its_name_when_its_first_message_is_sent() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        store.rename(&session.id, "Chosen name").expect("renamed");

        store
            .start_turn(&session.id, "The first message")
            .expect("a turn");

        assert_eq!(
            store
                .session(&session.id)
                .expect("the session")
                .title
                .as_deref(),
            Some("Chosen name")
        );
    }

    /// A session with its first message sent, and the name that message gave it.
    fn first_message(store: &SessionStore, prompt: &str) -> String {
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store.start_turn(&session.id, prompt).expect("a turn");
        session.id
    }

    fn title(store: &SessionStore, id: &str) -> Option<String> {
        store.session(id).expect("the session").title
    }

    /// Listens to what the store tells about its sessions. The answer reads what it was told so far.
    fn listen(store: &SessionStore) -> impl Fn() -> Vec<SessionEvent> {
        let told = Arc::new(Mutex::new(Vec::new()));
        let keep = told.clone();
        store.on_events(Arc::new(move |event| {
            keep.lock().expect("what it was told").push(event);
        }));
        move || told.lock().expect("what it was told").clone()
    }

    fn named(session_id: &str, title: &str) -> SessionEvent {
        SessionEvent::Named {
            session_id: session_id.to_owned(),
            title: title.to_owned(),
        }
    }

    fn mode_changed(session_id: &str, mode: PermissionMode) -> SessionEvent {
        SessionEvent::PermissionModeChanged {
            session_id: session_id.to_owned(),
            mode,
            refused: None,
        }
    }

    #[test]
    fn the_agent_names_a_session_whose_name_is_still_its_first_message() {
        let (store, _demo, claude) = recorded();
        let told = listen(&store);
        let id = first_message(&store, "Why does my login test time out on CI?");

        claude.report(&id, SessionChange::Named("Login test timeout in CI".into()));

        assert_eq!(told(), vec![named(&id, "Login test timeout in CI")]);
        assert_eq!(
            title(&store, &id).as_deref(),
            Some("Login test timeout in CI")
        );
        assert_eq!(
            store.list().projects[0].sessions[0].title.as_deref(),
            Some("Login test timeout in CI")
        );
    }

    #[test]
    fn a_session_the_person_named_keeps_its_name_when_the_agent_names_it() {
        let (store, _demo, claude) = recorded();
        let told = listen(&store);
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store.rename(&session.id, "Chosen name").expect("renamed");
        store
            .start_turn(&session.id, "The first message")
            .expect("a turn");

        claude.report(&session.id, SessionChange::Named("Something else".into()));

        assert_eq!(told(), Vec::new());
        assert_eq!(title(&store, &session.id).as_deref(), Some("Chosen name"));
    }

    #[test]
    fn a_session_renamed_after_its_first_message_keeps_that_name() {
        let (store, _demo, claude) = recorded();
        let told = listen(&store);
        let id = first_message(&store, "The first message");
        store
            .rename(&id, "Renamed while Claude thought")
            .expect("renamed");

        claude.report(&id, SessionChange::Named("Late name".into()));

        assert_eq!(told(), Vec::new());
        assert_eq!(
            title(&store, &id).as_deref(),
            Some("Renamed while Claude thought")
        );
    }

    #[test]
    fn a_session_the_person_renamed_to_the_name_its_first_message_gave_keeps_it() {
        let (store, _demo, claude) = recorded();
        let told = listen(&store);
        let id = first_message(&store, "The first message");
        store.rename(&id, "The first message").expect("renamed");

        claude.report(&id, SessionChange::Named("Late name".into()));

        assert_eq!(told(), Vec::new());
        assert_eq!(title(&store, &id).as_deref(), Some("The first message"));
    }

    #[test]
    fn a_name_the_person_chose_is_still_theirs_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let claude = Arc::new(Recording::default());
        let id = {
            let store = store_in_with(&file, &with_claude(claude.clone()));
            let id = first_message(&store, "The first message");
            store.rename(&id, "The first message").expect("renamed");
            id
        };
        let store = store_in_with(&file, &with_claude(claude.clone()));
        let told = listen(&store);

        claude.report(&id, SessionChange::Named("Late name".into()));

        assert_eq!(told(), Vec::new());
        assert_eq!(title(&store, &id).as_deref(), Some("The first message"));
    }

    #[test]
    fn a_name_from_the_agent_is_trimmed_and_an_empty_one_changes_nothing() {
        let (store, _demo, claude) = recorded();
        let told = listen(&store);
        let id = first_message(&store, "The first message");

        claude.report(&id, SessionChange::Named("   ".into()));
        assert_eq!(told(), Vec::new());
        assert_eq!(title(&store, &id).as_deref(), Some("The first message"));
        claude.report(&id, SessionChange::Named("  A name  ".into()));
        assert_eq!(told(), vec![named(&id, "A name")]);
        assert_eq!(title(&store, &id).as_deref(), Some("A name"));
    }

    #[test]
    fn a_name_needs_1_to_100_characters_after_trimming() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        assert_eq!(
            store.rename(&session.id, "   "),
            Err(StoreError::InvalidName)
        );
        assert_eq!(
            store.rename(&session.id, &"é".repeat(101)),
            Err(StoreError::InvalidName)
        );
        assert_eq!(store.rename(&session.id, &"é".repeat(100)), Ok(()));
        assert_eq!(
            store.rename("session-99", "A name"),
            Err(StoreError::UnknownSession)
        );
    }

    fn ids(sessions: &[SessionSummary]) -> Vec<&str> {
        sessions.iter().map(|session| session.id.as_str()).collect()
    }

    fn three_sessions(store: &SessionStore) -> [String; 3] {
        [(); 3].map(|()| {
            store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session")
                .id
        })
    }

    #[test]
    fn pinned_sessions_are_listed_apart_in_the_order_they_were_pinned() {
        let store = store();
        let [first, second, third] = three_sessions(&store);

        store.set_pinned(&third, true).expect("pinned");
        store.set_pinned(&first, true).expect("pinned");

        let list = store.list();
        assert_eq!(ids(&list.pinned), vec![third.as_str(), first.as_str()]);
        assert!(list.pinned.iter().all(|session| session.pinned));
        assert_eq!(
            ids(&list.projects[0].sessions),
            vec![second.as_str()],
            "a pinned session leaves its project's list"
        );
        assert!(store.session(&first).expect("the session").pinned);
    }

    #[test]
    fn pinning_a_pinned_session_again_keeps_its_place_and_unpinning_puts_it_back() {
        let store = store();
        let [first, second, third] = three_sessions(&store);
        store.set_pinned(&first, true).expect("pinned");
        store.set_pinned(&second, true).expect("pinned");

        store.set_pinned(&first, true).expect("pinned again");
        assert_eq!(
            ids(&store.list().pinned),
            vec![first.as_str(), second.as_str()]
        );

        store.set_pinned(&first, false).expect("unpinned");
        let list = store.list();
        assert_eq!(ids(&list.pinned), vec![second.as_str()]);
        assert_eq!(
            ids(&list.projects[0].sessions),
            vec![third.as_str(), first.as_str()]
        );
        assert!(!store.session(&first).expect("the session").pinned);
        assert_eq!(
            store.set_pinned("session-99", true),
            Err(StoreError::UnknownSession)
        );
    }

    #[test]
    fn pins_and_their_order_are_kept_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let [first, _, third] = {
            let store = store_in(&file);
            let sessions = three_sessions(&store);
            store.set_pinned(&sessions[2], true).expect("pinned");
            store.set_pinned(&sessions[0], true).expect("pinned");
            sessions
        };

        assert_eq!(
            ids(&store_in(&file).list().pinned),
            vec![third.as_str(), first.as_str()]
        );
    }

    #[test]
    fn a_deleted_session_is_gone_from_the_list_and_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let kept = {
            let store = store_in(&file);
            let [first, second, third] = three_sessions(&store);
            store.set_pinned(&third, true).expect("pinned");

            store.delete(&second).expect("deleted");
            store.delete(&third).expect("deleted");

            assert_eq!(
                ids(&store.list().projects[0].sessions),
                vec![first.as_str()]
            );
            assert!(store.list().pinned.is_empty());
            assert_eq!(store.session(&second), Err(StoreError::UnknownSession));
            assert_eq!(store.delete(&second), Err(StoreError::UnknownSession));
            first
        };

        let store = store_in(&file);
        assert_eq!(ids(&store.list().projects[0].sessions), vec![kept.as_str()]);
        assert!(store.list().pinned.is_empty());
    }

    #[test]
    fn the_text_of_a_deleted_session_does_not_stay_in_the_file() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let secret = "a note only this session ever held";
        let in_the_files = || {
            ["", "-wal"].iter().any(|ending| {
                let mut path = file.clone().into_os_string();
                path.push(ending);
                std::fs::read(&path).is_ok_and(|bytes| {
                    bytes
                        .windows(secret.len())
                        .any(|window| window == secret.as_bytes())
                })
            })
        };
        let store = store_in(&file);
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, secret).expect("a turn");
        store
            .stream_reply(&session.id, &turn, |_| true)
            .expect("saved");
        assert!(in_the_files(), "the text was written");

        store.delete(&session.id).expect("deleted");

        assert!(!in_the_files(), "the text was overwritten");
    }

    #[test]
    fn deleting_a_session_stops_its_reply() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");

        let mut heard = Vec::new();
        let saved = store.stream_reply(&session.id, &turn, |event| {
            heard.push(event.clone());
            if heard.len() == 2 {
                store.delete(&session.id).expect("deleted");
            }
            true
        });

        assert_eq!(saved, Ok(()));
        assert_eq!(
            heard.len(),
            3,
            "the reply stopped at the next event: {heard:?}"
        );
        assert!(matches!(heard.last(), Some(TurnEvent::Stopped { .. })));
        assert!(store.list().projects[0].sessions.is_empty());
    }

    #[test]
    fn a_deleted_session_is_not_remembered_as_the_last_one_opened() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store.remember_open(&session.id).expect("remembered");

            store.delete(&session.id).expect("deleted");

            assert_eq!(store.last_open(), None);
        }

        assert_eq!(store_in(&file).last_open(), None);
    }

    #[test]
    fn archived_sessions_leave_the_lists_and_are_listed_apart_the_last_archived_first() {
        let store = store();
        let [first, second, third] = three_sessions(&store);
        store.set_pinned(&first, true).expect("pinned");

        store.set_archived(&first, true).expect("archived");
        store.set_archived(&third, true).expect("archived");

        let list = store.list();
        assert_eq!(ids(&list.archived), vec![third.as_str(), first.as_str()]);
        assert!(list.pinned.is_empty(), "archiving unpins");
        assert_eq!(ids(&list.projects[0].sessions), vec![second.as_str()]);
        let archived = store.session(&first).expect("the session");
        assert!(archived.archived_at.is_some());
        assert!(!archived.pinned);

        store.set_archived(&first, false).expect("unarchived");

        let list = store.list();
        assert_eq!(ids(&list.archived), vec![third.as_str()]);
        assert!(list.pinned.is_empty(), "no pin comes back");
        assert_eq!(
            ids(&list.projects[0].sessions),
            vec![second.as_str(), first.as_str()]
        );
        assert_eq!(
            store.session(&first).expect("the session").archived_at,
            None
        );
    }

    #[test]
    fn undoing_an_archive_puts_the_session_back_where_it_was_pinned_too() {
        let store = store();
        let [first, second, third] = three_sessions(&store);
        store.set_pinned(&first, true).expect("pinned");
        store.set_pinned(&second, true).expect("pinned");
        let pinned = ids(&store.list().pinned)
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>();

        store.set_archived(&first, true).expect("archived");
        store.undo_archive(&first).expect("undone");

        let list = store.list();
        assert_eq!(ids(&list.pinned), pinned, "in its place among the pins");
        assert!(list.archived.is_empty());
        let session = store.session(&first).expect("the session");
        assert!(session.pinned);
        assert_eq!(session.archived_at, None);

        // A session that was not pinned comes back unpinned.
        store.set_archived(&third, true).expect("archived");
        store.undo_archive(&third).expect("undone");
        assert!(!store.session(&third).expect("the session").pinned);
        assert_eq!(ids(&store.list().pinned), pinned);
    }

    #[test]
    fn unarchiving_forgets_the_pin_so_a_later_undo_brings_none_back() {
        let store = store();
        let [first, ..] = three_sessions(&store);
        store.set_pinned(&first, true).expect("pinned");
        store.set_archived(&first, true).expect("archived");

        store.set_archived(&first, false).expect("unarchived");
        store.set_archived(&first, true).expect("archived again");
        store.undo_archive(&first).expect("undone");

        assert!(!store.session(&first).expect("the session").pinned);
        assert!(store.list().pinned.is_empty());
    }

    #[test]
    fn archiving_an_archived_session_again_keeps_its_place_and_date() {
        let store = store();
        let [first, second, _] = three_sessions(&store);
        store.set_archived(&first, true).expect("archived");
        store.set_archived(&second, true).expect("archived");
        let date = store.session(&first).expect("the session").archived_at;

        store.set_archived(&first, true).expect("archived again");

        assert_eq!(
            ids(&store.list().archived),
            vec![second.as_str(), first.as_str()]
        );
        assert_eq!(
            store.session(&first).expect("the session").archived_at,
            date
        );
    }

    #[test]
    fn archived_sessions_and_their_order_are_kept_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let [first, _, third] = {
            let store = store_in(&file);
            let sessions = three_sessions(&store);
            store.set_archived(&sessions[0], true).expect("archived");
            store.set_archived(&sessions[2], true).expect("archived");
            sessions
        };

        let store = store_in(&file);

        assert_eq!(
            ids(&store.list().archived),
            vec![third.as_str(), first.as_str()]
        );
        assert!(
            store
                .session(&first)
                .expect("the session")
                .archived_at
                .is_some()
        );
    }

    #[test]
    fn an_archived_session_takes_no_message_name_or_pin_until_it_is_unarchived() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        store.set_archived(&session.id, true).expect("archived");

        assert_eq!(
            store.start_turn(&session.id, "hello"),
            Err(StoreError::Archived)
        );
        assert_eq!(
            store.rename(&session.id, "A name"),
            Err(StoreError::Archived)
        );
        assert_eq!(
            store.set_pinned(&session.id, true),
            Err(StoreError::Archived)
        );

        store.set_archived(&session.id, false).expect("unarchived");
        assert!(store.start_turn(&session.id, "hello").is_ok());
    }

    #[test]
    fn archiving_a_session_stops_its_reply() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");

        let mut heard = Vec::new();
        store
            .stream_reply(&session.id, &turn, |event| {
                heard.push(event.clone());
                if heard.len() == 2 {
                    store.set_archived(&session.id, true).expect("archived");
                }
                true
            })
            .expect("saved");

        assert!(matches!(heard.last(), Some(TurnEvent::Stopped { .. })));
        let saved = store.session(&session.id).expect("the session");
        assert_eq!(saved.turns[0].status, TurnStatus::Stopped);
        assert!(saved.archived_at.is_some());
    }

    #[test]
    fn an_archived_session_is_not_opened_again_at_the_next_start() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        store.remember_open(&session.id).expect("remembered");

        store.set_archived(&session.id, true).expect("archived");

        assert_eq!(store.last_open(), None);
    }

    #[test]
    fn a_linked_session_starts_empty_in_the_same_project_with_the_same_agent_and_links_back() {
        let store = store();
        let project = store
            .open_folder(Path::new(r"C:\Work\my-app"))
            .expect("a project");
        let original = store
            .create_session(&project.id, AgentKind::Demo.into())
            .expect("a session");
        store
            .start_turn(&original.id, "The first part")
            .expect("a turn");

        let linked = store
            .create_linked_session(&original.id)
            .expect("a linked session");

        assert_ne!(linked.id, original.id);
        assert_eq!(linked.project_id, project.id);
        assert_eq!(linked.agent, AgentKind::Demo);
        assert_eq!(linked.linked_from.as_deref(), Some(original.id.as_str()));
        assert_eq!(linked.title, None);
        let session = store.session(&linked.id).expect("the session");
        assert!(session.turns.is_empty(), "nothing is copied");
        assert_eq!(session.linked_from.as_deref(), Some(original.id.as_str()));
        assert_eq!(
            store.list().projects[1].sessions[0].id,
            linked.id,
            "the newest is listed first"
        );
        assert_eq!(
            store.create_linked_session("session-99"),
            Err(StoreError::UnknownSession)
        );
    }

    #[test]
    fn links_are_kept_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (original, linked) = {
            let store = store_in(&file);
            let original = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            let linked = store
                .create_linked_session(&original.id)
                .expect("a linked session");
            (original.id, linked.id)
        };

        let store = store_in(&file);

        assert_eq!(
            store.session(&linked).expect("the session").linked_from,
            Some(original)
        );
    }

    #[test]
    fn a_session_s_effort_is_kept_inherited_and_waits_while_a_reply_runs() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (first, next) = {
            let store = store_in(&file);
            let first = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            assert_eq!(store.session(&first.id).expect("it").effort, None);
            store
                .set_effort(&first.id, Some(Effort::ExtraHigh))
                .expect("chosen");
            store.start_turn(&first.id, "hello").expect("a turn");
            assert_eq!(
                store.set_effort(&first.id, Some(Effort::Low)),
                Err(StoreError::TurnRunning)
            );
            store.stop_turn(&first.id).expect("stopped");
            let next = store
                .create_session(
                    playground::PLAYGROUND_ID,
                    store.new_session(playground::PLAYGROUND_ID, None, true),
                )
                .expect("a session");
            let linked = store.create_linked_session(&first.id).expect("linked");
            assert_eq!(
                store.session(&linked.id).expect("it").effort,
                Some(Effort::ExtraHigh)
            );
            (first.id, next.id)
        };

        let store = store_in(&file);
        assert_eq!(
            store.session(&first).expect("it").effort,
            Some(Effort::ExtraHigh)
        );
        assert_eq!(
            store.session(&next).expect("it").effort,
            Some(Effort::ExtraHigh)
        );
    }

    /// An agent that reports how full its context window is once its reply has ended (ADR 0044).
    struct Reporting(ContextWindow);

    impl AgentDriver for Reporting {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            let turn_id = request.turn_id.to_owned();
            emit(TurnEvent::Finished {
                turn_id: turn_id.clone(),
            });
            emit(TurnEvent::ContextWindowChanged {
                turn_id,
                context_window: self.0.clone(),
            });
        }
    }

    fn two_thirds_full() -> ContextWindow {
        ContextWindow {
            used: 130_000,
            size: 200_000,
            percent: 65,
            compacts_at: Some(167_000),
            parts: vec![ContextPart {
                name: "Messages".into(),
                tokens: 120_000,
                kind: ContextPartKind::Used,
            }],
        }
    }

    #[test]
    fn a_session_keeps_how_full_its_context_window_is_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in_with(&file, &with_claude(Arc::new(Reporting(two_thirds_full()))));
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            assert_eq!(
                store.session(&session.id).expect("it").context_window,
                None,
                "none until the agent reports one"
            );
            let turn = store.start_turn(&session.id, "hello").expect("a turn");
            store
                .stream_reply(&session.id, &turn, |_| true)
                .expect("answered");
            let kept = store.session(&session.id).expect("it");
            assert_eq!(kept.context_window, Some(two_thirds_full()));
            assert_eq!(
                kept.turns[0].status,
                TurnStatus::Done,
                "the report after the reply finished leaves it finished"
            );
            session.id
        };

        assert_eq!(
            store_in(&file)
                .session(&id)
                .expect("the session")
                .context_window,
            Some(two_thirds_full())
        );
    }

    #[test]
    fn a_context_report_for_a_turn_the_session_no_longer_has_changes_nothing() {
        let store = store_with(
            Arc::new(DemoDriver::instant()),
            Arc::new(Reporting(two_thirds_full())),
        );
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        // Late, from a turn rewound away since.
        store
            .apply(
                &session.id,
                &TurnEvent::ContextWindowChanged {
                    turn_id: "turn-rewound".into(),
                    context_window: two_thirds_full(),
                },
            )
            .expect("applied");

        assert_eq!(store.session(&session.id).expect("it").context_window, None);
    }

    #[test]
    fn a_session_s_model_is_kept_after_a_restart_and_can_change_between_turns() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            assert_eq!(
                store.session(&session.id).expect("it").model,
                None,
                "Default at first"
            );
            store
                .set_model(&session.id, Some(Model::new("opus")))
                .expect("chosen");
            let turn = store.start_turn(&session.id, "hello").expect("a turn");
            store
                .stream_reply(&session.id, &turn, |_| true)
                .expect("answered");
            store
                .set_model(&session.id, Some(Model::new("sonnet")))
                .expect("changed after a message");
            session.id
        };

        assert_eq!(
            store_in(&file).session(&id).expect("the session").model,
            Some(Model::new("sonnet"))
        );
    }

    #[test]
    fn the_model_does_not_change_while_a_reply_runs_or_in_an_archived_session() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store.start_turn(&session.id, "hello").expect("a turn");

        assert_eq!(
            store.set_model(&session.id, Some(Model::new("opus"))),
            Err(StoreError::TurnRunning)
        );
        store.stop_turn(&session.id).expect("stopped");
        store.set_archived(&session.id, true).expect("archived");
        assert_eq!(
            store.set_model(&session.id, Some(Model::new("opus"))),
            Err(StoreError::Archived)
        );
        assert_eq!(
            store.set_model("session-99", None),
            Err(StoreError::UnknownSession)
        );
    }

    #[test]
    fn a_new_session_takes_the_model_effort_and_mode_of_the_session_its_agent_comes_from() {
        let store = store();
        let earlier = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store
            .set_model(&earlier.id, Some(Model::new("opus")))
            .expect("chosen");
        store
            .set_effort(&earlier.id, Some(Effort::High))
            .expect("chosen");
        store
            .set_permission_mode(&earlier.id, PermissionMode::Plan)
            .expect("chosen");
        let project = store
            .open_folder(Path::new(r"C:\Work\app"))
            .expect("a project");

        let inherited = NewSession {
            agent: AgentKind::Claude,
            model: Some(Model::new("opus")),
            effort: Some(Effort::High),
            permission_mode: PermissionMode::Plan,
        };
        assert_eq!(
            store.new_session(playground::PLAYGROUND_ID, None, false),
            inherited
        );
        assert_eq!(
            store.new_session(&project.id, Some(AgentKind::Claude), false),
            inherited,
            "from the latest session anywhere, when it has the agent asked for"
        );
        assert_eq!(
            store.new_session(playground::PLAYGROUND_ID, Some(AgentKind::Demo), true),
            NewSession::from(AgentKind::Demo),
            "another agent starts on its Default, in Manual"
        );
    }

    #[test]
    fn a_session_starts_with_what_was_chosen_and_keeps_it_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let chosen = NewSession {
            agent: AgentKind::Claude,
            model: Some(Model::new("sonnet")),
            effort: Some(Effort::Max),
            permission_mode: PermissionMode::AcceptEdits,
        };
        let id = store_in(&file)
            .create_session(playground::PLAYGROUND_ID, chosen.clone())
            .expect("a session")
            .id;

        let session = store_in(&file).session(&id).expect("the session");

        assert_eq!(
            NewSession {
                agent: session.agent,
                model: session.model,
                effort: session.effort,
                permission_mode: session.permission_mode,
            },
            chosen
        );
    }

    #[test]
    fn a_session_cannot_start_in_bypass_permissions_while_it_is_not_allowed() {
        let store = store();
        let bypassing = NewSession {
            permission_mode: PermissionMode::BypassPermissions,
            ..AgentKind::Claude.into()
        };

        assert_eq!(
            store.create_session(playground::PLAYGROUND_ID, bypassing.clone()),
            Err(StoreError::BypassNotAllowed)
        );
        assert!(
            store
                .list()
                .projects
                .iter()
                .all(|listing| listing.sessions.is_empty())
        );

        store.allow_bypass_permissions(true);
        let session = store
            .create_session(playground::PLAYGROUND_ID, bypassing)
            .expect("a session");
        assert_eq!(
            store.session(&session.id).expect("it").permission_mode,
            PermissionMode::BypassPermissions
        );
    }

    #[test]
    fn a_session_starts_in_manual_and_keeps_the_permission_mode_chosen_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            assert_eq!(
                store.session(&session.id).expect("it").permission_mode,
                PermissionMode::Manual
            );
            store
                .set_permission_mode(&session.id, PermissionMode::AcceptEdits)
                .expect("chosen");
            session.id
        };

        assert_eq!(
            store_in(&file)
                .session(&id)
                .expect("the session")
                .permission_mode,
            PermissionMode::AcceptEdits
        );
    }

    #[test]
    fn the_permission_mode_can_change_while_a_reply_runs_but_not_in_an_archived_session() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store.start_turn(&session.id, "hello").expect("a turn");

        store
            .set_permission_mode(&session.id, PermissionMode::Plan)
            .expect("changed during the reply");
        assert_eq!(
            store.session(&session.id).expect("it").permission_mode,
            PermissionMode::Plan
        );
        store.stop_turn(&session.id).expect("stopped");
        store.set_archived(&session.id, true).expect("archived");
        assert_eq!(
            store.set_permission_mode(&session.id, PermissionMode::Auto),
            Err(StoreError::Archived)
        );
    }

    #[test]
    fn bypass_permissions_is_refused_while_it_is_not_allowed() {
        let store = store();
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        assert_eq!(
            store.set_permission_mode(&session.id, PermissionMode::BypassPermissions),
            Err(StoreError::BypassNotAllowed)
        );
        assert_eq!(
            store.session(&session.id).expect("it").permission_mode,
            PermissionMode::Manual
        );
        assert_eq!(
            store.set_permission_mode("no-such-session", PermissionMode::BypassPermissions),
            Err(StoreError::UnknownSession),
            "a session that is not there is said first"
        );
    }

    #[test]
    fn bypass_permissions_can_be_chosen_while_allowed_and_turning_it_off_moves_its_sessions_to_manual()
     {
        let (store, demo, claude) = recorded();
        let told = listen(&store);
        let bypassed = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        let planning = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("another session");
        store.allow_bypass_permissions(true);
        store
            .set_permission_mode(&bypassed.id, PermissionMode::BypassPermissions)
            .expect("allowed");
        store
            .set_permission_mode(&planning.id, PermissionMode::Plan)
            .expect("chosen");

        store.allow_bypass_permissions(false);

        assert_eq!(
            told(),
            vec![mode_changed(&bypassed.id, PermissionMode::Manual)]
        );
        assert_eq!(
            claude.heard(),
            vec![
                Heard::Bypass(true),
                Heard::Mode(bypassed.id.clone(), PermissionMode::BypassPermissions),
                Heard::Mode(planning.id.clone(), PermissionMode::Plan),
                Heard::Bypass(false),
                Heard::Mode(bypassed.id.clone(), PermissionMode::Manual),
            ]
        );
        assert_eq!(
            demo.heard(),
            vec![Heard::Bypass(true), Heard::Bypass(false)]
        );
        assert_eq!(
            store.session(&bypassed.id).expect("it").permission_mode,
            PermissionMode::Manual
        );
        assert_eq!(
            store.session(&planning.id).expect("it").permission_mode,
            PermissionMode::Plan
        );
        assert_eq!(
            store.set_permission_mode(&bypassed.id, PermissionMode::BypassPermissions),
            Err(StoreError::BypassNotAllowed)
        );
    }

    #[test]
    fn a_new_session_takes_the_permission_mode_of_the_project_s_latest_session_but_never_bypass() {
        let (store, _demo, claude) = recorded();
        let first = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store
            .set_permission_mode(&first.id, PermissionMode::Plan)
            .expect("chosen");

        let mode = || {
            store
                .new_session(playground::PLAYGROUND_ID, None, true)
                .permission_mode
        };
        assert_eq!(mode(), PermissionMode::Plan);
        let second = store
            .create_session(
                playground::PLAYGROUND_ID,
                store.new_session(playground::PLAYGROUND_ID, None, true),
            )
            .expect("a later session");
        assert_eq!(
            store.session(&second.id).expect("it").permission_mode,
            PermissionMode::Plan
        );

        // Claude Code can report Bypass permissions, but no session inherits it.
        claude.report(
            &second.id,
            SessionChange::PermissionMode(PermissionMode::BypassPermissions),
        );
        assert_eq!(mode(), PermissionMode::Manual);
        let linked = store.create_linked_session(&second.id).expect("linked");
        assert_eq!(
            store.session(&linked.id).expect("it").permission_mode,
            PermissionMode::Manual
        );
    }

    #[test]
    fn a_mode_the_agent_reports_is_kept_and_saying_it_again_changes_nothing() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let claude = Arc::new(Recording::default());
            let store = store_in_with(&file, &with_claude(claude.clone()));
            let told = listen(&store);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session");
            store.start_turn(&session.id, "plan it").expect("a turn");

            claude.report(
                &session.id,
                SessionChange::PermissionMode(PermissionMode::Plan),
            );
            assert_eq!(
                told(),
                vec![mode_changed(&session.id, PermissionMode::Plan)],
                "followed during the reply"
            );
            claude.report(
                &session.id,
                SessionChange::PermissionMode(PermissionMode::Plan),
            );
            assert_eq!(told().len(), 1, "the same mode again changes nothing");
            session.id
        };

        assert_eq!(
            store_in(&file)
                .session(&id)
                .expect("the session")
                .permission_mode,
            PermissionMode::Plan
        );
    }

    #[test]
    fn a_mode_the_agent_refuses_is_told_with_its_reason_and_the_mode_it_kept() {
        let (store, _demo, claude) = recorded();
        let told = listen(&store);
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");

        claude.report(
            &session.id,
            SessionChange::PermissionModeRefused {
                kept: PermissionMode::Manual,
                reason: "Auto mode is not available on this plan".into(),
            },
        );

        assert_eq!(
            told(),
            vec![SessionEvent::PermissionModeChanged {
                session_id: session.id.clone(),
                mode: PermissionMode::Manual,
                refused: Some("Auto mode is not available on this plan".into()),
            }],
            "told although the mode it kept is the one the session had"
        );
        assert_eq!(
            store.session(&session.id).expect("it").permission_mode,
            PermissionMode::Manual
        );
    }

    #[test]
    fn a_linked_session_takes_the_model_of_the_one_it_started_from() {
        let store = store();
        let original = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session");
        store
            .set_model(&original.id, Some(Model::new("haiku")))
            .expect("chosen");
        store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a later session");
        store
            .set_model(
                &store.list().projects[0].sessions[0].id,
                Some(Model::new("opus")),
            )
            .expect("chosen");

        let linked = store.create_linked_session(&original.id).expect("linked");

        assert_eq!(
            store.session(&linked.id).expect("it").model,
            Some(Model::new("haiku"))
        );
    }

    #[test]
    fn removing_a_project_removes_it_and_all_its_sessions_also_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let work = tempfile::tempdir().expect("a project folder");
        let (kept, removed) = {
            let store = store_in(&file);
            let kept = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            let project = store.open_folder(work.path()).expect("a project");
            store.trust_project(&project.id).expect("trusted");
            let [plain, pinned, archived] = [(); 3].map(|()| {
                store
                    .create_session(&project.id, AgentKind::Demo.into())
                    .expect("a session")
                    .id
            });
            store.start_turn(&plain, "hello").expect("a turn");
            store.set_pinned(&pinned, true).expect("pinned");
            store.set_archived(&archived, true).expect("archived");
            store.remember_open(&plain).expect("remembered");

            let mut removed = store.remove_project(&project.id).expect("removed");
            removed.sort();

            let mut expected = vec![plain, pinned, archived];
            expected.sort();
            assert_eq!(removed, expected, "it says which sessions went");
            assert_eq!(
                store.list().projects.len(),
                1,
                "only the Playground is left"
            );
            assert!(store.list().pinned.is_empty());
            assert!(store.list().archived.is_empty());
            assert_eq!(store.last_open(), None);
            assert_eq!(
                store.remove_project(&project.id),
                Err(StoreError::UnknownProject)
            );
            (kept.id, removed)
        };

        let store = store_in(&file);
        assert_eq!(store.list().projects.len(), 1);
        assert_eq!(ids(&store.list().projects[0].sessions), vec![kept.as_str()]);
        for id in &removed {
            assert_eq!(store.session(id), Err(StoreError::UnknownSession));
        }
        let again = store.open_folder(work.path()).expect("the folder again");
        assert!(!again.trusted, "a folder opened again is asked about again");
    }

    #[test]
    fn the_projects_keep_their_order_after_one_is_removed_and_another_opened() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let names = |store: &SessionStore| -> Vec<String> {
            store
                .list()
                .projects
                .iter()
                .map(|listing| listing.project.name.clone())
                .collect()
        };
        {
            let store = store_in(&file);
            let first = store.open_folder(&work("first")).expect("a project");
            store.open_folder(&work("second")).expect("a project");
            store.remove_project(&first.id).expect("removed");
            store.open_folder(&work("third")).expect("a project");
            assert_eq!(names(&store), ["Playground", "second", "third"]);
        }

        assert_eq!(names(&store_in(&file)), ["Playground", "second", "third"]);
    }

    #[test]
    fn the_playground_cannot_be_removed() {
        let store = store();
        store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");

        assert_eq!(
            store.remove_project(playground::PLAYGROUND_ID),
            Err(StoreError::Playground)
        );
        assert_eq!(store.list().projects[0].sessions.len(), 1);
        assert_eq!(
            store.remove_project("project-99"),
            Err(StoreError::UnknownProject)
        );
    }

    #[test]
    fn removing_a_project_stops_a_reply_in_it_and_drops_links_to_its_sessions() {
        let store = store();
        let project = store
            .open_folder(Path::new(r"C:\Work\my-app"))
            .expect("a project");
        let session = store
            .create_session(&project.id, AgentKind::Demo.into())
            .expect("a session");
        let elsewhere = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        let linked = store
            .create_linked_session(&session.id)
            .expect("a linked session");
        store
            .set_project(&linked.id, playground::PLAYGROUND_ID)
            .expect("moved");
        let turn = store.start_turn(&session.id, "hello").expect("a turn");

        let mut heard = Vec::new();
        let saved = store.stream_reply(&session.id, &turn, |event| {
            heard.push(event.clone());
            if heard.len() == 2 {
                store.remove_project(&project.id).expect("removed");
            }
            true
        });

        assert_eq!(saved, Ok(()));
        assert!(matches!(heard.last(), Some(TurnEvent::Stopped { .. })));
        assert_eq!(
            store.session(&linked.id).expect("the session").linked_from,
            None
        );
        assert!(store.session(&elsewhere.id).is_ok());
    }

    #[test]
    fn deleting_the_session_a_link_points_to_drops_the_link() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let linked = {
            let store = store_in(&file);
            let original = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            let linked = store
                .create_linked_session(&original.id)
                .expect("a linked session");

            store.delete(&original.id).expect("deleted");

            assert_eq!(
                store.session(&linked.id).expect("the session").linked_from,
                None
            );
            assert_eq!(store.list().projects[0].sessions[0].linked_from, None);
            linked.id
        };

        assert_eq!(
            store_in(&file)
                .session(&linked)
                .expect("the session")
                .linked_from,
            None
        );
    }

    #[test]
    fn an_archived_session_can_start_a_linked_session() {
        let store = store();
        let original = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session");
        store.set_archived(&original.id, true).expect("archived");

        let linked = store
            .create_linked_session(&original.id)
            .expect("a linked session");

        assert_eq!(linked.linked_from.as_deref(), Some(original.id.as_str()));
        assert!(store.start_turn(&linked.id, "Carry on").is_ok());
    }

    #[test]
    fn events_for_things_that_are_gone_are_ignored() {
        let store = store();

        assert_eq!(
            store.apply(
                "session-99",
                &TurnEvent::Finished {
                    turn_id: "turn-1".into(),
                },
            ),
            Ok(())
        );
    }

    /// What a reply was given to carry on in (ADR 0076).
    #[derive(Debug, Clone, PartialEq, Eq)]
    struct Given {
        conversation: Option<String>,
        resume_at: Option<String>,
        copied: bool,
    }

    /// An agent that answers as Claude does: it gives the ids a rewind needs, and remembers a
    /// conversation named after the session. It notes what each reply was given to carry on in. A
    /// message that says "stopped" is stopped before Claude answers, so it keeps no entry of an
    /// answer; one that says "reset" moves to a new conversation, named "…-conversation-2".
    #[derive(Default)]
    struct Copyable {
        given: Mutex<Vec<Given>>,
    }

    impl Copyable {
        fn given(&self) -> Vec<Given> {
            self.given.lock().expect("given").clone()
        }
    }

    impl AgentDriver for Copyable {
        fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
            self.given.lock().expect("given").push(Given {
                conversation: request.conversation.map(str::to_owned),
                resume_at: request.resume_at.map(str::to_owned),
                copied: request.copied,
            });
            let turn_id = request.turn_id.to_owned();
            let (stopped, reset) = (
                request.prompt.contains("stopped"),
                request.prompt.contains("reset"),
            );
            if reset {
                emit(TurnEvent::ItemAdded {
                    turn_id: turn_id.clone(),
                    item: Item::Status {
                        id: format!("{turn_id}-new-conversation"),
                        kind: StatusKind::NewConversation,
                    },
                });
            }
            let mut ids = ids_of(&turn_id);
            if stopped {
                ids.last_entry = None;
            }
            emit(TurnEvent::Rewindable {
                turn_id: turn_id.clone(),
                ids,
            });
            // Claude carries on the conversation it was given, but in a copy of it once copied.
            let named = format!("{}-conversation", request.session_id);
            let conversation = match request.conversation {
                _ if reset => format!("{named}-2"),
                Some(given) if !request.copied => given.to_owned(),
                _ => named,
            };
            (request.remember)(&conversation);
            emit(if stopped {
                TurnEvent::Stopped { turn_id }
            } else {
                TurnEvent::Finished { turn_id }
            });
        }
    }

    /// The ids of the sessions listed in the projects, neither pinned nor archived.
    fn listed(store: &SessionStore) -> Vec<String> {
        store
            .list()
            .projects
            .iter()
            .flat_map(|listing| listing.sessions.iter().map(|session| session.id.clone()))
            .collect()
    }

    /// A Claude session in the Playground, answered once for each message.
    fn answered(store: &SessionStore, messages: &[&str]) -> String {
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        for message in messages {
            let turn = store.start_turn(&session, message).expect("a turn");
            store
                .stream_reply(&session, &turn, |_| true)
                .expect("answered");
        }
        session
    }

    #[test]
    fn a_copy_is_a_linked_session_with_the_turns_and_choices_of_the_original() {
        let store = store_with(
            Arc::new(DemoDriver::instant()),
            Arc::new(Copyable::default()),
        );
        let original = answered(&store, &["Fix the build", "Now the tests"]);
        store.rename(&original, "Build fixes").expect("named");
        store.set_pinned(&original, true).expect("pinned");
        store
            .set_model(&original, Some(Model::new("opus")))
            .expect("a model");
        store
            .set_effort(&original, Some(Effort::High))
            .expect("an effort");
        store
            .set_permission_mode(&original, PermissionMode::AcceptEdits)
            .expect("a mode");

        let copy = store.copy_session(&original, None).expect("a copy");

        assert_eq!(copy.linked_from.as_deref(), Some(original.as_str()));
        // The page names it "… (copy)" in the person's language; the store keeps the name as it is.
        assert_eq!(copy.title.as_deref(), Some("Build fixes"));
        assert!(!copy.pinned);
        let (from, to) = (
            store.session(&original).expect("it"),
            store.session(&copy.id).expect("the copy"),
        );
        assert_eq!(to.project_id, from.project_id);
        assert_eq!(to.agent, AgentKind::Claude);
        assert_eq!(to.model, Some(Model::new("opus")));
        assert_eq!(to.effort, Some(Effort::High));
        assert_eq!(to.permission_mode, PermissionMode::AcceptEdits);
        let prompts = |session: &Session| -> Vec<String> {
            session
                .turns
                .iter()
                .map(|turn| turn.prompt.clone())
                .collect()
        };
        assert_eq!(prompts(&to), ["Fix the build", "Now the tests"]);
        assert_eq!(to.turns[0].items, from.turns[0].items);
        assert_eq!(
            to.turns[1].rewind, from.turns[1].rewind,
            "a rewind works in the copy"
        );
        assert!(
            to.turns
                .iter()
                .all(|turn| from.turns.iter().all(|other| other.id != turn.id)),
            "each copied turn has an id of its own"
        );
        let named = store
            .copy_session(&original, Some("Try tabs"))
            .expect("a named copy");
        assert_eq!(named.title.as_deref(), Some("Try tabs"));
    }

    #[test]
    fn a_copy_carries_on_in_a_copy_of_the_original_conversation_cut_at_its_last_turn() {
        let claude = Arc::new(Copyable::default());
        let store = store_with(Arc::new(DemoDriver::instant()), claude.clone());
        let original = answered(&store, &["Fix the build", "Now the tests"]);
        let last = store.session(&original).expect("it").turns[1].id.clone();
        let copy = store.copy_session(&original, None).expect("a copy").id;
        let heard_before = claude.given().len();

        for (session, message) in [
            (&copy, "Try tabs"),
            (&copy, "And spaces"),
            (&original, "Go on"),
        ] {
            let turn = store.start_turn(session, message).expect("a turn");
            store
                .stream_reply(session, &turn, |_| true)
                .expect("answered");
        }

        assert_eq!(
            claude.given()[heard_before..],
            [
                Given {
                    conversation: Some(format!("{original}-conversation")),
                    resume_at: Some(format!("{last}-last-entry")),
                    copied: true,
                },
                Given {
                    conversation: Some(format!("{copy}-conversation")),
                    resume_at: None,
                    copied: false,
                },
                Given {
                    conversation: Some(format!("{original}-conversation")),
                    resume_at: None,
                    copied: false,
                },
            ]
        );
    }

    #[test]
    fn a_copy_after_a_stopped_message_carries_on_from_the_last_answer_however_far_the_original_goes()
     {
        let claude = Arc::new(Copyable::default());
        let store = store_with(Arc::new(DemoDriver::instant()), claude.clone());
        let original = answered(&store, &["Fix the build", "Now the tests, stopped"]);
        let last_answered = store.session(&original).expect("it").turns[0].id.clone();
        let copy = store.copy_session(&original, None).expect("a copy").id;

        // The original goes on before the copy's first message, which makes the agent's copy.
        for (session, message) in [(&original, "Go on"), (&copy, "Try tabs")] {
            let turn = store.start_turn(session, message).expect("a turn");
            store
                .stream_reply(session, &turn, |_| true)
                .expect("answered");
        }

        assert_eq!(
            claude.given().last(),
            Some(&Given {
                conversation: Some(format!("{original}-conversation")),
                resume_at: Some(format!("{last_answered}-last-entry")),
                copied: true,
            }),
            "the copy stops where the original was, at the last turn Claude answered"
        );
    }

    #[test]
    fn a_copy_carries_on_only_from_an_answer_in_the_conversation_the_original_carries_on() {
        let claude = Arc::new(Copyable::default());
        let store = store_with(Arc::new(DemoDriver::instant()), claude.clone());
        let unanswered_since = answered(&store, &["Fix the build", "Go on, reset and stopped"]);
        let answered_since = answered(
            &store,
            &["Fix the build", "Go on, reset", "Now the tests, stopped"],
        );
        let reset = store.session(&answered_since).expect("it").turns[1]
            .id
            .clone();

        assert_eq!(
            store.copy_session(&unanswered_since, None),
            Err(StoreError::NothingToCopy),
            "Claude has not answered in the conversation the session carries on"
        );
        let copy = store
            .copy_session(&answered_since, None)
            .expect("a copy")
            .id;
        let turn = store.start_turn(&copy, "Try tabs").expect("a turn");
        store
            .stream_reply(&copy, &turn, |_| true)
            .expect("answered");
        assert_eq!(
            claude.given().last(),
            Some(&Given {
                conversation: Some(format!("{answered_since}-conversation-2")),
                resume_at: Some(format!("{reset}-last-entry")),
                copied: true,
            })
        );
    }

    #[test]
    fn a_copy_that_cannot_be_written_leaves_no_part_of_it_in_the_list_or_the_file() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let original = {
            let store = store_in_with(&file, &with_claude(Arc::new(Copyable::default())));
            let original = answered(&store, &["Fix the build"]);
            // The copy's session is written before its turns, which the file refuses.
            rusqlite::Connection::open(&file)
                .expect("the file")
                .execute_batch(
                    "CREATE TRIGGER refuse_turns BEFORE INSERT ON turns
                     BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;",
                )
                .expect("the file refuses turns");

            assert!(matches!(
                store.copy_session(&original, None),
                Err(StoreError::NotSaved(_))
            ));
            assert_eq!(
                listed(&store),
                std::slice::from_ref(&original),
                "nothing to show"
            );
            original
        };
        let reopened = store_in_with(&file, &agents());
        assert_eq!(listed(&reopened), [original], "nothing kept");
    }

    #[test]
    fn a_copy_is_named_as_a_rename_would_name_it() {
        let store = store_with(
            Arc::new(DemoDriver::instant()),
            Arc::new(Copyable::default()),
        );
        let original = answered(&store, &["Fix the build"]);

        for name in ["", "   ", &"x".repeat(NAME_LENGTH + 1)] {
            assert_eq!(
                store.copy_session(&original, Some(name)),
                Err(StoreError::InvalidName),
                "{name:?}"
            );
        }
        let longest = "é".repeat(NAME_LENGTH);
        let named = store
            .copy_session(&original, Some(&format!("  {longest} ")))
            .expect("a copy");
        assert_eq!(named.title, Some(longest.clone()), "trimmed");
        store
            .rename(&named.id, &longest)
            .expect("a name rename takes");
        assert_eq!(
            listed(&store),
            [named.id, original],
            "the refused copies left nothing"
        );
    }

    #[test]
    fn only_an_answered_claude_session_at_rest_can_be_copied_archived_or_not() {
        let store = store_with(
            Arc::new(DemoDriver::instant()),
            Arc::new(Copyable::default()),
        );
        let demo = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session")
            .id;
        let unanswered = answered(&store, &[]);
        let replying = answered(&store, &["Fix the build"]);
        store
            .start_turn(&replying, "Now the tests")
            .expect("a turn");
        let archived = answered(&store, &["Fix the build"]);
        store.set_archived(&archived, true).expect("archived");

        assert_eq!(store.copy_session(&demo, None), Err(StoreError::ClaudeOnly));
        assert_eq!(
            store.copy_session(&unanswered, None),
            Err(StoreError::NothingToCopy)
        );
        assert_eq!(
            store.copy_session(&replying, None),
            Err(StoreError::TurnRunning)
        );
        assert_eq!(
            store.copy_session("session-99", None),
            Err(StoreError::UnknownSession)
        );
        assert!(store.copy_session(&archived, None).is_ok());
    }

    #[test]
    fn a_copy_not_yet_answered_still_carries_on_from_the_original_after_a_restart() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (original, last, copy) = {
            let store = store_in_with(&file, &with_claude(Arc::new(Copyable::default())));
            let original = answered(&store, &["Fix the build"]);
            let last = store.session(&original).expect("it").turns[0].id.clone();
            let copy = store.copy_session(&original, None).expect("a copy").id;
            (original, last, copy)
        };
        let claude = Arc::new(Copyable::default());
        let store = store_in_with(&file, &with_claude(claude.clone()));

        let kept = store.session(&copy).expect("the copy");
        assert_eq!(kept.title.as_deref(), Some("Fix the build"));
        assert_eq!(kept.turns.len(), 1);
        assert_eq!(kept.turns[0].prompt, "Fix the build");
        let turn = store.start_turn(&copy, "Try tabs").expect("a turn");
        store
            .stream_reply(&copy, &turn, |_| true)
            .expect("answered");
        assert_eq!(
            claude.given(),
            [Given {
                conversation: Some(format!("{original}-conversation")),
                resume_at: Some(format!("{last}-last-entry")),
                copied: true,
            }]
        );
    }

    fn work_of(running: &[&str], finished: &[&str]) -> BackgroundWork {
        use crate::background::{BackgroundTask, FinishedTask, TaskEnd, TaskKind};
        BackgroundWork {
            running: running
                .iter()
                .map(|&id| BackgroundTask {
                    id: id.to_owned(),
                    description: format!("{id} runs"),
                    kind: TaskKind::Command,
                    started_at: "2026-12-05T10:00:00Z".to_owned(),
                })
                .collect(),
            finished: finished
                .iter()
                .map(|&id| FinishedTask {
                    id: id.to_owned(),
                    description: format!("{id} ran"),
                    kind: TaskKind::Subagent,
                    ended: TaskEnd::Completed,
                    summary: format!("{id} is done."),
                })
                .collect(),
        }
    }

    fn work_changed(session_id: &str, work: &BackgroundWork) -> SessionEvent {
        SessionEvent::BackgroundWorkChanged {
            session_id: session_id.to_owned(),
            work: work.clone(),
        }
    }

    #[test]
    fn the_store_keeps_a_sessions_background_work_and_tells_each_change_once() {
        let (store, _demo, claude) = recorded();
        let told = listen(&store);
        let id = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        let running = work_of(&["t1"], &[]);
        let finished = work_of(&[], &["t1"]);

        claude.report(&id, SessionChange::BackgroundWorkChanged(running.clone()));
        claude.report(&id, SessionChange::BackgroundWorkChanged(running.clone()));
        claude.report(&id, SessionChange::BackgroundWorkChanged(finished.clone()));
        claude.report(
            "gone",
            SessionChange::BackgroundWorkChanged(running.clone()),
        );

        assert_eq!(
            told(),
            vec![work_changed(&id, &running), work_changed(&id, &finished)]
        );
        assert_eq!(store.background_work(&id), Ok(finished));
        claude.report(
            &id,
            SessionChange::BackgroundWorkChanged(BackgroundWork::default()),
        );
        assert_eq!(store.background_work(&id), Ok(BackgroundWork::default()));
        assert_eq!(told().len(), 3);
    }

    #[test]
    fn stopping_background_work_goes_to_the_driver_of_the_sessions_agent() {
        let (store, demo, claude) = recorded();
        let id = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;

        store.stop_background_task(&id, "t1").expect("asked");

        assert_eq!(
            claude.heard(),
            vec![Heard::StopTask(id.clone(), "t1".to_owned())]
        );
        assert_eq!(demo.heard(), Vec::new());
    }

    /// `count` finished turns, numbered from 1 in their messages.
    fn numbered(count: usize) -> Vec<(String, Vec<Item>)> {
        (1..=count)
            .map(|number| (format!("message {number}"), Vec::new()))
            .collect()
    }

    fn prompts(turns: &[Turn]) -> Vec<String> {
        turns.iter().map(|turn| turn.prompt.clone()).collect()
    }

    #[test]
    fn a_session_opens_with_its_latest_turns_and_says_how_many_came_before() {
        let store = store();
        let id = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session")
            .id;
        store.add_finished_turns(&id, numbered(120)).expect("added");

        let opened = store.latest_turns(&id, 50).expect("the session");

        assert_eq!(opened.turns.len(), 50);
        assert_eq!(opened.turns[0].prompt, "message 71");
        assert_eq!(opened.turns[49].prompt, "message 120");
        assert_eq!(opened.earlier_turns, 70);
        let short = store.latest_turns(&id, 500).expect("the session");
        assert_eq!((short.turns.len(), short.earlier_turns), (120, 0));
    }

    #[test]
    fn earlier_turns_come_a_page_at_a_time_back_to_the_first() {
        let store = store();
        let id = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session")
            .id;
        store.add_finished_turns(&id, numbered(120)).expect("added");
        let opened = store.latest_turns(&id, 50).expect("the session");

        let page = store
            .earlier_turns(&id, &opened.turns[0].id, 50)
            .expect("a page");
        assert_eq!(page.earlier, 20);
        assert_eq!(
            prompts(&page.turns),
            (21..=70)
                .map(|n| format!("message {n}"))
                .collect::<Vec<_>>()
        );
        let first = store
            .earlier_turns(&id, &page.turns[0].id, 50)
            .expect("a page");
        assert_eq!(first.earlier, 0);
        assert_eq!(
            prompts(&first.turns),
            (1..=20).map(|n| format!("message {n}")).collect::<Vec<_>>()
        );
        let gone = store.earlier_turns(&id, "turn-gone", 50).expect("a page");
        assert_eq!(
            (gone.turns.len(), gone.earlier),
            (0, 0),
            "a turn no longer there has none before it"
        );
    }

    #[test]
    fn a_session_s_turns_are_read_from_the_file_while_the_store_serves_others() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let (long, other) = {
            let store = store_in(&file);
            let long = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session")
                .id;
            store
                .add_finished_turns(&long, numbered(300))
                .expect("added");
            let other = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session")
                .id;
            (long, other)
        };
        let store = Arc::new(store_in(&file));
        let (renamed, heard) = std::sync::mpsc::channel();
        {
            let inside = Arc::clone(&store);
            let other = other.clone();
            *store.shared.while_reading.lock().expect("the hook") = Some(Box::new(move || {
                // The store's lock is free while the file is read: another session changes.
                let _ = renamed.send(inside.rename(&other, "elsewhere"));
            }));
        }

        let opened = std::thread::spawn({
            let store = Arc::clone(&store);
            move || store.latest_turns(&long, 50)
        });

        assert_eq!(
            heard
                .recv_timeout(Duration::from_secs(10))
                .expect("the rename ran while the file was read"),
            Ok(())
        );
        let opened = opened.join().expect("the read").expect("the session");
        assert_eq!((opened.turns.len(), opened.earlier_turns), (50, 250));
        assert_eq!(
            store.session(&other).expect("it").title.as_deref(),
            Some("elsewhere")
        );
    }

    #[test]
    fn a_turn_that_cannot_be_read_can_be_had_as_it_is_in_the_file() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("sessions.db");
        let id = {
            let store = store_in(&file);
            let session = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
                .expect("a session");
            store
                .add_finished_turns(&session.id, numbered(2))
                .expect("the turns");
            session.id
        };
        tamper(
            &file,
            "UPDATE turns SET items = 'not a list' WHERE position = 1;",
        );
        let store = store_in(&file);
        let turn = store.session(&id).expect("the session").turns[1].id.clone();

        let saved = store.saved_turn(&id, &turn).expect("its row");

        let row: serde_json::Value = serde_json::from_str(&saved).expect("JSON");
        assert_eq!(row["id"], turn.as_str());
        assert_eq!(row["prompt"], "message 2");
        assert_eq!(
            row["items"], "not a list",
            "what could not be read, as it is"
        );
        assert_eq!(
            store.saved_turn(&id, "turn-gone"),
            Err(StoreError::UnknownTurn)
        );
    }

    /// A session of the Demo agent with a running reply, in a store that counts how often it told
    /// that agents started or stopped working.
    fn replying() -> (SessionStore, String, String, impl Fn() -> usize) {
        let store = store();
        let told = count_working_changes(&store);
        let id = demo_session(&store);
        let turn = store.start_turn(&id, "work").expect("a turn").id;
        (store, id, turn, told)
    }

    fn demo_session(store: &SessionStore) -> String {
        store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
            .expect("a session")
            .id
    }

    fn count_working_changes(store: &SessionStore) -> impl Fn() -> usize + use<> {
        let told = Arc::new(Mutex::new(0));
        let count = told.clone();
        store.on_working_changed(Arc::new(move || {
            *count.lock().expect("the count") += 1;
        }));
        move || *told.lock().expect("the count")
    }

    fn added(turn_id: &str, item: Item) -> TurnEvent {
        TurnEvent::ItemAdded {
            turn_id: turn_id.to_owned(),
            item,
        }
    }

    fn approval(state: ApprovalState) -> Item {
        Item::Approval {
            id: "ask".into(),
            tool_call_id: Some("call-1".into()),
            action: crate::model::ApprovalAction::RunCommand,
            subject: "npm test".into(),
            detail: None,
            rule: None,
            folder: None,
            state,
        }
    }

    #[test]
    fn agents_work_from_a_message_until_its_reply_ends_and_each_change_is_told_once() {
        type End = fn(String) -> TurnEvent;
        let ends: [End; 3] = [
            |turn_id| TurnEvent::Finished { turn_id },
            |turn_id| TurnEvent::Failed { turn_id },
            |turn_id| TurnEvent::Stopped { turn_id },
        ];
        for end in ends {
            let idle = store();
            assert!(!idle.working(), "nothing was asked yet");

            let (store, id, turn, told) = replying();
            assert!(store.working());
            for event in [
                added(
                    &turn,
                    Item::Text {
                        id: "text".into(),
                        text: String::new(),
                    },
                ),
                TurnEvent::TextDelta {
                    turn_id: turn.clone(),
                    item_id: "text".into(),
                    text: "Hello".into(),
                },
            ] {
                store.apply(&id, &event).expect("kept");
            }
            assert!(store.working());
            assert_eq!(told(), 1, "it started once");

            store.apply(&id, &end(turn)).expect("kept");

            assert!(!store.working());
            assert_eq!(told(), 2);
        }
    }

    #[test]
    fn a_reply_that_waits_for_the_person_does_not_work_until_it_is_answered() {
        use crate::model::{PlanState, QuestionState};
        let questions = |state| Item::Questions {
            id: "ask".into(),
            tool_call_id: None,
            questions: Vec::new(),
            answers: Vec::new(),
            state,
        };
        let plan = |state| Item::Plan {
            id: "ask".into(),
            tool_call_id: None,
            plan: None,
            feedback: None,
            state,
        };
        for (asks, answered) in [
            (
                approval(ApprovalState::Waiting),
                approval(ApprovalState::Allowed),
            ),
            (
                questions(QuestionState::Waiting),
                questions(QuestionState::Answered),
            ),
            (
                plan(PlanState::Waiting),
                plan(PlanState::StartedAcceptingEdits),
            ),
        ] {
            let (store, id, turn, told) = replying();

            store.apply(&id, &added(&turn, asks)).expect("kept");
            assert!(!store.working(), "it waits");
            store.apply(&id, &added(&turn, answered)).expect("kept");

            assert!(store.working(), "it was answered");
            assert_eq!(told(), 3);
        }
    }

    #[test]
    fn a_reply_waits_even_while_other_tool_calls_look_like_they_run() {
        // Claude asks for two commands at once: the second stands as running, and only starts once
        // the first is allowed.
        let (store, id, turn, _told) = replying();
        for call in ["call-1", "call-2"] {
            let call = Item::ToolCall {
                id: call.into(),
                name: "Bash".into(),
                input: "npm test".into(),
                status: crate::model::ToolStatus::Running,
                output: None,
            };
            store.apply(&id, &added(&turn, call)).expect("kept");
        }

        store
            .apply(&id, &added(&turn, approval(ApprovalState::Waiting)))
            .expect("kept");

        assert!(!store.working());
    }

    #[test]
    fn agents_work_while_any_session_does() {
        let (store, waits, turn, told) = replying();
        let runs = demo_session(&store);
        let other = store.start_turn(&runs, "work too").expect("a turn").id;

        store
            .apply(&waits, &added(&turn, approval(ApprovalState::Waiting)))
            .expect("kept");
        assert!(store.working(), "the other session works");
        assert_eq!(told(), 1);
        store
            .apply(&runs, &TurnEvent::Finished { turn_id: other })
            .expect("kept");

        assert!(!store.working(), "the one left only waits");
        assert_eq!(told(), 2);
    }

    #[test]
    fn background_work_counts_as_working_except_commands_which_may_never_end() {
        use crate::background::TaskKind;
        for (kind, works) in [
            (TaskKind::Subagent, true),
            (TaskKind::Workflow, true),
            (TaskKind::McpCall, true),
            (TaskKind::Command, false),
            (TaskKind::Other, false),
        ] {
            let (store, _demo, claude) = recorded();
            let told = count_working_changes(&store);
            let id = store
                .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
                .expect("a session")
                .id;
            let mut running = work_of(&["t1"], &[]);
            running.running[0].kind = kind;

            claude.report(&id, SessionChange::BackgroundWorkChanged(running));
            assert_eq!(store.working(), works, "{kind:?} runs");
            claude.report(
                &id,
                SessionChange::BackgroundWorkChanged(work_of(&[], &["t1"])),
            );

            assert!(!store.working(), "{kind:?} ended");
            assert_eq!(told(), if works { 2 } else { 0 });
        }
    }

    #[test]
    fn a_turn_the_agent_started_by_itself_counts_as_working() {
        let (store, _demo, claude) = recorded();
        let told = count_working_changes(&store);
        let id = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;

        claude.report(
            &id,
            SessionChange::TurnStartedByItself {
                id: "t1".into(),
                summaries: Vec::new(),
            },
        );

        // It runs and ends on a thread of its own.
        crate::test_support::until("its end", Duration::from_secs(10), || {
            if told() == 2 { Ok(()) } else { Err(told()) }
        });
        assert!(!store.working());
    }

    #[test]
    fn a_session_deleted_or_removed_with_its_project_works_no_more() {
        use crate::background::TaskKind;
        let folder = tempfile::tempdir().expect("a temporary folder");
        for with_its_project in [false, true] {
            let (store, _demo, claude) = recorded();
            let project = trusted_project(&store, folder.path());
            let id = store
                .create_session(&project.id, AgentKind::Claude.into())
                .expect("a session")
                .id;
            store.start_turn(&id, "work").expect("a turn");
            let mut running = work_of(&["t1"], &[]);
            running.running[0].kind = TaskKind::Subagent;
            claude.report(&id, SessionChange::BackgroundWorkChanged(running));
            let told = count_working_changes(&store);

            if with_its_project {
                store.remove_project(&project.id).expect("removed");
            } else {
                store.delete(&id).expect("deleted");
            }

            assert!(!store.working());
            assert_eq!(told(), 1);
        }
    }
}
