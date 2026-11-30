//! The Claude driver (ADR 0038): one Claude Code per session, kept between turns, spoken to over
//! its input and output.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Write};
use std::path::Path;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;
use std::time::{Duration, Instant};

use arden_core::error::ErrorCode;

use super::approval;
use super::catalog::Catalog;
use super::context::{self, CONTEXT_REQUEST};
use super::launch::{Connection, Conversation, LaunchError, Launcher, Start};
use super::locate::MINIMUM_VERSION;
use super::plan;
use super::protocol::{self, Frame, Request};
use super::question;
use super::reply::Reply;
use super::rewind;
use super::usage::{self, USAGE_REQUEST, Usage};
use crate::driver::{
    AgentDriver, Answer, Control, FilesRewindRequest, Flow, PlanAnswer, ReplyRequest,
    SessionChange, SessionListener,
};
use crate::model::{
    ApprovalState, Choices, Item, PermissionMode, PlanState, QuestionAnswer, QuestionState,
    StatusKind, TurnEvent,
};
use crate::rewind::{FilesRefusal, FilesRewind};
use crate::usage::UsageLimits;

/// How long a Claude Code started only to list its commands and models goes unheard before its
/// lists are taken as complete: it pushes the commands again as plugins and skills load.
const LIST_SETTLE: Duration = Duration::from_millis(2500);
/// The longest a Claude Code started only to list its commands and models is kept.
const LIST_LIMIT: Duration = Duration::from_secs(12);
/// How long a new Claude Code has to answer `initialize`: it may be starting MCP servers.
const HANDSHAKE_PATIENCE: Duration = Duration::from_secs(60);
/// The least time between two requests for the usage limits, whatever asks (ADR 0043).
const USAGE_FLOOR: Duration = Duration::from_mins(1);
/// How long a Claude Code started only to ask for the usage limits has to answer.
const USAGE_PATIENCE: Duration = Duration::from_secs(20);
/// How long a Claude Code has to say how full its context window is once a reply has ended. It
/// answers from its own figures, so it takes moments (ADR 0044).
const CONTEXT_PATIENCE: Duration = Duration::from_secs(2);
/// How long a stopped reply has to send its last frame before its Claude Code is started again.
const DRAIN_PATIENCE: Duration = Duration::from_secs(30);
/// How long a session's Claude Code is kept with no reply running and nothing heard from it.
const IDLE_END: Duration = Duration::from_mins(10);
/// The longest wait between two looks for a Claude Code that has been idle too long.
const IDLE_LOOK: Duration = Duration::from_secs(30);
/// How long a Claude Code whose input was closed has to end before it is ended.
const ENDING_PATIENCE: Duration = Duration::from_millis(500);
/// The start of the ids of Arden Code's requests for a permission mode, which the reader knows
/// them by (ADR 0044).
const MODE_REQUEST: &str = "arden-mode-";
/// The start of the ids of Arden Code's requests for a session's name (ADR 0050).
const TITLE_REQUEST: &str = "arden-title-";
/// The start of the id of a request to reload a Claude Code's plugins (ADR 0053).
const RELOAD_REQUEST: &str = "arden-reload-";
/// How long the running Claude Codes have to answer a reload of their plugins.
const RELOAD_PATIENCE: Duration = Duration::from_secs(30);
/// The start of the ids of requests to rewind files (ADR 0071).
const REWIND_REQUEST: &str = "arden-rewind-";
/// How long a Claude Code has to rewind files, or say what that would change: it reads and writes
/// them (ADR 0071).
const REWIND_PATIENCE: Duration = Duration::from_secs(60);
/// What Claude is told when its questions cannot be read, so they cannot be shown.
const UNREADABLE_QUESTIONS: &str =
    "Arden Code could not read these questions, so the person did not see them.";
/// What Claude is told when the person denies a request.
const DENIED: &str = "The person denied this.";
/// What Claude is told about a request that waited when the person stopped the reply.
const STOPPED: &str = "The person stopped the reply.";

/// An approval request that waits for the person's answer.
struct Pending {
    request_id: String,
    item: Item,
    input: serde_json::Value,
    /// The rule Claude Code suggested, to hand back when the person always allows.
    rule: Option<serde_json::Value>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Something the reply hears: a frame from Claude Code, its end, or the person, during a turn.
enum Event {
    Frame(Frame),
    Ended,
    Control { turn: String, control: Control },
}

/// What a frame is, for the log: never what it holds.
fn kind_of(frame: &Frame) -> &'static str {
    match frame {
        Frame::Init { .. } => "init",
        Frame::CommandsChanged { .. } => "commands changed",
        Frame::Stream { .. } => "stream",
        Frame::Assistant { .. } => "assistant",
        Frame::UserMessage { .. } => "user message",
        Frame::ToolResults { .. } => "tool results",
        Frame::Result { .. } => "result",
        Frame::Request { .. } => "request",
        Frame::Response { .. } => "response",
        Frame::Cancel { .. } => "cancel",
        Frame::ConversationReset { .. } => "conversation reset",
        Frame::RateLimit(_) => "rate limit",
        Frame::Status { .. } => "status",
        Frame::Other => "other",
    }
}

/// Who hears what the driver says about sessions: one listener, once the app has given it.
type Listening = Arc<Mutex<Option<SessionListener>>>;

/// The permission mode a Claude Code applies, and the ones it was asked for and has not answered
/// (ADR 0044).
struct Modes {
    /// As it was started in, or last said.
    applied: Mutex<PermissionMode>,
    /// The one it was last asked for, or said: what a new request is compared with, so that going
    /// back to the applied mode while another is asked is not lost.
    wanted: Mutex<PermissionMode>,
    /// By the id of the request.
    asked: Mutex<HashMap<String, PermissionMode>>,
}

impl Modes {
    /// Hears Claude Code's answer to a request for a mode: one it refused leaves the mode it
    /// applies, and is told with its reason.
    fn answered(&self, id: &str, error: Option<&str>) -> Option<SessionChange> {
        let asked = lock(&self.asked).remove(id)?;
        match error {
            None => {
                *lock(&self.applied) = asked;
                None
            }
            Some(reason) => {
                let kept = *lock(&self.applied);
                *lock(&self.wanted) = kept;
                Some(SessionChange::PermissionModeRefused {
                    kept,
                    reason: reason.to_owned(),
                })
            }
        }
    }

    /// Hears the mode Claude Code says it applies, whoever changed it.
    fn reported(&self, name: &str) -> Option<SessionChange> {
        let mode = PermissionMode::from_claude_name(name)?;
        Some(self.applies(mode))
    }

    /// Takes the mode Claude Code now applies.
    fn applies(&self, mode: PermissionMode) -> SessionChange {
        *lock(&self.applied) = mode;
        *lock(&self.wanted) = mode;
        SessionChange::PermissionMode(mode)
    }
}

/// Tells the listener, when there is one, what changed about a session, if anything did.
fn tell(listening: Option<&Listening>, session: &str, change: Option<SessionChange>) {
    let listener = listening.and_then(|listening| lock(listening).clone());
    if let (Some(change), Some(listener)) = (change, listener) {
        listener(session, change);
    }
}

/// What reloading the running Claude Codes' plugins came to (ADR 0053).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reloaded {
    /// Whether a session gets the change only when its Claude Code next starts: one held the
    /// reload, so as not to cost its prompt cache, or did not answer.
    pub waiting: bool,
}

/// The answers to requests to reload plugins, as the readers hear them: whether each was held.
#[derive(Default)]
struct Reloads {
    answers: Mutex<HashMap<String, bool>>,
    heard: Condvar,
}

impl Reloads {
    fn answer(&self, id: &str, held: bool) {
        lock(&self.answers).insert(id.to_owned(), held);
        self.heard.notify_all();
    }

    /// Waits up to `patience` for the answers to `ids`, and says whether any was held or did not
    /// come.
    fn any_held(&self, ids: &[String], patience: Duration) -> bool {
        let deadline = Instant::now() + patience;
        let mut answers = lock(&self.answers);
        while !ids.iter().all(|id| answers.contains_key(id)) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            answers = self
                .heard
                .wait_timeout(answers, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        // Every answer is taken out, so none is left behind.
        let held: Vec<bool> = ids
            .iter()
            .map(|id| answers.remove(id).unwrap_or(true))
            .collect();
        held.contains(&true)
    }
}

/// One running Claude Code, for one session.
struct Live {
    input: Mutex<Box<dyn Write + Send>>,
    events: Mutex<Receiver<Event>>,
    sender: Sender<Event>,
    process: Mutex<Option<Child>>,
    /// How many stopped replies have not sent their result yet: their late frames come first.
    owed: AtomicUsize,
    /// The conversation it carries on, and whether the session remembers it already.
    conversation: Mutex<String>,
    /// The model and effort it was started with: others need another Claude Code (ADR 0041).
    choices: Choices,
    remembered: AtomicBool,
    /// When Claude Code last wrote, or a reply last ended.
    heard: Arc<Mutex<Instant>>,
    /// Whether a reply is using it, which keeps it however long the reply takes.
    busy: AtomicBool,
    modes: Arc<Modes>,
    /// Whether it was started so that Bypass permissions can be chosen in it (ADR 0044).
    bypass_launched: bool,
}

/// What a session's reader hears at once, whether or not a reply runs.
struct Hearing {
    session: String,
    catalog: Option<Arc<Mutex<Catalog>>>,
    usage: Arc<Usage>,
    listening: Option<Listening>,
    modes: Arc<Modes>,
    reloads: Arc<Reloads>,
}

impl Hearing {
    /// Takes in what Claude Code says that is kept for every session, at once: what it can do
    /// (ADR 0042), the usage limits (ADR 0043), what becomes of a permission mode (ADR 0044) and a
    /// name for the session (ADR 0050). Answers whether the frame is done with; any other goes on
    /// to the reply.
    fn heard(&self, frame: &Frame) -> bool {
        let tell = |change| tell(self.listening.as_ref(), &self.session, change);
        match frame {
            Frame::Response { id, error, answer } if id.starts_with(USAGE_REQUEST) => {
                self.usage
                    .answer(usage::limits_in(error.as_deref(), answer));
                false
            }
            Frame::Response { id, error, .. } if id.starts_with(MODE_REQUEST) => {
                tell(self.modes.answered(id, error.as_deref()));
                true
            }
            // A reload that was applied brings the commands the plugins have now (ADR 0053); one
            // that was held, or refused by an older Claude Code, leaves them.
            Frame::Response { id, error, answer } if id.starts_with(RELOAD_REQUEST) => {
                let held = error.is_some() || answer["held"] == true;
                if !held && let Some(catalog) = &self.catalog {
                    lock(catalog).absorb_initialize(answer);
                }
                self.reloads.answer(id, held);
                true
            }
            // One a Claude Code could not give changes nothing.
            Frame::Response { id, error, answer } if id.starts_with(TITLE_REQUEST) => {
                let title = answer["title"].as_str().map(str::trim);
                if let (None, Some(title)) = (error, title)
                    && !title.is_empty()
                {
                    tell(Some(SessionChange::Named(title.to_owned())));
                }
                true
            }
            Frame::Status { permission_mode } => {
                if let Some(name) = permission_mode {
                    tell(self.modes.reported(name));
                }
                true
            }
            Frame::Response { answer, .. } => {
                if let Some(catalog) = &self.catalog {
                    lock(catalog).absorb_initialize(answer);
                }
                false
            }
            Frame::CommandsChanged { commands } => {
                if let Some(catalog) = &self.catalog {
                    lock(catalog).replace_commands(commands.clone());
                }
                true
            }
            Frame::RateLimit(info) => {
                self.usage.hear_rate_limit(info);
                true
            }
            Frame::Init {
                terminal_commands, ..
            } if !terminal_commands.is_empty()
                && let Some(catalog) = &self.catalog =>
            {
                lock(catalog)
                    .terminal_commands
                    .clone_from(terminal_commands);
                false
            }
            _ => false,
        }
    }
}

impl Live {
    /// Starts reading what Claude Code writes, on a thread of its own.
    fn begin(
        connection: Connection,
        session_id: &str,
        start: &Start,
        catalog: Option<Arc<Mutex<Catalog>>>,
        usage: Arc<Usage>,
        listening: Option<Listening>,
        reloads: Arc<Reloads>,
    ) -> Self {
        let conversation = &start.conversation;
        let (sender, events) = mpsc::channel();
        let reader = sender.clone();
        let session = session_id.to_owned();
        let output = connection.output;
        let heard = Arc::new(Mutex::new(Instant::now()));
        let hearing = Arc::clone(&heard);
        let modes = Arc::new(Modes {
            applied: Mutex::new(start.permission_mode),
            wanted: Mutex::new(start.permission_mode),
            asked: Mutex::new(HashMap::new()),
        });
        let at_once = Hearing {
            session: session.clone(),
            catalog,
            usage,
            listening,
            modes: Arc::clone(&modes),
            reloads,
        };
        thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                let Ok(line) = line else { break };
                *lock(&hearing) = Instant::now();
                match protocol::parse(&line) {
                    Some(frame) => {
                        tracing::debug!(%session, frame = kind_of(&frame), "a frame from Claude Code");
                        if at_once.heard(&frame) {
                            continue;
                        }
                        if reader.send(Event::Frame(frame)).is_err() {
                            return;
                        }
                    }
                    None if line.trim().is_empty() => {}
                    None => {
                        tracing::debug!(%session, "a line from Claude Code that is not a frame");
                    }
                }
            }
            let _ = reader.send(Event::Ended);
        });
        Self {
            input: Mutex::new(connection.input),
            events: Mutex::new(events),
            sender,
            process: Mutex::new(connection.process),
            owed: AtomicUsize::new(0),
            conversation: Mutex::new(match conversation {
                Conversation::New(id)
                | Conversation::Resume(id)
                | Conversation::ResumeAt { id, .. } => id.clone(),
                Conversation::Listing => String::new(),
            }),
            // One resumed at an entry is remembered as it is once Claude has answered there: until
            // then the session resumes at that entry (ADR 0071).
            remembered: AtomicBool::new(matches!(conversation, Conversation::Resume(_))),
            choices: Choices {
                model: start.model.clone(),
                effort: start.effort,
                added_folders: start.added_folders.clone(),
            },
            heard,
            busy: AtomicBool::new(false),
            modes,
            bypass_launched: start.allow_bypass,
        }
    }

    /// Whether it can apply a permission mode: Bypass permissions only when it was started so.
    fn can_apply(&self, mode: PermissionMode) -> bool {
        mode != PermissionMode::BypassPermissions || self.bypass_launched
    }

    /// Waits for Claude Code's answer to the request `id`, and says whether it came.
    fn wait_for_answer(&self, id: &str, patience: Duration) -> bool {
        let deadline = Instant::now() + patience;
        let events = lock(&self.events);
        loop {
            match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Event::Frame(Frame::Response { id: answered, .. })) if answered == id => {
                    return true;
                }
                Ok(Event::Ended) | Err(_) => return false,
                Ok(_) => {}
            }
        }
    }

    /// Whether it has had nothing to do for `idle`.
    fn idle_for(&self, idle: Duration) -> bool {
        !self.busy.load(Ordering::Acquire) && lock(&self.heard).elapsed() >= idle
    }

    fn write(&self, frame: &str) -> io::Result<()> {
        let mut input = lock(&self.input);
        input.write_all(frame.as_bytes())?;
        input.write_all(b"\n")?;
        input.flush()
    }
}

impl Drop for Live {
    /// Closes Claude Code's input, which ends it, and ends it if it has not ended soon after.
    fn drop(&mut self) {
        *lock(&self.input) = Box::new(io::sink());
        if let Some(mut child) = lock(&self.process).take() {
            let deadline = Instant::now() + ENDING_PATIENCE;
            while Instant::now() < deadline {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                thread::sleep(Duration::from_millis(20));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Why a reply could not reach Claude.
enum Problem {
    Launch(LaunchError),
    Stopped(String),
    NotUnderstood(String),
}

impl Problem {
    fn code(&self) -> ErrorCode {
        match self {
            Self::Launch(LaunchError::NotInstalled) => ErrorCode::ClaudeNotInstalled,
            Self::Launch(LaunchError::TooOld(_)) => ErrorCode::ClaudeTooOld,
            Self::Launch(LaunchError::NpmWrapperOnly) => ErrorCode::ClaudeNpmWrapper,
            Self::Launch(LaunchError::Failed(_)) | Self::Stopped(_) => ErrorCode::ClaudeStopped,
            Self::NotUnderstood(_) => ErrorCode::ClaudeNotUnderstood,
        }
    }

    /// Details for the logs and for Copy details.
    fn details(&self) -> String {
        match self {
            Self::Launch(LaunchError::NotInstalled) => "claude was not found on PATH".into(),
            Self::Launch(LaunchError::TooOld(version)) => {
                format!("Claude Code {version} is installed; {MINIMUM_VERSION} or later is needed")
            }
            Self::Launch(LaunchError::NpmWrapperOnly) => {
                "only npm's claude.cmd was found, with no program beside it".into()
            }
            Self::Launch(LaunchError::Failed(why))
            | Self::Stopped(why)
            | Self::NotUnderstood(why) => why.clone(),
        }
    }
}

/// The Claude Code of each session that has one running.
type Running = Mutex<HashMap<String, Arc<Live>>>;

/// Ends each Claude Code that has been idle for `idle`, until the driver is gone.
fn end_when_idle(running: &Weak<Running>, idle: Duration) {
    let look = (idle / 4).clamp(Duration::from_millis(5), IDLE_LOOK);
    loop {
        thread::sleep(look);
        let Some(running) = running.upgrade() else {
            return;
        };
        // Taken out under the lock, and ended after it: ending waits for the process.
        let ended: Vec<Arc<Live>> = {
            let mut running = lock(&running);
            let idle_ones: Vec<String> = running
                .iter()
                .filter(|(_, live)| live.idle_for(idle))
                .map(|(session, _)| session.clone())
                .collect();
            idle_ones
                .iter()
                .filter_map(|session| {
                    tracing::debug!(%session, "Claude Code was idle, so it is ended");
                    running.remove(session)
                })
                .collect()
        };
        drop(ended);
    }
}

/// Answers messages through the person's own Claude Code, one per session.
pub struct ClaudeDriver {
    launcher: Arc<dyn Launcher>,
    live: Arc<Running>,
    requests: AtomicU64,
    /// What Claude Code last said it can do, from any of its Claude Codes (ADR 0042).
    catalog: Arc<Mutex<Catalog>>,
    /// Whether a Claude Code was started only to list its commands and models, which is done once
    /// for each start of Arden Code: a Claude Code that lists nothing is not asked again and again.
    listing: AtomicBool,
    /// The usage limits Claude Code last reported (ADR 0043).
    usage: Arc<Usage>,
    /// The least time between two requests for them.
    usage_floor: Duration,
    /// How long a reply's Claude Code has to report its context window once the reply has ended.
    context_patience: Duration,
    /// Who hears what Claude Code says about its session outside its replies (ADR 0044).
    listening: Listening,
    /// Whether Settings allows Bypass permissions, so that each Claude Code is started so that it
    /// can be chosen in it (ADR 0044).
    bypass_allowed: AtomicBool,
    /// The answers to requests to reload plugins (ADR 0053).
    reloads: Arc<Reloads>,
}

/// Marks a session's Claude Code as used by a reply until the reply ends.
struct Busy<'a>(&'a Live);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        *lock(&self.0.heard) = Instant::now();
        self.0.busy.store(false, Ordering::Release);
    }
}

impl ClaudeDriver {
    /// A driver that ends a session's Claude Code after 10 minutes with nothing to do.
    #[must_use]
    pub fn new(launcher: Arc<dyn Launcher>) -> Self {
        Self::with_idle_end(launcher, IDLE_END)
    }

    /// A driver that ends a session's Claude Code after `idle` with nothing to do.
    #[must_use]
    pub fn with_idle_end(launcher: Arc<dyn Launcher>, idle: Duration) -> Self {
        let live: Arc<Running> = Arc::new(Mutex::new(HashMap::new()));
        let running = Arc::downgrade(&live);
        thread::spawn(move || end_when_idle(&running, idle));
        Self {
            launcher,
            live,
            requests: AtomicU64::new(0),
            catalog: Arc::new(Mutex::new(Catalog::default())),
            listing: AtomicBool::new(false),
            usage: Arc::new(Usage::default()),
            usage_floor: USAGE_FLOOR,
            context_patience: CONTEXT_PATIENCE,
            listening: Arc::new(Mutex::new(None)),
            bypass_allowed: AtomicBool::new(false),
            reloads: Arc::new(Reloads::default()),
        }
    }

    /// The driver, with another least time between two requests for the usage limits.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_usage_floor(mut self, floor: Duration) -> Self {
        self.usage_floor = floor;
        self
    }

    /// The driver, with another wait for a reply's Claude Code to report its context window.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_context_patience(mut self, patience: Duration) -> Self {
        self.context_patience = patience;
        self
    }

    /// The slash commands and models Claude Code last said it has: nothing until one of its Claude
    /// Codes has been heard.
    #[must_use]
    pub fn catalog(&self) -> Catalog {
        lock(&self.catalog).clone()
    }

    /// Hears Claude Code's commands and models when no Claude Code has said them yet, and does
    /// nothing when they are known, or this was done before (ADR 0042). Blocks while it listens, so
    /// the app calls it on a thread of its own.
    pub fn ensure_catalog(&self, folder: &Path) {
        self.ensure_catalog_with(folder, LIST_SETTLE);
    }

    /// [`Self::ensure_catalog`], with the time without news after which the lists are complete.
    pub fn ensure_catalog_with(&self, folder: &Path, settle: Duration) {
        if !lock(&self.catalog).is_empty() || self.listing.swap(true, Ordering::AcqRel) {
            return;
        }
        self.warm_with(folder, settle);
    }

    /// Starts a Claude Code in a folder only to hear its commands and models, with no message and
    /// so no call to the model, and lets it go once it has been quiet for `settle`.
    pub fn warm_with(&self, folder: &Path, settle: Duration) -> Catalog {
        let started = Instant::now();
        let Some(live) = self.listen(folder, true) else {
            return self.catalog();
        };
        // More of the commands arrive as plugins load: wait until it has been quiet for a while.
        while started.elapsed() < LIST_LIMIT && lock(&live.heard).elapsed() < settle {
            thread::sleep(Duration::from_millis(25));
        }
        drop(live);
        self.catalog()
    }

    /// Starts a Claude Code in a folder with no conversation and no message, so no call to the
    /// model, and waits for its answer to `initialize`. Nothing when it cannot start or answer. Only
    /// one that `hears_lists` keeps the commands and models it says: one that leaves at once would
    /// keep them before plugins push theirs.
    fn listen(&self, folder: &Path, hears_lists: bool) -> Option<Live> {
        let start = Start {
            folder: folder.to_path_buf(),
            conversation: Conversation::Listing,
            model: None,
            effort: None,
            permission_mode: PermissionMode::default(),
            allow_bypass: false,
            added_folders: Vec::new(),
        };
        let connection = self.launcher.launch(&start).ok()?;
        let live = Live::begin(
            connection,
            "listing",
            &start,
            hears_lists.then(|| Arc::clone(&self.catalog)),
            Arc::clone(&self.usage),
            None,
            Arc::clone(&self.reloads),
        );
        let id = self.next_request();
        live.write(&protocol::initialize(&id)).ok()?;
        live.wait_for_answer(&id, HANDSHAKE_PATIENCE)
            .then_some(live)
    }

    /// Whether Arden Code asks Claude Code for the person's usage limits: Show usage limits
    /// (ADR 0043). Until it is told to, it does not.
    pub fn ask_for_usage(&self, asking: bool) {
        self.usage.ask(asking);
    }

    /// The person's usage limits, as Claude Code last reported them.
    #[must_use]
    pub fn usage_limits(&self) -> UsageLimits {
        self.usage.limits()
    }

    /// Asks a Claude Code for a permission mode, unless it applies it already and was asked for
    /// no other since.
    fn ask_for_mode(&self, live: &Live, mode: PermissionMode) {
        {
            let mut wanted = lock(&live.modes.wanted);
            if *wanted == mode {
                return;
            }
            *wanted = mode;
        }
        let id = format!(
            "{MODE_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        );
        lock(&live.modes.asked).insert(id.clone(), mode);
        let _ = live.write(&protocol::set_permission_mode(&id, mode.claude_name()));
    }

    /// Hears the usage limits each time they change.
    pub fn on_usage_limits(&self, listener: usage::Listener) {
        self.usage.listen(listener);
    }

    /// Asks Claude Code for the person's usage limits, unless Arden Code is not to ask, asked
    /// within the last minute, or has an answer younger than `older_than` (ADR 0043). A session's
    /// Claude Code that is running with nothing to do is asked, and answers on its own time; with
    /// none, a Claude Code is started in the folder only to ask, and let go once it has answered.
    /// Blocks while it asks, so the app calls it on a thread of its own.
    pub fn refresh_usage(&self, folder: &Path, older_than: Duration) -> UsageLimits {
        if !self.usage.may_ask(self.usage_floor, older_than) {
            return self.usage_limits();
        }
        let idle = lock(&self.live)
            .values()
            .find(|live| !live.busy.load(Ordering::Acquire))
            .map(Arc::clone);
        if let Some(live) = idle {
            let _ = live.write(&protocol::get_usage(&self.next_usage_request()));
            return self.usage_limits();
        }
        if let Some(live) = self.listen(folder, false) {
            let id = self.next_usage_request();
            if live.write(&protocol::get_usage(&id)).is_ok() {
                live.wait_for_answer(&id, USAGE_PATIENCE);
            }
        }
        self.usage_limits()
    }

    /// Gives every running Claude Code a change to its plugins (ADR 0053): each is asked to reload
    /// them unless that would cost its conversation's prompt cache. An applied reload's commands
    /// replace the slash command list; a held one leaves it, and that session gets the change when
    /// its Claude Code next starts. With none running, the lists are heard again from a Claude Code
    /// started in `folder` only for that, as at start. Blocks while it waits, so the app calls it on
    /// a thread of its own.
    pub fn reload_plugins(&self, folder: &Path) -> Reloaded {
        self.reload_plugins_with(folder, LIST_SETTLE)
    }

    /// [`Self::reload_plugins`], with the time without news after which the lists are complete.
    pub fn reload_plugins_with(&self, folder: &Path, settle: Duration) -> Reloaded {
        let running: Vec<Arc<Live>> = lock(&self.live).values().map(Arc::clone).collect();
        if running.is_empty() {
            self.warm_with(folder, settle);
            return Reloaded { waiting: false };
        }
        let asked: Vec<String> = running
            .iter()
            .filter_map(|live| {
                let id = format!(
                    "{RELOAD_REQUEST}{}",
                    self.requests.fetch_add(1, Ordering::Relaxed) + 1
                );
                live.write(&protocol::reload_plugins(&id)).ok().map(|()| id)
            })
            .collect();
        let waiting = asked.len() < running.len() || self.reloads.any_held(&asked, RELOAD_PATIENCE);
        Reloaded { waiting }
    }

    /// A new id for a request for the usage limits, which the reader knows by its start.
    fn next_usage_request(&self) -> String {
        format!(
            "{USAGE_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        )
    }

    /// A new id for a request for the context window.
    fn next_context_request(&self) -> String {
        format!(
            "{CONTEXT_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        )
    }

    /// Asks a reply's Claude Code how full its context window is, once the reply has ended, and
    /// passes the answer on as an event of the reply, after it finished (ADR 0044). An answer that
    /// gives no figure, or none in time, changes nothing. What else is heard meanwhile is put back
    /// for whoever reads next.
    fn report_context(
        &self,
        live: &Live,
        events: &Receiver<Event>,
        turn_id: &str,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) {
        let id = self.next_context_request();
        if live.write(&protocol::get_context_usage(&id)).is_err() {
            return;
        }
        let deadline = Instant::now() + self.context_patience;
        let mut heard = Vec::new();
        loop {
            match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Event::Frame(Frame::Response {
                    id: answered,
                    error,
                    answer,
                })) if answered == id => {
                    if let Some(context_window) = context::window_in(error.as_deref(), &answer) {
                        emit(TurnEvent::ContextWindowChanged {
                            turn_id: turn_id.to_owned(),
                            context_window,
                        });
                    }
                    break;
                }
                Ok(other) => heard.push(other),
                Err(_) => break,
            }
        }
        for event in heard {
            let _ = live.sender.send(event);
        }
    }

    /// A new id for a request of Arden Code's.
    fn next_request(&self) -> String {
        format!(
            "arden-{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        )
    }

    /// The Claude Code of a session, marked busy, started and greeted when it is not running. It
    /// carries on the session's conversation when it has one, from the entry `resume_at` after a
    /// rewind (ADR 0071); when Claude Code cannot find it, a new conversation starts, and the
    /// answer says so.
    fn live(
        &self,
        session_id: &str,
        folder: &Path,
        (saved, resume_at): (Option<&str>, Option<&str>),
        choices: Choices,
        mode: PermissionMode,
    ) -> Result<(Arc<Live>, bool), Problem> {
        let running = lock(&self.live).get(session_id).map(Arc::clone);
        if let Some(live) = running {
            if live.choices == choices && live.can_apply(mode) {
                live.busy.store(true, Ordering::Release);
                // The mode changes without a new Claude Code (ADR 0044).
                self.ask_for_mode(&live, mode);
                return Ok((live, false));
            }
            // Started with another model or effort, or without the flag Bypass permissions needs: it
            // is ended, and the conversation carries on in a Claude Code started with these
            // (ADR 0041, ADR 0044).
            self.forget(session_id);
        }
        let fresh = || Conversation::New(uuid::Uuid::new_v4().to_string());
        let Some(saved) = saved else {
            return self
                .start(session_id, folder, fresh(), choices, mode)
                .map(|live| (live, false));
        };
        let conversation = match resume_at {
            Some(entry) => Conversation::ResumeAt {
                id: saved.to_owned(),
                entry: entry.to_owned(),
            },
            None => Conversation::Resume(saved.to_owned()),
        };
        match self.start(session_id, folder, conversation, choices.clone(), mode) {
            Ok(live) => Ok((live, false)),
            // Claude Code ends at once when it has no such conversation.
            Err(Problem::Stopped(why)) => {
                tracing::warn!(session = %session_id, %why, "Claude Code did not carry on the conversation, so a new one starts");
                self.start(session_id, folder, fresh(), choices, mode)
                    .map(|live| (live, true))
            }
            Err(problem) => Err(problem),
        }
    }

    /// Starts and greets a Claude Code for a session, in a conversation.
    fn start(
        &self,
        session_id: &str,
        folder: &Path,
        conversation: Conversation,
        choices: Choices,
        mode: PermissionMode,
    ) -> Result<Arc<Live>, Problem> {
        let start = Start {
            folder: folder.to_path_buf(),
            conversation,
            model: choices.model,
            effort: choices.effort,
            permission_mode: mode,
            allow_bypass: self.bypass_allowed.load(Ordering::Acquire),
            added_folders: choices.added_folders,
        };
        let connection = self.launcher.launch(&start).map_err(Problem::Launch)?;
        let live = Arc::new(Live::begin(
            connection,
            session_id,
            &start,
            Some(Arc::clone(&self.catalog)),
            Arc::clone(&self.usage),
            Some(Arc::clone(&self.listening)),
            Arc::clone(&self.reloads),
        ));
        let id = self.next_request();
        live.write(&protocol::initialize(&id)).map_err(|error| {
            Problem::Stopped(format!("Claude Code could not be written to: {error}"))
        })?;
        let deadline = Instant::now() + HANDSHAKE_PATIENCE;
        {
            let events = lock(&live.events);
            loop {
                match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(Event::Frame(Frame::Response {
                        id: answered,
                        error,
                        answer,
                    })) if answered == id => {
                        if let Some(error) = error {
                            return Err(Problem::NotUnderstood(format!(
                                "Claude Code refused to start the conversation: {error}"
                            )));
                        }
                        // It may not apply the mode it was started in, such as Auto where the
                        // account has no Auto (ADR 0044).
                        if let Some(name) = answer["current_permission_mode"].as_str()
                            && PermissionMode::from_claude_name(name) != Some(mode)
                        {
                            tell(Some(&self.listening), session_id, live.modes.reported(name));
                        }
                        break;
                    }
                    Ok(Event::Ended) | Err(RecvTimeoutError::Disconnected) => {
                        return Err(Problem::Stopped(
                            "Claude Code ended before the conversation started".into(),
                        ));
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        return Err(Problem::NotUnderstood(
                            "Claude Code did not answer when the conversation started".into(),
                        ));
                    }
                    Ok(_) => {}
                }
            }
        }
        live.busy.store(true, Ordering::Release);
        lock(&self.live).insert(session_id.to_owned(), Arc::clone(&live));
        Ok(live)
    }

    /// Forgets the Claude Code of a session, which ends it.
    fn forget(&self, session_id: &str) {
        lock(&self.live).remove(session_id);
    }

    /// Stops the turn that is running. Its result is still to come, after the frames it had sent.
    fn interrupt(&self, live: &Live) {
        let _ = live.write(&protocol::interrupt(&self.next_request()));
        live.owed.fetch_add(1, Ordering::AcqRel);
    }

    /// The Claude Code of a session, ready for a message: the late frames of any reply that was
    /// stopped are read first and set aside, up to its result. One that does not finish them is
    /// ended, and another is started.
    fn settled(
        &self,
        session_id: &str,
        folder: &Path,
        carried: (Option<&str>, Option<&str>),
        choices: Choices,
        mode: PermissionMode,
    ) -> Result<(Arc<Live>, bool), Problem> {
        let (live, lost) = self.live(session_id, folder, carried, choices.clone(), mode)?;
        let deadline = Instant::now() + DRAIN_PATIENCE;
        {
            let events = lock(&live.events);
            while live.owed.load(Ordering::Acquire) > 0 {
                match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(Event::Frame(Frame::Result { .. })) => {
                        live.owed.fetch_sub(1, Ordering::AcqRel);
                    }
                    Ok(Event::Frame(Frame::Request { id, request })) => {
                        let answer = match request {
                            Request::CanUseTool(_) => {
                                protocol::deny(&id, "The person stopped the reply.", false)
                            }
                            Request::Other(subtype) => protocol::refuse(
                                &id,
                                &format!("Arden Code does not serve {subtype}"),
                            ),
                        };
                        let _ = live.write(&answer);
                    }
                    Ok(_) => {}
                    Err(_) => {
                        drop(events);
                        tracing::warn!(session = %session_id, "a stopped reply never ended, so Claude Code is started again");
                        self.forget(session_id);
                        // One not yet remembered carries on as the session says: a new
                        // conversation, or the one it resumed at an entry (ADR 0071).
                        let remembered = live
                            .remembered
                            .load(Ordering::Acquire)
                            .then(|| lock(&live.conversation).clone());
                        drop(live);
                        let carried = match &remembered {
                            Some(id) => (Some(id.as_str()), None),
                            None => carried,
                        };
                        return self.live(session_id, folder, carried, choices, mode);
                    }
                }
            }
        }
        Ok((live, lost))
    }
}

/// Hands the person's answer to a request back to Claude Code, and says what became of it. A
/// denial stops the turn: its result is still to come.
fn hand_back(live: &Live, answered: &Pending, answer: Answer) -> ApprovalState {
    match answer {
        Answer::Deny => {
            let _ = live.write(&protocol::deny(&answered.request_id, DENIED, true));
            live.owed.fetch_add(1, Ordering::AcqRel);
            ApprovalState::Denied
        }
        Answer::AlwaysAllow if answered.rule.is_some() => {
            let rules: Vec<serde_json::Value> = answered.rule.iter().cloned().collect();
            let _ = live.write(&protocol::allow(
                &answered.request_id,
                &answered.input,
                &rules,
            ));
            ApprovalState::AlwaysAllowed
        }
        Answer::Allow | Answer::AlwaysAllow => {
            let _ = live.write(&protocol::allow(&answered.request_id, &answered.input, &[]));
            ApprovalState::Allowed
        }
    }
}

/// Ends a reply that could not reach Claude, with what to do.
fn fail(turn_id: &str, problem: &Problem, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
    let _ = emit(TurnEvent::ItemAdded {
        turn_id: turn_id.to_owned(),
        item: Item::Error {
            id: format!("{turn_id}-error"),
            message: problem.details(),
            code: Some(problem.code()),
        },
    });
    let _ = emit(TurnEvent::Failed {
        turn_id: turn_id.to_owned(),
    });
}

/// One reply as it happens: the frames Claude Code sends, the requests that wait for the person,
/// and the person's answers and stop.
struct Answering<'a> {
    driver: &'a ClaudeDriver,
    live: &'a Live,
    session_id: &'a str,
    turn_id: &'a str,
    folder: &'a Path,
    reply: Reply,
    pending: Vec<Pending>,
    /// Remembers the conversation for the session, once Claude has answered in it.
    remember: &'a dyn Fn(&str),
}

/// Whether a reply goes on after something it heard.
#[derive(PartialEq, Eq)]
enum Next {
    Continue,
    Over,
    /// Claude Code ended in the middle of the reply.
    Ended,
}

impl Answering<'_> {
    fn added(&self, item: Item) -> TurnEvent {
        TurnEvent::ItemAdded {
            turn_id: self.turn_id.to_owned(),
            item,
        }
    }

    /// Hands an event to the session; when the session wants the reply stopped, it stops.
    fn show(&mut self, event: TurnEvent, emit: &mut dyn FnMut(TurnEvent) -> Flow) -> Next {
        if emit(event) == Flow::Stop {
            self.stop();
            return Next::Over;
        }
        Next::Continue
    }

    /// Stops the reply: each request that waits is answered no, then Claude Code is interrupted.
    fn stop(&mut self) {
        self.deny_waiting();
        self.driver.interrupt(self.live);
    }

    /// Answers no to each request that still waits, as the reply is over.
    fn deny_waiting(&mut self) {
        for waiting in self.pending.drain(..) {
            let _ = self
                .live
                .write(&protocol::deny(&waiting.request_id, STOPPED, false));
        }
    }

    /// Claude Code asks for permission: the request waits for the person.
    fn on_permission(
        &mut self,
        id: String,
        permission: protocol::Permission,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) -> Next {
        let (item, rule) = if permission.tool == plan::TOOL {
            (plan::item(self.turn_id, &id, &permission), None)
        } else if permission.tool == question::TOOL {
            let Some(item) = question::item(self.turn_id, &id, &permission) else {
                let _ = self
                    .live
                    .write(&protocol::deny(&id, UNREADABLE_QUESTIONS, false));
                return Next::Continue;
            };
            (item, None)
        } else {
            (
                approval::item(self.turn_id, &id, &permission, self.folder),
                approval::rule_of(&permission.suggestions).map(|(_, rule)| rule),
            )
        };
        self.pending.push(Pending {
            request_id: id,
            item: item.clone(),
            input: permission.input,
            rule,
        });
        let event = self.added(item);
        self.show(event, emit)
    }

    /// Claude Code no longer needs an answer to a request.
    fn on_cancel(&mut self, id: &str, emit: &mut dyn FnMut(TurnEvent) -> Flow) -> Next {
        let Some(at) = self
            .pending
            .iter()
            .position(|waiting| waiting.request_id == id)
        else {
            return Next::Continue;
        };
        let given_up = self.pending.remove(at);
        let item = match given_up.item {
            Item::Questions { .. } => {
                question::with_answers(&given_up.item, Vec::new(), QuestionState::Cancelled)
            }
            Item::Plan { .. } => plan::with_state(&given_up.item, PlanState::Cancelled, None),
            _ => approval::with_state(&given_up.item, ApprovalState::Cancelled),
        };
        let event = self.added(item);
        self.show(event, emit)
    }

    /// The person answers questions: they go back to Claude Code, keyed by each question's text.
    fn on_answers(
        &mut self,
        item_id: &str,
        answers: &[QuestionAnswer],
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) -> Next {
        let Some(at) = self.pending.iter().position(|waiting| {
            waiting.item.id() == item_id && matches!(waiting.item, Item::Questions { .. })
        }) else {
            return Next::Continue;
        };
        let answered = self.pending.remove(at);
        let answers = question::to_asked(&answered.item, answers);
        let input = question::answered_input(&answered.input, &answers);
        let _ = self
            .live
            .write(&protocol::allow(&answered.request_id, &input, &[]));
        let event = self.added(question::with_answers(
            &answered.item,
            answers,
            QuestionState::Answered,
        ));
        self.show(event, emit)
    }

    /// The person answers a plan: starting it sets the mode to work in, and keeping on planning
    /// hands Claude their words without stopping the reply (ADR 0044).
    fn on_plan(
        &mut self,
        item_id: &str,
        answer: PlanAnswer,
        feedback: Option<String>,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) -> Next {
        let Some(at) = self.pending.iter().position(|waiting| {
            waiting.item.id() == item_id && matches!(waiting.item, Item::Plan { .. })
        }) else {
            return Next::Continue;
        };
        let answered = self.pending.remove(at);
        let given = feedback.filter(|_| answer == PlanAnswer::KeepPlanning);
        let (frame, state) = plan::answer(
            &answered.request_id,
            &answered.input,
            answer,
            given.as_deref(),
        );
        let _ = self.live.write(&frame);
        // The session takes the mode the plan starts in at once, whether or not Claude Code
        // reports it (ADR 0044).
        if let Some(mode) = plan::starts_in(answer) {
            tell(
                Some(&self.driver.listening),
                self.session_id,
                Some(self.live.modes.applies(mode)),
            );
        }
        let event = self.added(plan::with_state(&answered.item, state, given));
        self.show(event, emit)
    }

    /// The person answers a request. Denying it stops the reply.
    fn on_answer(
        &mut self,
        item_id: &str,
        answer: Answer,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) -> Next {
        let Some(at) = self.pending.iter().position(|waiting| {
            waiting.item.id() == item_id && matches!(waiting.item, Item::Approval { .. })
        }) else {
            return Next::Continue;
        };
        let answered = self.pending.remove(at);
        let state = hand_back(self.live, &answered, answer);
        let event = self.added(approval::with_state(&answered.item, state));
        if state != ApprovalState::Denied {
            return self.show(event, emit);
        }
        self.deny_waiting();
        let _ = emit(event);
        let _ = emit(TurnEvent::Stopped {
            turn_id: self.turn_id.to_owned(),
        });
        Next::Over
    }

    /// A frame of the reply.
    fn on_frame(&mut self, frame: &Frame, emit: &mut dyn FnMut(TurnEvent) -> Flow) -> Next {
        // Claude has answered in the conversation: from now on it can be carried on.
        if matches!(frame, Frame::Result { .. })
            && !self.live.remembered.swap(true, Ordering::AcqRel)
        {
            (self.remember)(&lock(&self.live.conversation));
        }
        // Claude Code moved to a new conversation: that is the one to carry on, once it answers
        // in it, and the reply says so.
        if let Frame::ConversationReset { new_id } = frame
            && !new_id.is_empty()
        {
            lock(&self.live.conversation).clone_from(new_id);
            self.live.remembered.store(false, Ordering::Release);
            let event = self.added(Item::Status {
                id: format!("{}-new-conversation-{new_id}", self.turn_id),
                kind: StatusKind::NewConversation,
            });
            return self.show(event, emit);
        }
        for event in self.reply.on(frame) {
            if self.show(event, emit) == Next::Over {
                return Next::Over;
            }
        }
        if self.reply.ended() {
            Next::Over
        } else {
            Next::Continue
        }
    }

    /// What the reply does with something it heard.
    fn on(&mut self, event: Event, emit: &mut dyn FnMut(TurnEvent) -> Flow) -> Next {
        match event {
            Event::Frame(Frame::Request {
                id,
                request: Request::CanUseTool(permission),
            }) => self.on_permission(id, permission, emit),
            Event::Frame(Frame::Request {
                id,
                request: Request::Other(subtype),
            }) => {
                let _ = self.live.write(&protocol::refuse(
                    &id,
                    &format!("Arden Code does not serve {subtype}"),
                ));
                Next::Continue
            }
            Event::Frame(Frame::Cancel { id }) => self.on_cancel(&id, emit),
            Event::Frame(frame) => self.on_frame(&frame, emit),
            Event::Control { turn, control } if turn == self.turn_id => match control {
                Control::Answer { item_id, answer } => self.on_answer(&item_id, answer, emit),
                Control::Answers { item_id, answers } => self.on_answers(&item_id, &answers, emit),
                Control::Plan {
                    item_id,
                    answer,
                    feedback,
                } => self.on_plan(&item_id, answer, feedback, emit),
                Control::Stop => {
                    self.stop();
                    Next::Over
                }
            },
            // The person's doing in a turn that is over.
            Event::Control { .. } => Next::Continue,
            Event::Ended => Next::Ended,
        }
    }
}

impl AgentDriver for ClaudeDriver {
    fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
        let (session_id, turn_id) = (request.session_id, request.turn_id);
        let settled = self.settled(
            session_id,
            request.folder,
            (request.conversation, request.resume_at),
            request.choices,
            request.permission_mode,
        );
        let (live, lost) = match settled {
            Ok(settled) => settled,
            Err(problem) => {
                tracing::warn!(session = %session_id, details = %problem.details(), "Claude could not be reached");
                fail(turn_id, &problem, emit);
                return;
            }
        };
        let _busy = Busy(&live);
        if lost
            && emit(TurnEvent::ItemAdded {
                turn_id: turn_id.to_owned(),
                item: Item::Status {
                    id: format!("{turn_id}-new-conversation"),
                    kind: StatusKind::NewConversation,
                },
            }) == Flow::Stop
        {
            return;
        }
        if matches!(request.controls.try_recv(), Ok(Control::Stop)) {
            return;
        }
        let forward = live.sender.clone();
        let controls = request.controls;
        let turn = turn_id.to_owned();
        thread::spawn(move || {
            while let Ok(control) = controls.recv() {
                let event = Event::Control {
                    turn: turn.clone(),
                    control,
                };
                if forward.send(event).is_err() {
                    break;
                }
            }
        });
        if let Err(error) = live.write(&protocol::user_message(request.prompt)) {
            self.forget(session_id);
            fail(
                turn_id,
                &Problem::Stopped(format!("Claude Code could not be written to: {error}")),
                emit,
            );
            return;
        }
        // The session's first message names it, while Claude works on the reply (ADR 0050).
        if request.names {
            let id = format!(
                "{TITLE_REQUEST}{}",
                self.requests.fetch_add(1, Ordering::Relaxed) + 1
            );
            let _ = live.write(&protocol::generate_session_title(&id, request.prompt));
        }
        let mut turn = Answering {
            driver: self,
            live: &live,
            session_id,
            turn_id,
            folder: request.folder,
            reply: Reply::new(turn_id, request.folder),
            pending: Vec::new(),
            remember: request.remember,
        };
        let events = lock(&live.events);
        loop {
            let Ok(event) = events.recv() else {
                return;
            };
            match turn.on(event, emit) {
                Next::Continue => {}
                Next::Over => {
                    // The reply used some of the person's usage limits (ADR 0043).
                    if self.usage.may_ask(self.usage_floor, Duration::ZERO) {
                        let _ = live.write(&protocol::get_usage(&self.next_usage_request()));
                    }
                    // A reply Claude Code ended itself filled some of the context window. A stopped
                    // one has its result still to come.
                    if turn.reply.ended() {
                        self.report_context(&live, &events, turn_id, emit);
                    }
                    return;
                }
                Next::Ended => {
                    drop(events);
                    self.forget(session_id);
                    fail(
                        turn_id,
                        &Problem::Stopped("Claude Code ended before the reply did".into()),
                        emit,
                    );
                    return;
                }
            }
        }
    }

    fn end(&self, session_id: &str) {
        self.forget(session_id);
    }

    /// Asks a session's running Claude Code to apply a permission mode at once. One that would
    /// refuse it, and is not answering, is ended: the next message starts one that takes it.
    fn set_permission_mode(&self, session_id: &str, mode: PermissionMode) {
        let running = lock(&self.live).get(session_id).map(Arc::clone);
        let Some(live) = running else { return };
        if live.can_apply(mode) {
            self.ask_for_mode(&live, mode);
        } else if !live.busy.load(Ordering::Acquire) {
            // Claude Code would refuse it: the next message starts one that takes it, carrying on
            // the conversation, and this one has nothing left to do.
            self.forget(session_id);
        }
    }

    fn allow_bypass_permissions(&self, allowed: bool) {
        self.bypass_allowed.store(allowed, Ordering::Release);
    }

    /// Hears what Claude Code says about a session outside its replies: the permission mode it
    /// applies, whoever changed it, a mode it refused (ADR 0044), and the name it suggests
    /// (ADR 0050).
    fn on_session_changes(&self, listener: SessionListener) {
        *lock(&self.listening) = Some(listener);
    }

    /// Has the session's Claude Code, running or started for it as for a reply, rewind the files
    /// since a message, or say what that would change (ADR 0071). One that cannot carry on the
    /// session's conversation is let go, so the next reply starts a new one and says so.
    fn rewind_files(&self, request: FilesRewindRequest<'_>) -> FilesRewind {
        let session_id = request.session_id;
        let unreachable = |problem: &Problem| {
            tracing::warn!(session = %session_id, details = %problem.details(), "Claude Code could not be asked to rewind files");
            FilesRewind::NotRewindable {
                refusal: FilesRefusal::Unreachable {
                    code: problem.code(),
                    details: problem.details(),
                },
            }
        };
        let settled = self.settled(
            session_id,
            request.folder,
            (request.conversation, request.resume_at),
            request.choices,
            request.permission_mode,
        );
        let live = match settled {
            Ok((live, false)) => live,
            Ok((_, true)) => {
                self.forget(session_id);
                return unreachable(&Problem::Stopped(
                    "Claude Code could not carry on the session's conversation".into(),
                ));
            }
            Err(problem) => return unreachable(&problem),
        };
        let _busy = Busy(&live);
        let id = format!(
            "{REWIND_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        );
        let asked = protocol::rewind_files(&id, request.message_id, request.dry_run);
        if let Err(error) = live.write(&asked) {
            self.forget(session_id);
            return unreachable(&Problem::Stopped(format!(
                "Claude Code could not be written to: {error}"
            )));
        }
        let deadline = Instant::now() + REWIND_PATIENCE;
        let events = lock(&live.events);
        loop {
            match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Event::Frame(Frame::Response {
                    id: answered,
                    error,
                    answer,
                })) if answered == id => {
                    return rewind::files_rewind(error.as_deref(), &answer, request.folder);
                }
                Ok(Event::Ended) | Err(RecvTimeoutError::Disconnected) => {
                    drop(events);
                    self.forget(session_id);
                    return unreachable(&Problem::Stopped(
                        "Claude Code ended before it answered the rewind".into(),
                    ));
                }
                Err(RecvTimeoutError::Timeout) => {
                    return unreachable(&Problem::NotUnderstood(
                        "Claude Code did not answer the rewind".into(),
                    ));
                }
                Ok(_) => {}
            }
        }
    }
}
