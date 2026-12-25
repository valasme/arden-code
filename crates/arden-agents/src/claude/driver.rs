//! The Claude driver (ADR 0038): one Claude Code per session, kept between turns, spoken to over
//! its input and output.

use std::collections::{HashMap, HashSet};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, TryLockError, Weak};
use std::thread;
use std::time::{Duration, Instant};

use arden_core::error::ErrorCode;

use super::approval;
use super::background::Tasks;
use super::catalog::Catalog;
use super::context::{self, CONTEXT_REQUEST, Loaded};
use super::launch::{Connection, Conversation, LaunchError, Launcher, Start};
use super::lines::{BoundedLines, Line};
use super::locate::MINIMUM_VERSION;
use super::plan;
use super::protocol::{self, Block, Frame, Request, StreamEvent};
use super::question;
use super::queue::{Refused, Sending, Taking, queue};
use super::reply::{self, Reply};
use super::rewind;
use super::usage::{self, USAGE_REQUEST, Usage};
use crate::background::BackgroundWork;
use crate::context_window::ContextWindow;
use crate::driver::{
    AgentDriver, Answer, AnsweredSideQuestion, Control, FilesRewindRequest, Flow, PlanAnswer,
    Receipt, ReplyRequest, SessionChange, SessionListener, SideAnswerEvent, SideQuestionRequest,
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
/// The most of one frame of Claude Code's that is read, in bytes. A larger one is never held whole:
/// it ends its Claude Code, and the reply fails as not understood.
const FRAME_LIMIT: usize = 32 * 1024 * 1024;
/// The most frames read for a reply that it has not taken yet. A reply takes its frames as they
/// come, so only one that hangs falls this far behind: it ends its Claude Code rather than hold the
/// rest of the conversation in memory, and fails as not understood.
const FRAME_BACKLOG: usize = 4096;
/// The start of the ids of Arden Code's requests for a permission mode, which the reader knows
/// them by (ADR 0044).
const MODE_REQUEST: &str = "arden-mode-";
/// The start of the ids of Arden Code's requests for a session's name (ADR 0050).
const TITLE_REQUEST: &str = "arden-title-";
/// The start of the id of a request to reload a Claude Code's plugins (ADR 0053).
const RELOAD_REQUEST: &str = "arden-reload-";
/// How long the running Claude Codes have to answer a reload of their plugins.
const RELOAD_PATIENCE: Duration = Duration::from_secs(30);
/// The start of the ids of requests to reload a Claude Code's skills (ADR 0079).
const SKILLS_REQUEST: &str = "arden-skills-";
/// How long the running Claude Codes have to answer a reload of their skills.
const SKILLS_PATIENCE: Duration = Duration::from_secs(10);
/// The start of the ids of requests for what a Claude Code loaded, for the Claude Code page
/// (ADR 0079).
const LOADED_REQUEST: &str = "arden-loaded-";
/// How long a Claude Code has to say what it loaded.
const LOADED_PATIENCE: Duration = Duration::from_secs(20);
/// The start of the ids of requests to rewind files (ADR 0071).
const REWIND_REQUEST: &str = "arden-rewind-";
/// The start of the ids of requests to stop a task (ADR 0077).
const STOP_REQUEST: &str = "arden-stop-";
/// How long a Claude Code has to rewind files, or say what that would change: it reads and writes
/// them (ADR 0071).
const REWIND_PATIENCE: Duration = Duration::from_secs(60);
/// How long the person's Stop of a piece of background work waits for Claude Code to take it
/// (ADR 0077). It answers at once; the work's end comes in the frames that follow.
const STOP_PATIENCE: Duration = Duration::from_secs(10);
/// The id of the hook that denies a side question's tools (ADR 0075).
const NO_TOOLS_HOOK: &str = "arden-no-tools";
/// What Claude is told when a side question's Claude asks for a tool.
const NO_TOOLS: &str = "A side question has no tools.";
/// The line ahead of every side question: without it, Claude tries tools first (ADR 0075).
const SIDE_LINE: &str =
    "This is a side question; answer only from the conversation so far, without tools.";
/// How often a side question looks whether the person stopped it, while Claude Code is silent.
const SIDE_LOOK: Duration = Duration::from_millis(50);
/// How long a side question's Claude Code may say nothing before it is taken as stuck. It has no
/// tools to wait for, and streams its thinking.
const SIDE_SILENCE: Duration = Duration::from_mins(3);
/// How long a reply goes without a word from Claude Code before it is taken for stalled, while no
/// tool runs and nothing waits for the person: then the reply fails and that Claude Code is ended.
/// Claude Code streams as it writes, and says when it tries the model again, so ten minutes of
/// silence is not thinking.
const STALL_SILENCE: Duration = Duration::from_mins(10);
/// How often a reply looks whether it has stalled.
const STALL_LOOK: Duration = Duration::from_millis(50);
/// How many earlier side questions go with a new one, as Claude Code sends (ADR 0075).
const EARLIER_SIDE_QUESTIONS: usize = 20;
/// How much text of earlier side questions goes with a new one, at most: older ones that do not
/// fit are left out (ADR 0075).
pub(crate) const SIDE_HISTORY_BUDGET: usize = 64 * 1024;
/// What Claude is told about a request of a turn Claude Code started by itself that no one shows
/// the person (ADR 0077).
const UNASKED: &str = "The person was not asked: they did not send a message for this turn.";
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
        Frame::TaskStarted { .. } => "task started",
        Frame::TaskUpdated { .. } => "task updated",
        Frame::TaskNotification { .. } => "task notification",
        Frame::BackgroundTasksChanged { .. } => "background tasks changed",
        Frame::NotificationReplayed => "notification replayed",
        Frame::Other => "other",
    }
}

/// Where the reader takes a frame.
#[derive(Debug, PartialEq, Eq)]
enum Route {
    /// To the reply to the person's message, or whoever reads the session's events next.
    Reply,
    /// To the turn Claude Code started by itself; `starts` when the frame is its first.
    ItsOwn { starts: bool },
    /// Nowhere: no reply asked for it, as a background subagent's frame between replies.
    Aside,
}

/// Tells the frames of the turns the person asked for from those of a turn Claude Code starts by
/// itself, as when background work Claude started finishes (ADR 0077). What finished, for the turn
/// it starts, is the background work's to say. The reader keeps it.
struct Turns {
    /// How many of the person's messages were sent whose turn has not ended.
    asked: Arc<AtomicUsize>,
    /// Whether a turn Claude Code started by itself is running.
    its_own_running: bool,
}

impl Turns {
    /// Where a frame goes: to the reply, to a turn Claude Code started by itself, up to its result,
    /// or nowhere, as a background subagent's frame while no message waits for its turn.
    fn route(&mut self, frame: &Frame) -> Route {
        let asked = self.asked.load(Ordering::Acquire);
        match frame {
            // A result Claude Code marks as its own never ends a turn the person asked for, even
            // one whose frames came first. One with no turn before it shows nothing.
            Frame::Result { .. } if self.its_own_running => {
                self.its_own_running = false;
                Route::ItsOwn { starts: false }
            }
            // What tasks do is the background work's to tell.
            Frame::TaskStarted { .. }
            | Frame::TaskUpdated { .. }
            | Frame::TaskNotification { .. }
            | Frame::Result {
                by_itself: true, ..
            } => Route::Aside,
            Frame::Result { .. } if asked == 0 => Route::Aside,
            Frame::Result { .. } => {
                self.asked.fetch_sub(1, Ordering::AcqRel);
                Route::Reply
            }
            // What finished joined the turn that runs, and the background work forgets it.
            Frame::NotificationReplayed => {
                if self.its_own_running {
                    Route::ItsOwn { starts: false }
                } else {
                    Route::Reply
                }
            }
            Frame::Stream { .. }
            | Frame::Assistant { .. }
            | Frame::ToolResults { .. }
            | Frame::UserMessage { .. }
            | Frame::Request { .. }
            | Frame::Cancel { .. }
            | Frame::ConversationReset { .. }
                if self.its_own_running =>
            {
                Route::ItsOwn { starts: false }
            }
            Frame::Stream {
                subagent: false, ..
            }
            | Frame::Assistant {
                subagent: false, ..
            }
            | Frame::ToolResults {
                subagent: false, ..
            }
            | Frame::UserMessage { .. }
                if asked == 0 =>
            {
                self.its_own_running = true;
                Route::ItsOwn { starts: true }
            }
            Frame::Stream { .. } | Frame::Assistant { .. } | Frame::ToolResults { .. }
                if asked == 0 =>
            {
                Route::Aside
            }
            _ => Route::Reply,
        }
    }
}

/// A turn Claude Code started by itself, waiting for the reply that streams it (ADR 0077): its
/// frames, and the way the person's doing reaches it.
struct ItsOwn {
    events: Taking<Event>,
    sender: Sending<Event>,
}

/// The turns a session's Claude Code started by itself whose reply has not begun, by the driver's
/// id for each.
type Unclaimed = Arc<Mutex<HashMap<String, ItsOwn>>>;

/// What the reader does with the frames of the turn Claude Code started by itself that runs.
struct ItsOwnTurns {
    session: String,
    listening: Option<Listening>,
    /// Whether the Claude Code is still the session's: a retired one opens no turn.
    current: Current,
    unclaimed: Unclaimed,
    /// Where the running one's frames go: none when no one shows it.
    running: Option<Sending<Event>>,
    /// The most of its frames that may wait for it.
    backlog: usize,
}

impl ItsOwnTurns {
    /// Opens a turn Claude Code started by itself, for the session to show, with what finished.
    /// With no one to show it, it is set aside.
    fn open(&mut self, finished: Vec<String>) {
        self.running = None;
        if !self.current.load(Ordering::Acquire) {
            return;
        }
        let Some(listener) = self
            .listening
            .as_ref()
            .and_then(|listening| lock(listening).clone())
        else {
            return;
        };
        let (sender, events) = queue(self.backlog);
        let id = uuid::Uuid::new_v4().to_string();
        lock(&self.unclaimed).insert(
            id.clone(),
            ItsOwn {
                events,
                sender: sender.clone(),
            },
        );
        self.running = Some(sender);
        listener(
            &self.session,
            SessionChange::TurnStartedByItself {
                id,
                summaries: finished,
            },
        );
    }

    /// Passes a frame to the running turn. One that cannot take it, as it was stopped or no one
    /// shows it, has each request answered no, so that Claude Code does not wait.
    fn pass(&self, frame: Frame, input: &Input) -> Sorted {
        let event = Event::Frame(frame);
        let (undelivered, why, sorted) = match &self.running {
            None => (event, UNASKED, Sorted::On),
            Some(sender) => match sender.frame(event) {
                Ok(()) => return Sorted::On,
                Err(Refused::Gone(event)) => (event, STOPPED, Sorted::On),
                // Its Claude Code is about to end, and with it the request.
                Err(Refused::Behind(event)) => (event, STOPPED, Sorted::Behind),
            },
        };
        if let Event::Frame(Frame::Request { id, request }) = undelivered {
            let _ = write_to(input, &unheard(&id, &request, why));
        }
        sorted
    }
}

/// Where the reader takes each frame that is not heard at once.
struct Sorting {
    turns: Turns,
    its_own: ItsOwnTurns,
    /// What says which background work finished, for a turn Claude Code starts by itself: none
    /// while no one hears the session, as then no such turn shows.
    background: Option<Arc<Background>>,
    /// To the reply to the person's message.
    reply: Sending<Event>,
    input: Input,
}

/// What became of a frame the reader took where it goes.
#[derive(Debug, PartialEq, Eq)]
enum Sorted {
    /// It went, or was set aside: the reader reads on.
    On,
    /// The replies are gone, as the driver is.
    Gone,
    /// The turn it was for has [`FRAME_BACKLOG`] frames it has not taken yet.
    Behind,
}

impl Sorting {
    /// Takes a frame where it goes.
    fn sort(&mut self, frame: Frame) -> Sorted {
        match self.turns.route(&frame) {
            Route::Reply => match self.reply.frame(Event::Frame(frame)) {
                Ok(()) => Sorted::On,
                Err(Refused::Gone(_)) => Sorted::Gone,
                Err(Refused::Behind(_)) => Sorted::Behind,
            },
            Route::ItsOwn { starts } => {
                if starts {
                    tracing::debug!(session = %self.its_own.session, "Claude Code started a turn by itself");
                    let finished = self
                        .background
                        .as_ref()
                        .map(|background| background.take_summaries())
                        .unwrap_or_default();
                    self.its_own.open(finished);
                }
                self.its_own.pass(frame, &self.input)
            }
            Route::Aside => {
                tracing::debug!(session = %self.its_own.session, frame = kind_of(&frame), "a frame no reply asked for is set aside");
                Sorted::On
            }
        }
    }

    /// Tells the replies Claude Code ended.
    fn ended(&self) {
        if let Some(running) = &self.its_own.running {
            let _ = running.send(Event::Ended);
        }
        let _ = self.reply.send(Event::Ended);
    }
}

/// Who hears what the driver says about sessions: one listener, once the app has given it.
type Listening = Arc<Mutex<Option<SessionListener>>>;

/// Whether a Claude Code is still the one running for its session. Once it is retired, replaced or
/// ended, what it still says about the session is not told: it would undo what the one after it
/// says.
type Current = Arc<AtomicBool>;

/// A session's background work, as one Claude Code reports it (ADR 0077). It is told while that
/// Claude Code is the session's: it starts empty, and says nothing once it has ended.
struct Background {
    session: String,
    listening: Listening,
    reported: Mutex<Reported>,
}

struct Reported {
    tasks: Tasks,
    /// Whether the Claude Code still runs for the session.
    current: bool,
}

impl Background {
    /// The work of a Claude Code that starts for a session: none, which is told, as the work of
    /// any Claude Code before it ended with it.
    fn begin(session: &str, listening: Listening) -> Self {
        let background = Self {
            session: session.to_owned(),
            listening,
            reported: Mutex::new(Reported {
                tasks: Tasks::default(),
                current: true,
            }),
        };
        background.tell(&BackgroundWork::default());
        background
    }

    fn hear(&self, frame: &Frame) {
        let mut reported = lock(&self.reported);
        if reported.tasks.hear(frame) && reported.current {
            self.tell(reported.tasks.work());
        }
    }

    /// The Claude Code ended, or is ended, and what ran in the background with it: what finished
    /// stays listed until another starts.
    fn ended(&self) {
        let mut reported = lock(&self.reported);
        if reported.tasks.ended() && reported.current {
            self.tell(reported.tasks.work());
        }
        reported.current = false;
    }

    /// The summaries of the background work that finished since Claude Code last started a turn by
    /// itself.
    fn take_summaries(&self) -> Vec<String> {
        lock(&self.reported).tasks.take_summaries()
    }

    /// How many pieces of background work run, while the Claude Code is the session's.
    fn live(&self) -> usize {
        let reported = lock(&self.reported);
        if reported.current {
            reported.tasks.work().running.len()
        } else {
            0
        }
    }

    fn tell(&self, work: &BackgroundWork) {
        tell(
            Some(&self.listening),
            &self.session,
            Some(SessionChange::BackgroundWorkChanged(work.clone())),
        );
    }
}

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

/// The answers to one kind of request that no reply hears, as the readers hear them, for whoever
/// waits for them. Only the answers to requests someone waits for are kept: each is expected before
/// it is asked, and forgotten, under the same lock, once its waiter has it or gives up. One that
/// comes late, or that nobody asked for, is dropped.
struct Awaited<T> {
    /// By the id of each request waited for: its answer, once it came.
    answers: Mutex<HashMap<String, Option<T>>>,
    heard: Condvar,
}

impl<T> Default for Awaited<T> {
    fn default() -> Self {
        Self {
            answers: Mutex::new(HashMap::new()),
            heard: Condvar::new(),
        }
    }
}

impl<T> Awaited<T> {
    /// Notes that the answer to `id` is waited for, before the request is written.
    fn expect(&self, id: &str) {
        lock(&self.answers).insert(id.to_owned(), None);
    }

    /// Forgets a request that could not be written.
    fn forget(&self, id: &str) {
        lock(&self.answers).remove(id);
    }

    /// Keeps the answer to `id` for its waiter. Answers whether anyone waits for it: one nobody
    /// waits for is dropped.
    fn answer(&self, id: &str, answer: T) -> bool {
        let mut answers = lock(&self.answers);
        let Some(slot) = answers.get_mut(id) else {
            return false;
        };
        *slot = Some(answer);
        drop(answers);
        self.heard.notify_all();
        true
    }

    /// [`Self::answer`], for an answer a session's Claude Code gave, noting one nobody waits for.
    fn answer_for(&self, session: &str, id: &str, answer: T) {
        if !self.answer(id, answer) {
            tracing::debug!(%session, %id, "an answer nobody waits for, dropped");
        }
    }

    /// Waits up to `patience` for the answers to `ids`, and takes each out, so none is left
    /// behind: nothing for one that did not come, which is no longer waited for.
    fn take(&self, ids: &[String], patience: Duration) -> Vec<Option<T>> {
        let deadline = Instant::now() + patience;
        let mut answers = lock(&self.answers);
        while !ids
            .iter()
            .all(|id| answers.get(id).is_some_and(Option::is_some))
        {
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
        ids.iter().map(|id| answers.remove(id).flatten()).collect()
    }

    /// How many answers it holds or waits for.
    #[cfg(test)]
    fn held(&self) -> usize {
        lock(&self.answers).len()
    }
}

/// The answers to requests that no reply hears: whether each reload of plugins was held
/// (ADR 0053), what a Claude Code said it loaded, that it reloaded its skills (ADR 0079), and how
/// full a reply's context window is once it has ended (ADR 0044).
#[derive(Default)]
struct Awaiting {
    reloads: Awaited<bool>,
    loads: Awaited<Option<Loaded>>,
    skill_reloads: Awaited<()>,
    contexts: Awaited<Option<ContextWindow>>,
    /// Whether each Stop of a piece of background work was refused, and why.
    stops: Awaited<Option<String>>,
}

impl Awaiting {
    /// Waits up to `patience` for the answers to the reloads `ids`, and says whether any was held
    /// or did not come.
    fn any_held(&self, ids: &[String], patience: Duration) -> bool {
        self.reloads
            .take(ids, patience)
            .into_iter()
            .any(|held| held.unwrap_or(true))
    }
}

/// What every reader of a Claude Code's output shares with the driver: the usage limits it hears,
/// the answers it hands over, and how large a frame it reads.
struct Reading {
    usage: Arc<Usage>,
    awaiting: Arc<Awaiting>,
    frame_limit: usize,
    frame_backlog: usize,
}

/// What reads one Claude Code's output, on a thread of its own: each frame goes to what is kept
/// for every session at once, or to the turns.
struct Reader {
    session: String,
    frame_limit: usize,
    frame_backlog: usize,
    /// When it last heard from Claude Code.
    heard: Arc<Mutex<Instant>>,
    at_once: Hearing,
    sorting: Sorting,
    /// The background work to end with the output.
    ending: Option<Arc<Background>>,
    /// Why it stopped before the output ended: a frame too large to read, or a turn too far behind.
    unreadable: Arc<Mutex<Option<String>>>,
}

impl Reader {
    /// Reads until the output ends, or a frame is too large to read.
    fn read(mut self, output: impl io::Read) {
        let (session, frame_limit) = (self.session.clone(), self.frame_limit);
        for line in BoundedLines::new(output, frame_limit) {
            let line = match line {
                Ok(Line::Text(line)) => line,
                // Reading on would hold the rest of the conversation up, so it stops here: its
                // Claude Code ends, and the reply says why.
                Ok(Line::TooLong { bytes }) => {
                    let why = format!(
                        "Claude Code sent a frame of {bytes} bytes, larger than {frame_limit} bytes"
                    );
                    tracing::error!(%session, bytes, "a frame from Claude Code too large to read");
                    *lock(&self.unreadable) = Some(why);
                    break;
                }
                Err(_) => break,
            };
            *lock(&self.heard) = Instant::now();
            match protocol::parse(&line) {
                Some(frame) => {
                    tracing::debug!(%session, frame = kind_of(&frame), "a frame from Claude Code");
                    if self.at_once.heard(&frame) {
                        continue;
                    }
                    match self.sorting.sort(frame) {
                        Sorted::On => {}
                        Sorted::Gone => return,
                        // As with a frame too large, its Claude Code ends, and the reply says why.
                        Sorted::Behind => {
                            let backlog = self.frame_backlog;
                            tracing::error!(%session, backlog, "a turn fell too far behind its Claude Code");
                            *lock(&self.unreadable) = Some(format!(
                                "the reply fell {backlog} frames behind what Claude Code sent"
                            ));
                            break;
                        }
                    }
                }
                None if line.trim().is_empty() => {}
                None => {
                    tracing::debug!(%session, "a line from Claude Code that is not a frame");
                }
            }
        }
        if let Some(background) = self.ending {
            background.ended();
        }
        self.sorting.ended();
    }
}

/// One running Claude Code, for one session.
struct Live {
    input: Input,
    events: Mutex<Taking<Event>>,
    sender: Sending<Event>,
    process: Mutex<Option<Child>>,
    /// How many stopped replies have not sent their result yet: their late frames come first.
    owed: AtomicUsize,
    /// The conversation it carries on, and whether the session remembers it already.
    conversation: Mutex<String>,
    /// The model and effort it was started with, and the folders it has: others need another
    /// Claude Code (ADR 0041, ADR 0078).
    choices: Mutex<Choices>,
    remembered: AtomicBool,
    /// How many of the person's messages were sent whose turn has not ended (ADR 0077).
    asked: Arc<AtomicUsize>,
    /// When Claude Code last wrote, or a reply last ended.
    heard: Arc<Mutex<Instant>>,
    /// How many replies are using it, which keeps it however long they take: a turn it started
    /// by itself, and the reply to a message sent meanwhile (ADR 0077).
    busy: AtomicUsize,
    /// The turns it started by itself whose reply has not begun (ADR 0077).
    unclaimed: Unclaimed,
    modes: Arc<Modes>,
    /// Whether it was started so that Bypass permissions can be chosen in it (ADR 0044).
    bypass_launched: bool,
    /// Its background work, for a Claude Code that runs for a session (ADR 0077).
    background: Option<Arc<Background>>,
    /// The folder it was started in, whose memory files and skills it loaded (ADR 0079).
    folder: PathBuf,
    /// Whether it is still the session's.
    current: Current,
    /// Why its reader stopped before Claude Code ended, when a frame was too large to read.
    unreadable: Arc<Mutex<Option<String>>>,
}

impl Live {
    /// Ends what it runs in the background as it is ended, and tells nothing more it says about
    /// the session: it is no longer the session's.
    fn retire(&self) {
        self.current.store(false, Ordering::Release);
        if let Some(background) = &self.background {
            background.ended();
        }
    }
}

/// What a session's reader hears at once, whether or not a reply runs.
struct Hearing {
    session: String,
    catalog: Option<Arc<Mutex<Catalog>>>,
    usage: Arc<Usage>,
    listening: Option<Listening>,
    modes: Arc<Modes>,
    awaiting: Arc<Awaiting>,
    background: Option<Arc<Background>>,
    current: Current,
}

/// Whether a response answers a request someone waits for, which the reader hands over by its id.
fn awaited(id: &str) -> bool {
    [
        RELOAD_REQUEST,
        CONTEXT_REQUEST,
        LOADED_REQUEST,
        SKILLS_REQUEST,
        STOP_REQUEST,
    ]
    .iter()
    .any(|kind| id.starts_with(kind))
}

impl Hearing {
    /// Hands the answer to a request someone waits for over to its waiter, by its id.
    fn hand_over(&self, id: &str, error: Option<&str>, answer: &serde_json::Value) {
        let (session, awaiting) = (&self.session, &self.awaiting);
        if id.starts_with(RELOAD_REQUEST) {
            // A reload that was applied brings the commands the plugins have now (ADR 0053); one
            // that was held, or refused by an older Claude Code, leaves them.
            let held = error.is_some() || answer["held"] == true;
            if !held && let Some(catalog) = &self.catalog {
                lock(catalog).absorb_initialize(answer);
            }
            awaiting.reloads.answer_for(session, id, held);
        } else if id.starts_with(CONTEXT_REQUEST) {
            // How full the context window is, for the reply that asked: the reply's own events go
            // on in their order meanwhile (ADR 0044).
            let window = context::window_in(error, answer);
            awaiting.contexts.answer_for(session, id, window);
        } else if id.starts_with(LOADED_REQUEST) {
            // What it loaded, for the Claude Code page (ADR 0079).
            let loaded = context::loaded_in(error, answer);
            awaiting.loads.answer_for(session, id, loaded);
        } else if id.starts_with(SKILLS_REQUEST) {
            // Its skills, reloaded after a change to their overrides (ADR 0079): the
            // `commands_changed` that follows brings the slash commands.
            if let Some(error) = error {
                tracing::warn!(%session, %error, "Claude Code did not reload its skills");
            }
            awaiting.skill_reloads.answer_for(session, id, ());
        } else if id.starts_with(STOP_REQUEST) {
            // Whether it took the person's Stop: what becomes of the task shows in the frames that
            // follow (ADR 0077).
            awaiting
                .stops
                .answer_for(session, id, error.map(str::to_owned));
        }
    }

    /// Takes in what Claude Code says that is kept for every session, at once: what it can do
    /// (ADR 0042), the usage limits (ADR 0043), what becomes of a permission mode (ADR 0044) and a
    /// name for the session (ADR 0050). Answers whether the frame is done with; any other goes on
    /// to the reply.
    fn heard(&self, frame: &Frame) -> bool {
        let tell = |change| {
            if self.current.load(Ordering::Acquire) {
                tell(self.listening.as_ref(), &self.session, change);
            }
        };
        match frame {
            Frame::Response { id, error, answer } if id.starts_with(USAGE_REQUEST) => {
                // Another error says nothing of the limits: they are asked for again later.
                if let Some(limits) = usage::limits_in(error.as_deref(), answer) {
                    self.usage.answer(limits);
                } else {
                    tracing::warn!(
                        error = error.as_deref().unwrap_or_default(),
                        "Claude Code could not say the usage limits this time"
                    );
                }
                false
            }
            Frame::Response { id, error, .. } if id.starts_with(MODE_REQUEST) => {
                tell(self.modes.answered(id, error.as_deref()));
                true
            }
            Frame::Response { id, error, answer } if awaited(id) => {
                self.hand_over(id, error.as_deref(), answer);
                true
            }
            // One a Claude Code could not give changes nothing.
            Frame::Response { id, error, answer } if id.starts_with(TITLE_REQUEST) => {
                // The error may quote the person's message. Only log the kind of failure.
                match (error, answer.get("title")) {
                    (Some(_), _) => tracing::warn!("Claude Code rejected the session name request"),
                    (None, Some(serde_json::Value::Null)) => {
                        tracing::warn!("Claude Code returned a null session name");
                    }
                    (None, Some(serde_json::Value::String(title))) if title.trim().is_empty() => {
                        tracing::warn!("Claude Code returned an empty session name");
                    }
                    (None, Some(serde_json::Value::String(title))) => {
                        tell(Some(SessionChange::Named(title.trim().to_owned())));
                    }
                    _ => tracing::warn!("Claude Code returned no valid session name"),
                }
                true
            }
            Frame::Status { permission_mode } => {
                if let Some(name) = permission_mode {
                    tell(self.modes.reported(name));
                }
                true
            }
            // The turns hear when a task starts and ends too, and finished work handed to Claude
            // inside a reply (ADR 0077).
            Frame::TaskStarted { .. }
            | Frame::TaskUpdated { .. }
            | Frame::TaskNotification { .. }
            | Frame::BackgroundTasksChanged { .. }
            | Frame::NotificationReplayed => {
                if let Some(background) = &self.background {
                    background.hear(frame);
                }
                matches!(frame, Frame::BackgroundTasksChanged { .. })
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
        listening: Option<Listening>,
        reading: Reading,
    ) -> Self {
        let Reading {
            usage,
            awaiting,
            frame_limit,
            frame_backlog,
        } = reading;
        let unreadable = Arc::new(Mutex::new(None));
        let found_unreadable = Arc::clone(&unreadable);
        let conversation = &start.conversation;
        let (sender, events) = queue(frame_backlog);
        let session = session_id.to_owned();
        let output = connection.output;
        let input: Input = Arc::new(Mutex::new(connection.input));
        let heard = Arc::new(Mutex::new(Instant::now()));
        let hearing = Arc::clone(&heard);
        let modes = Arc::new(Modes {
            applied: Mutex::new(start.permission_mode),
            wanted: Mutex::new(start.permission_mode),
            asked: Mutex::new(HashMap::new()),
        });
        let asked = Arc::new(AtomicUsize::new(0));
        let unclaimed: Unclaimed = Arc::new(Mutex::new(HashMap::new()));
        let current: Current = Arc::new(AtomicBool::new(true));
        let background = listening
            .as_ref()
            .map(|listening| Arc::new(Background::begin(&session, Arc::clone(listening))));
        let sorting = Sorting {
            turns: Turns {
                asked: Arc::clone(&asked),
                its_own_running: false,
            },
            its_own: ItsOwnTurns {
                session: session.clone(),
                listening: listening.clone(),
                current: Arc::clone(&current),
                unclaimed: Arc::clone(&unclaimed),
                running: None,
                backlog: frame_backlog,
            },
            background: background.clone(),
            reply: sender.clone(),
            input: Arc::clone(&input),
        };
        let at_once = Hearing {
            session: session.clone(),
            catalog,
            usage,
            listening,
            modes: Arc::clone(&modes),
            awaiting,
            background: background.clone(),
            current: Arc::clone(&current),
        };
        let reader = Reader {
            session,
            frame_limit,
            frame_backlog,
            heard: hearing,
            at_once,
            sorting,
            ending: background.clone(),
            unreadable: found_unreadable,
        };
        thread::spawn(move || reader.read(output));
        Self {
            input,
            events: Mutex::new(events),
            sender,
            process: Mutex::new(connection.process),
            owed: AtomicUsize::new(0),
            conversation: Mutex::new(match conversation {
                Conversation::New(id)
                | Conversation::Resume(id)
                | Conversation::ResumeAt { id, .. }
                | Conversation::Copy { id, .. } => id.clone(),
                // A side question's copy is never the session's (ADR 0075).
                Conversation::Listing | Conversation::Fork { .. } => String::new(),
            }),
            // One resumed at an entry is remembered as it is once Claude has answered there: until
            // then the session resumes at that entry (ADR 0071).
            remembered: AtomicBool::new(matches!(conversation, Conversation::Resume(_))),
            choices: Mutex::new(Choices {
                model: start.model.clone(),
                effort: start.effort,
                added_folders: start.added_folders.clone(),
            }),
            asked,
            heard,
            busy: AtomicUsize::new(0),
            unclaimed,
            modes,
            bypass_launched: start.allow_bypass,
            background,
            folder: start.folder.clone(),
            current,
            unreadable,
        }
    }

    /// Why its reply cannot go on now that it has ended: a frame too large to read, or its end.
    fn ended_problem(&self) -> Problem {
        match lock(&self.unreadable).clone() {
            Some(why) => Problem::NotUnderstood(why),
            None => Problem::Stopped("Claude Code ended before the reply did".into()),
        }
    }

    /// Whether it can apply a permission mode: Bypass permissions only when it was started so.
    fn can_apply(&self, mode: PermissionMode) -> bool {
        mode != PermissionMode::BypassPermissions || self.bypass_launched
    }

    /// Whether it can answer a message with these choices and permission mode: others need another
    /// Claude Code (ADR 0041, ADR 0044).
    fn answers_with(&self, choices: &Choices, mode: PermissionMode) -> bool {
        *lock(&self.choices) == *choices && self.can_apply(mode)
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

    /// As [`Self::wait_for_answer`], but gives up as soon as `stopped` says so: it looks every
    /// [`STALL_LOOK`].
    fn wait_for_answer_unless(
        &self,
        id: &str,
        patience: Duration,
        stopped: &dyn Fn() -> bool,
    ) -> bool {
        let deadline = Instant::now() + patience;
        let events = lock(&self.events);
        loop {
            if stopped() {
                return false;
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            match events.recv_timeout(left.min(STALL_LOOK)) {
                Ok(Event::Frame(Frame::Response { id: answered, .. })) if answered == id => {
                    return true;
                }
                Ok(Event::Ended) | Err(RecvTimeoutError::Disconnected) => return false,
                Ok(_) | Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }

    /// Whether a reply is using it.
    fn busy(&self) -> bool {
        self.busy.load(Ordering::Acquire) > 0
    }

    /// Marks it as used by one more reply, until that reply's [`Busy`] goes.
    fn take_up(&self) {
        self.busy.fetch_add(1, Ordering::AcqRel);
    }

    /// How many pieces of background work it runs (ADR 0077).
    fn live_tasks(&self) -> usize {
        self.background
            .as_ref()
            .map_or(0, |background| background.live())
    }

    /// Whether it has nothing to do: no reply uses it, and no background work runs in it, which
    /// ending it would stop (ADR 0077).
    fn idle(&self) -> bool {
        !self.busy() && self.live_tasks() == 0
    }

    /// Whether it has had nothing to do for `idle`.
    fn idle_for(&self, idle: Duration) -> bool {
        self.idle() && lock(&self.heard).elapsed() >= idle
    }

    /// Sends the person's message. Its turn is counted first, so the reader knows its frames.
    fn send_message(&self, text: &str) -> io::Result<()> {
        self.asked.fetch_add(1, Ordering::AcqRel);
        self.write(&protocol::user_message(text)).inspect_err(|_| {
            self.asked.fetch_sub(1, Ordering::AcqRel);
        })
    }

    fn write(&self, frame: &str) -> io::Result<()> {
        write_to(&self.input, frame)
    }
}

/// Claude Code's input, which the reader also writes to, to answer a request no reply hears.
type Input = Arc<Mutex<Box<dyn Write + Send>>>;

fn write_to(input: &Input, frame: &str) -> io::Result<()> {
    let mut input = lock(input);
    input.write_all(frame.as_bytes())?;
    input.write_all(b"\n")?;
    input.flush()
}

/// The answer to a request no one shows the person, saying why.
fn unheard(id: &str, request: &Request, why: &str) -> String {
    match request {
        Request::CanUseTool(_) => protocol::deny(id, why, false),
        Request::Other(subtype) => protocol::not_served(id, subtype),
    }
}

impl Drop for Live {
    /// Closes Claude Code's input, which ends it, and ends it if it has not ended soon after.
    fn drop(&mut self) {
        // A write blocked on a Claude Code that reads nothing holds the input: then it is ended
        // without waiting for the lock, which its end lets go.
        match self.input.try_lock() {
            Ok(mut input) => *input = Box::new(io::sink()),
            Err(TryLockError::Poisoned(poisoned)) => *poisoned.into_inner() = Box::new(io::sink()),
            Err(TryLockError::WouldBlock) => {
                if let Some(mut child) = lock(&self.process).take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                return;
            }
        }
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

/// When the idle sweeper's last finished look began, so a test can wait for a look that began
/// after a Claude Code had been idle long enough, instead of sleeping and hoping one ran.
#[derive(Default)]
struct Sweeps {
    last_began: Mutex<Option<Instant>>,
    finished: Condvar,
}

/// Ends each Claude Code that has been idle for `idle`, until the driver is gone.
fn end_when_idle(running: &Weak<Running>, idle: Duration, sweeps: &Sweeps) {
    let look = (idle / 4).clamp(Duration::from_millis(5), IDLE_LOOK);
    loop {
        thread::sleep(look);
        let Some(running) = running.upgrade() else {
            return;
        };
        let began = Instant::now();
        // Taken out and retired under the lock, so that no Claude Code started after hears it,
        // and ended after it: ending waits for the process.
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
                .inspect(|live| live.retire())
                .collect()
        };
        drop(ended);
        *lock(&sweeps.last_began) = Some(began);
        sweeps.finished.notify_all();
    }
}

/// Answers messages through the person's own Claude Code, one per session.
pub struct ClaudeDriver {
    launcher: Arc<dyn Launcher>,
    live: Arc<Running>,
    requests: AtomicU64,
    /// What Claude Code last said it can do in each folder it ran in (ADR 0042): a project's own
    /// commands, skills and plugins are its own.
    catalogs: Mutex<HashMap<PathBuf, Arc<Mutex<Catalog>>>>,
    /// The folders a Claude Code was started in only to list its commands and models, which is done
    /// once for each folder in each start of Arden Code: one that lists nothing is not asked again
    /// and again.
    listing: Mutex<HashSet<PathBuf>>,
    /// The usage limits Claude Code last reported (ADR 0043).
    usage: Arc<Usage>,
    /// The least time between two requests for them.
    usage_floor: Duration,
    /// How long a reply's Claude Code has to report its context window once the reply has ended.
    context_patience: Duration,
    /// How long the person's Stop of a piece of background work waits for Claude Code to take it.
    stop_patience: Duration,
    /// [`FRAME_LIMIT`], smaller in tests.
    frame_limit: usize,
    /// [`FRAME_BACKLOG`], smaller in tests.
    frame_backlog: usize,
    /// Who hears what Claude Code says about its session outside its replies (ADR 0044).
    listening: Listening,
    /// Whether Settings allows Bypass permissions, so that each Claude Code is started so that it
    /// can be chosen in it (ADR 0044).
    bypass_allowed: AtomicBool,
    /// The answers to requests to reload plugins (ADR 0053).
    awaiting: Arc<Awaiting>,
    /// How long a side question's Claude Code may say nothing (ADR 0075).
    side_silence: Duration,
    /// How long Claude Code has to answer a request to rewind the files.
    rewind_patience: Duration,
    /// [`STALL_SILENCE`], shorter in tests.
    stall_silence: Duration,
    /// When the idle sweeper last looked.
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "only the tests wait on the idle sweeper")
    )]
    sweeps: Arc<Sweeps>,
}

/// Marks a session's Claude Code as used by a reply until the reply ends.
struct Busy<'a>(&'a Live);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        *lock(&self.0.heard) = Instant::now();
        self.0.busy.fetch_sub(1, Ordering::AcqRel);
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
        let sweeps = Arc::new(Sweeps::default());
        let sweeper = Arc::clone(&sweeps);
        thread::spawn(move || end_when_idle(&running, idle, &sweeper));
        Self {
            launcher,
            live,
            requests: AtomicU64::new(0),
            catalogs: Mutex::new(HashMap::new()),
            listing: Mutex::new(HashSet::new()),
            usage: Arc::new(Usage::default()),
            usage_floor: USAGE_FLOOR,
            context_patience: CONTEXT_PATIENCE,
            stop_patience: STOP_PATIENCE,
            frame_limit: FRAME_LIMIT,
            frame_backlog: FRAME_BACKLOG,
            listening: Arc::new(Mutex::new(None)),
            bypass_allowed: AtomicBool::new(false),
            awaiting: Arc::new(Awaiting::default()),
            side_silence: SIDE_SILENCE,
            rewind_patience: REWIND_PATIENCE,
            stall_silence: STALL_SILENCE,
            sweeps,
        }
    }

    /// Waits, five seconds at most, for the idle sweeper to finish a look that began at `instant`
    /// or later, and says whether one did. For tests: once it returns true, every Claude Code that
    /// was idle long enough by `instant` has been ended, and every other one was looked at and kept.
    #[cfg(test)]
    pub(crate) fn idle_sweep_since(&self, instant: Instant) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut last = lock(&self.sweeps.last_began);
        loop {
            if last.is_some_and(|began| began >= instant) {
                return true;
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            last = self
                .sweeps
                .finished
                .wait_timeout(last, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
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

    /// The driver, with another wait for Claude Code to take the person's Stop of a piece of
    /// background work.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_stop_patience(mut self, patience: Duration) -> Self {
        self.stop_patience = patience;
        self
    }

    /// A driver that reads frames of at most `limit` bytes.
    #[cfg(test)]
    pub(crate) fn with_frame_limit(mut self, limit: usize) -> Self {
        self.frame_limit = limit;
        self
    }

    /// A driver whose replies may fall at most `backlog` frames behind their Claude Code.
    #[cfg(test)]
    pub(crate) fn with_frame_backlog(mut self, backlog: usize) -> Self {
        self.frame_backlog = backlog;
        self
    }

    /// Why the reader of the session's Claude Code stopped before its output ended, if it did.
    #[cfg(test)]
    pub(crate) fn unreadable(&self, session_id: &str) -> Option<String> {
        lock(&self.live)
            .get(session_id)
            .and_then(|live| lock(&live.unreadable).clone())
    }

    /// The driver, with another time Claude Code has to answer a request to rewind the files.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_rewind_patience(mut self, patience: Duration) -> Self {
        self.rewind_patience = patience;
        self
    }

    /// The driver, with another time a side question's Claude Code may say nothing.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_side_silence(mut self, silence: Duration) -> Self {
        self.side_silence = silence;
        self
    }

    /// The driver, with a reply taken for stalled after `silence` instead of [`STALL_SILENCE`].
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_stall_silence(mut self, silence: Duration) -> Self {
        self.stall_silence = silence;
        self
    }

    /// Where the commands and models heard in `folder` are kept.
    fn catalog_of(&self, folder: &Path) -> Arc<Mutex<Catalog>> {
        Arc::clone(
            lock(&self.catalogs)
                .entry(folder.to_path_buf())
                .or_default(),
        )
    }

    /// The slash commands and models a Claude Code in `folder` last said it has: nothing until one
    /// has been heard there.
    #[must_use]
    pub fn catalog_in(&self, folder: &Path) -> Catalog {
        lock(&self.catalogs)
            .get(folder)
            .map(|catalog| lock(catalog).clone())
            .unwrap_or_default()
    }

    /// Hears Claude Code's commands and models in `folder` when no Claude Code has said them there
    /// yet, and does nothing when they are known, or this was done before for the folder (ADR
    /// 0042). Blocks while it listens, so the app calls it on a thread of its own.
    pub fn ensure_catalog(&self, folder: &Path) {
        self.ensure_catalog_with(folder, LIST_SETTLE);
    }

    /// [`Self::ensure_catalog`], with the time without news after which the lists are complete.
    pub fn ensure_catalog_with(&self, folder: &Path, settle: Duration) {
        if !self.catalog_in(folder).is_empty() || !lock(&self.listing).insert(folder.to_path_buf())
        {
            return;
        }
        self.warm_with(folder, settle);
    }

    /// Starts a Claude Code in a folder only to hear its commands and models, with no message and
    /// so no call to the model, and lets it go once it has been quiet for `settle`.
    pub fn warm_with(&self, folder: &Path, settle: Duration) -> Catalog {
        let started = Instant::now();
        let Some(live) = self.listen(folder, true) else {
            return self.catalog_in(folder);
        };
        // More of the commands arrive as plugins load: wait until it has been quiet for a while.
        while started.elapsed() < LIST_LIMIT && lock(&live.heard).elapsed() < settle {
            thread::sleep(Duration::from_millis(25));
        }
        drop(live);
        self.catalog_in(folder)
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
            hears_lists.then(|| self.catalog_of(folder)),
            None,
            self.reading(),
        );
        let id = self.next_request();
        live.write(&protocol::initialize(&id)).ok()?;
        live.wait_for_answer(&id, HANDSHAKE_PATIENCE)
            .then_some(live)
    }

    /// What Claude Code loads in `folder`: its memory files and skills, with their tokens
    /// (ADR 0079). A session's Claude Code running there is asked, one with nothing to do first;
    /// with none, one is started there with no conversation and no message, so no call to the
    /// model, asked, and ended, as the listing is (ADR 0042). Nothing when it cannot start or does
    /// not say. Blocks while it asks, so the app calls it on a thread of its own.
    pub fn loaded(&self, folder: &Path) -> Option<Loaded> {
        let running = lock(&self.live)
            .values()
            .filter(|live| live.folder == folder)
            .min_by_key(|live| live.busy())
            .map(Arc::clone);
        let started;
        let live: &Live = if let Some(live) = &running {
            live
        } else {
            started = self.listen(folder, false)?;
            &started
        };
        let id = format!(
            "{LOADED_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        );
        self.awaiting.loads.expect(&id);
        if live.write(&protocol::get_context_usage(&id)).is_err() {
            self.awaiting.loads.forget(&id);
            return None;
        }
        self.awaiting
            .loads
            .take(&[id], LOADED_PATIENCE)
            .into_iter()
            .next()
            .flatten()
            .flatten()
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
        if let Err(error) = live.write(&protocol::set_permission_mode(&id, mode.claude_name())) {
            // Nothing waits for an answer to it, and the next ask for the mode asks again (#292).
            tracing::warn!(%error, "the permission mode could not be asked of Claude Code");
            lock(&live.modes.asked).remove(&id);
            let applied = *lock(&live.modes.applied);
            *lock(&live.modes.wanted) = applied;
        }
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
            .find(|live| !live.busy())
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
        let asked = self.ask_each(
            &running,
            RELOAD_REQUEST,
            protocol::reload_plugins,
            &self.awaiting.reloads,
        );
        let waiting =
            asked.len() < running.len() || self.awaiting.any_held(&asked, RELOAD_PATIENCE);
        Reloaded { waiting }
    }

    /// Asks each Claude Code running in `folder` to reload its skills, after a change to their
    /// overrides (ADR 0079), and waits a while for their answers. Claude Code applies the change
    /// by itself too; this makes sure. Blocks while it waits, so the app calls it on a thread of
    /// its own.
    pub fn reload_skills(&self, folder: &Path) {
        let running: Vec<Arc<Live>> = lock(&self.live)
            .values()
            .filter(|live| live.folder == folder)
            .map(Arc::clone)
            .collect();
        let asked = self.ask_each(
            &running,
            SKILLS_REQUEST,
            protocol::reload_skills,
            &self.awaiting.skill_reloads,
        );
        self.awaiting.skill_reloads.take(&asked, SKILLS_PATIENCE);
    }

    /// Writes the request `request` makes to each of `running`, with an id of its own that starts
    /// with `prefix`, whose answer `awaited` expects: the ids of those it reached.
    fn ask_each<T>(
        &self,
        running: &[Arc<Live>],
        prefix: &str,
        request: fn(&str) -> String,
        awaited: &Awaited<T>,
    ) -> Vec<String> {
        running
            .iter()
            .filter_map(|live| {
                let id = format!(
                    "{prefix}{}",
                    self.requests.fetch_add(1, Ordering::Relaxed) + 1
                );
                awaited.expect(&id);
                if live.write(&request(&id)).is_ok() {
                    Some(id)
                } else {
                    awaited.forget(&id);
                    None
                }
            })
            .collect()
    }

    /// What a new reader shares with the driver.
    fn reading(&self) -> Reading {
        Reading {
            usage: Arc::clone(&self.usage),
            awaiting: Arc::clone(&self.awaiting),
            frame_limit: self.frame_limit,
            frame_backlog: self.frame_backlog,
        }
    }

    /// A new id for a request for the usage limits, which the reader knows by its start.
    fn next_usage_request(&self) -> String {
        format!(
            "{USAGE_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        )
    }

    fn ask_for_name(&self, live: &Live, prompt: &str) {
        let id = format!(
            "{TITLE_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        );
        if live
            .write(&protocol::generate_session_title(&id, prompt))
            .is_err()
        {
            tracing::warn!("Could not send Claude Code the request for a session name");
        }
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
    /// gives no figure, or none in time, changes nothing. The reader hands the answer over by its
    /// request id, so the reply's own events stay in their order, for whoever reads them next.
    fn report_context(&self, live: &Live, turn_id: &str, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
        let id = self.next_context_request();
        let contexts = &self.awaiting.contexts;
        contexts.expect(&id);
        if live.write(&protocol::get_context_usage(&id)).is_err() {
            contexts.forget(&id);
            return;
        }
        // Nothing when it did not come in time, or gave no figure.
        let answer = contexts.take(std::slice::from_ref(&id), self.context_patience);
        if let Some(context_window) = answer.into_iter().flatten().flatten().next() {
            emit(TurnEvent::ContextWindowChanged {
                turn_id: turn_id.to_owned(),
                context_window,
            });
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
        (saved, resume_at, copied): (Option<&str>, Option<&str>, bool),
        choices: Choices,
        mode: PermissionMode,
    ) -> Result<(Arc<Live>, bool), Problem> {
        let running = lock(&self.live).get(session_id).map(Arc::clone);
        if let Some(live) = running {
            if live.answers_with(&choices, mode) {
                live.take_up();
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
            // A copied session carries on in a copy of the conversation, under an id of its own,
            // until Claude has answered there (ADR 0076).
            _ if copied => Conversation::Copy {
                from: saved.to_owned(),
                entry: resume_at.map(str::to_owned),
                id: uuid::Uuid::new_v4().to_string(),
            },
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
            Some(self.catalog_of(&start.folder)),
            Some(Arc::clone(&self.listening)),
            self.reading(),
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
        live.take_up();
        lock(&self.live).insert(session_id.to_owned(), Arc::clone(&live));
        Ok(live)
    }

    /// Forgets the Claude Code of a session, which ends it, and its background work with it. It is
    /// retired under the lock, so that what it says comes before what a Claude Code started after
    /// it says.
    fn forget(&self, session_id: &str) {
        let gone = {
            let mut running = lock(&self.live);
            let gone = running.remove(session_id);
            if let Some(live) = &gone {
                live.retire();
            }
            gone
        };
        drop(gone);
    }

    /// Stops the turn that is running. Its result is still to come, after the frames it had sent:
    /// a reply's is `owed` to the next reply, which reads it first, while a turn Claude Code
    /// started by itself has its own frames (ADR 0077).
    fn interrupt(&self, live: &Live, owed: bool) {
        let _ = live.write(&protocol::interrupt(&self.next_request()));
        if owed {
            live.owed.fetch_add(1, Ordering::AcqRel);
        }
    }

    /// The Claude Code of a session, ready for a message: the late frames of any reply that was
    /// stopped are read first and set aside, up to its result. One that does not finish them is
    /// ended, and another is started.
    fn settled(
        &self,
        session_id: &str,
        folder: &Path,
        carried: (Option<&str>, Option<&str>, bool),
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
                            Request::Other(subtype) => protocol::not_served(&id, &subtype),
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
                            Some(id) => (Some(id.as_str()), None, false),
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
/// denial stops the turn: its result is still to come, `owed` to the next reply as an interrupted
/// one's is. Nothing changes when the answer could not be written (#292).
fn hand_back(
    live: &Live,
    answered: &Pending,
    answer: Answer,
    owed: bool,
) -> io::Result<ApprovalState> {
    let allow_once = || {
        live.write(&protocol::allow(&answered.request_id, &answered.input, &[]))?;
        Ok(ApprovalState::Allowed)
    };
    match answer {
        Answer::Deny => {
            live.write(&protocol::deny(&answered.request_id, DENIED, true))?;
            if owed {
                live.owed.fetch_add(1, Ordering::AcqRel);
            }
            Ok(ApprovalState::Denied)
        }
        Answer::AlwaysAllow if answered.rule.is_some() => {
            let rules: Vec<serde_json::Value> = answered.rule.iter().cloned().collect();
            live.write(&protocol::allow(
                &answered.request_id,
                &answered.input,
                &rules,
            ))?;
            Ok(ApprovalState::AlwaysAllowed)
        }
        Answer::AllowAndAddFolder => {
            if let Item::Approval {
                folder: Some(folder),
                ..
            } = &answered.item
            {
                let added = protocol::add_directory(folder);
                live.write(&protocol::allow(
                    &answered.request_id,
                    &answered.input,
                    &[added],
                ))?;
                // It has the folder now, as the session does, so the next message needs no
                // other Claude Code.
                let mut choices = lock(&live.choices);
                let folder = PathBuf::from(folder);
                if !choices.added_folders.contains(&folder) {
                    choices.added_folders.push(folder);
                }
                Ok(ApprovalState::AllowedAndAddedFolder)
            } else {
                allow_once()
            }
        }
        Answer::Allow | Answer::AlwaysAllow => allow_once(),
    }
}

/// Says on a receipt that an answer could not be written to Claude Code, and logs it.
fn not_delivered(receipt: &Receipt, session_id: &str, error: &io::Error) {
    tracing::warn!(session = %session_id, %error, "the person's answer could not be written to Claude Code, so the request still waits");
    receipt.failed(format!("Claude Code could not be written to: {error}"));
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
    remember: &'a dyn Fn(&str) -> bool,
    /// Whether it is a turn Claude Code started by itself, whose late frames, once stopped, go to
    /// no reply (ADR 0077).
    by_itself: bool,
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
    /// Whether the reply has stalled: Claude Code has said nothing for `silence`, no tool it called
    /// runs, and nothing waits for the person's answer.
    fn stalled(&self, silence: Duration) -> bool {
        self.pending.is_empty()
            && !self.reply.tool_running()
            && lock(&self.live.heard).elapsed() >= silence
    }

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
        self.driver.interrupt(self.live, !self.by_itself);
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
            let item = match question::item(self.turn_id, &id, &permission) {
                Ok(item) => item,
                Err(why) => {
                    let _ = self.live.write(&protocol::deny(&id, why, false));
                    return Next::Continue;
                }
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

    /// Where the request that is `item_id` waits, when it is of the kind `is`.
    fn waiting(&self, item_id: &str, is: fn(&Item) -> bool) -> Option<usize> {
        self.pending
            .iter()
            .position(|waiting| waiting.item.id() == item_id && is(&waiting.item))
    }

    /// The person answers questions: they go back to Claude Code, keyed by each question's text.
    /// Answers that could not be written leave the questions waiting (#292).
    fn on_answers(
        &mut self,
        item_id: &str,
        answers: &[QuestionAnswer],
        receipt: &Receipt,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) -> Next {
        let Some(at) = self.waiting(item_id, |item| matches!(item, Item::Questions { .. })) else {
            return Next::Continue;
        };
        let asked = &self.pending[at];
        let answers = question::to_asked(&asked.item, answers);
        let input = question::answered_input(&asked.input, &answers);
        if let Err(error) = self
            .live
            .write(&protocol::allow(&asked.request_id, &input, &[]))
        {
            not_delivered(receipt, self.session_id, &error);
            return Next::Continue;
        }
        receipt.delivered();
        let answered = self.pending.remove(at);
        let event = self.added(question::with_answers(
            &answered.item,
            answers,
            QuestionState::Answered,
        ));
        self.show(event, emit)
    }

    /// The person answers a plan: starting it sets the mode to work in, and keeping on planning
    /// hands Claude their words without stopping the reply (ADR 0044). An answer that could not be
    /// written leaves the plan waiting, and the mode as it was (#292).
    fn on_plan(
        &mut self,
        item_id: &str,
        answer: PlanAnswer,
        feedback: Option<String>,
        receipt: &Receipt,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) -> Next {
        let Some(at) = self.waiting(item_id, |item| matches!(item, Item::Plan { .. })) else {
            return Next::Continue;
        };
        let given = feedback.filter(|_| answer == PlanAnswer::KeepPlanning);
        let asked = &self.pending[at];
        let (frame, state) =
            plan::answer(&asked.request_id, &asked.input, answer, given.as_deref());
        if let Err(error) = self.live.write(&frame) {
            not_delivered(receipt, self.session_id, &error);
            return Next::Continue;
        }
        receipt.delivered();
        let answered = self.pending.remove(at);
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

    /// The person answers a request. Denying it stops the reply. An answer that could not be
    /// written leaves the request waiting (#292).
    fn on_answer(
        &mut self,
        item_id: &str,
        answer: Answer,
        receipt: &Receipt,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) -> Next {
        let Some(at) = self.waiting(item_id, |item| matches!(item, Item::Approval { .. })) else {
            return Next::Continue;
        };
        let state = match hand_back(self.live, &self.pending[at], answer, !self.by_itself) {
            Ok(state) => state,
            Err(error) => {
                not_delivered(receipt, self.session_id, &error);
                return Next::Continue;
            }
        };
        receipt.delivered();
        let answered = self.pending.remove(at);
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
        // Claude has answered in the conversation: from now on it can be carried on. Until the
        // session has saved it, every answer tries again.
        if matches!(frame, Frame::Result { .. })
            && !self.live.remembered.load(Ordering::Acquire)
            && (self.remember)(&lock(&self.live.conversation))
        {
            self.live.remembered.store(true, Ordering::Release);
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
                let _ = self.live.write(&protocol::not_served(&id, &subtype));
                Next::Continue
            }
            Event::Frame(Frame::Cancel { id }) => self.on_cancel(&id, emit),
            Event::Frame(frame) => self.on_frame(&frame, emit),
            Event::Control { turn, control } if turn == self.turn_id => match control {
                Control::Answer {
                    item_id,
                    answer,
                    receipt,
                } => self.on_answer(&item_id, answer, &receipt, emit),
                Control::Answers {
                    item_id,
                    answers,
                    receipt,
                } => self.on_answers(&item_id, &answers, &receipt, emit),
                Control::Plan {
                    item_id,
                    answer,
                    feedback,
                    receipt,
                } => self.on_plan(&item_id, answer, feedback, &receipt, emit),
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

/// The message a side question's Claude Code is sent: the line that says what it is, the newest of
/// the earlier side questions with their answers, and the question (ADR 0075).
fn side_message(question: &str, earlier: &[AnsweredSideQuestion]) -> String {
    // The newest, as many as fit: at most 20, and at most the budget of text.
    let mut asked: Vec<String> = Vec::new();
    let mut length = 0_usize;
    for answered in earlier.iter().rev().take(EARLIER_SIDE_QUESTIONS) {
        let one = format!(
            "<side-question>{}</side-question>\n<answer>{}</answer>",
            answered.question, answered.answer
        );
        length = length.saturating_add(one.len());
        if length > SIDE_HISTORY_BUDGET {
            break;
        }
        asked.push(one);
    }
    asked.reverse();
    if asked.is_empty() {
        return format!("{SIDE_LINE}\n\n{question}");
    }
    format!(
        "{SIDE_LINE}\n\nEarlier side questions and their answers, oldest first:\n\n{}\n\nThe side question:\n\n{question}",
        asked.join("\n\n")
    )
}

/// The text of a message's blocks, run together.
fn text_of(blocks: &[Block]) -> String {
    blocks
        .iter()
        .filter_map(|block| match block {
            Block::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

/// What a side question's answer has come to, as Claude Code's frames arrive (ADR 0075).
#[derive(Default)]
struct SideAnswer {
    /// The message whose text comes now.
    current: String,
    /// The messages whose text came streamed, so their complete frame adds nothing.
    streamed: HashSet<String>,
    /// Whether any text was passed on yet.
    wrote: bool,
    /// Whether the current message's text has begun.
    begun: bool,
}

/// What one frame of a side question's answer comes to.
enum SideStep {
    /// Nothing to pass on.
    Nothing,
    /// An event to pass on.
    Event(SideAnswerEvent),
    /// The last event: the answer is over.
    Last(SideAnswerEvent),
    /// A frame to write back to Claude Code.
    Reply(String),
}

impl SideAnswer {
    /// Moves on to a message's text: a new message's begins after a blank line.
    fn at(&mut self, message_id: &str) {
        if self.current != message_id {
            message_id.clone_into(&mut self.current);
            self.begun = false;
        }
    }

    /// A piece of the current message's text, after a blank line when it is the first piece of a
    /// message after another's.
    fn piece(&mut self, text: String) -> SideAnswerEvent {
        let text = if self.wrote && !self.begun {
            format!("\n\n{text}")
        } else {
            text
        };
        self.wrote = true;
        self.begun = true;
        SideAnswerEvent::Text { text }
    }

    fn heard(&mut self, frame: Frame) -> SideStep {
        match frame {
            Frame::Stream {
                event: StreamEvent::MessageStart { message_id },
                subagent: false,
            } => {
                self.at(&message_id);
                SideStep::Nothing
            }
            Frame::Stream {
                event: StreamEvent::TextDelta { text, .. },
                subagent: false,
            } => {
                self.streamed.insert(self.current.clone());
                SideStep::Event(self.piece(text))
            }
            Frame::Assistant {
                blocks,
                error: Some(kind),
                subagent: false,
                ..
            } => SideStep::Last(SideAnswerEvent::Failed {
                message: text_of(&blocks),
                code: Some(reply::code_for(&kind)),
            }),
            // A message that did not stream comes whole.
            Frame::Assistant {
                message_id,
                blocks,
                error: None,
                subagent: false,
                ..
            } if !self.streamed.contains(&message_id) => {
                let text = text_of(&blocks);
                if text.is_empty() {
                    return SideStep::Nothing;
                }
                self.at(&message_id);
                SideStep::Event(self.piece(text))
            }
            // Every tool is denied, by the hook first, and by Claude Code's own request if one
            // comes anyway.
            Frame::Request { id, request } => SideStep::Reply(match request {
                Request::CanUseTool(_) => protocol::deny(&id, NO_TOOLS, false),
                Request::Other(subtype) if subtype == "hook_callback" => {
                    protocol::deny_by_hook(&id, NO_TOOLS)
                }
                Request::Other(subtype) => protocol::not_served(&id, &subtype),
            }),
            Frame::Result { is_error, text, .. } => SideStep::Last(if is_error {
                SideAnswerEvent::Failed {
                    message: text.unwrap_or_default(),
                    code: Some(ErrorCode::ClaudeCouldNotAnswer),
                }
            } else {
                SideAnswerEvent::Finished
            }),
            _ => SideStep::Nothing,
        }
    }
}

/// Hands what the person does during a turn to the events it reads, as it happens, until the turn
/// has ended.
fn forward_controls(controls: Receiver<Control>, to: Sending<Event>, turn_id: &str) {
    let turn = turn_id.to_owned();
    thread::spawn(move || {
        while let Ok(control) = controls.recv() {
            let event = Event::Control {
                turn: turn.clone(),
                control,
            };
            if to.send(event).is_err() {
                break;
            }
        }
    });
}

impl ClaudeDriver {
    /// Fails a reply whose Claude Code has stalled, and ends that Claude Code: the next message
    /// starts another, carrying on the agent conversation.
    fn stalled(&self, session_id: &str, turn_id: &str, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
        tracing::warn!(session = %session_id, silence = ?self.stall_silence, "Claude Code said nothing for too long, so the reply failed and it was ended");
        self.forget(session_id);
        fail(
            turn_id,
            &Problem::Stopped("Claude Code stopped answering".into()),
            emit,
        );
    }

    /// Streams a turn the session's Claude Code started by itself, as a reply: its frames, and the
    /// person's answers and stop (ADR 0077). It sends no message and asks for no name.
    fn stream_its_own(
        &self,
        id: &str,
        request: ReplyRequest<'_>,
        emit: &mut dyn FnMut(TurnEvent) -> Flow,
    ) {
        let (session_id, turn_id) = (request.session_id, request.turn_id);
        let live = lock(&self.live).get(session_id).map(Arc::clone);
        let claimed = live
            .as_ref()
            .and_then(|live| lock(&live.unclaimed).remove(id));
        let (Some(live), Some(ItsOwn { events, sender })) = (live, claimed) else {
            fail(
                turn_id,
                &Problem::Stopped("Claude Code ended before the reply did".into()),
                emit,
            );
            return;
        };
        live.take_up();
        let _busy = Busy(&live);
        forward_controls(request.controls, sender, turn_id);
        let mut turn = Answering {
            driver: self,
            live: &live,
            session_id,
            turn_id,
            folder: request.folder,
            reply: Reply::by_itself(turn_id, request.folder),
            pending: Vec::new(),
            remember: request.remember,
            by_itself: true,
        };
        loop {
            // With no one left to send its frames, the reader is gone, as Claude Code is.
            let event = match events.recv_timeout(STALL_LOOK) {
                Ok(event) => event,
                Err(RecvTimeoutError::Timeout) if turn.stalled(self.stall_silence) => {
                    self.stalled(session_id, turn_id, emit);
                    return;
                }
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => Event::Ended,
            };
            match turn.on(event, emit) {
                Next::Continue => {}
                Next::Over => {
                    // It used some of the person's usage limits (ADR 0043).
                    if self.usage.may_ask(self.usage_floor, Duration::ZERO) {
                        let _ = live.write(&protocol::get_usage(&self.next_usage_request()));
                    }
                    return;
                }
                Next::Ended => {
                    self.forget(session_id);
                    fail(turn_id, &live.ended_problem(), emit);
                    return;
                }
            }
        }
    }
}

/// Ends a side question that could not reach Claude, with what to do.
fn side_failed(problem: &Problem, emit: &mut dyn FnMut(SideAnswerEvent) -> Flow) {
    let _ = emit(SideAnswerEvent::Failed {
        message: problem.details(),
        code: Some(problem.code()),
    });
}

impl ClaudeDriver {
    /// Answers a side question in a Claude Code of its own, started with the session's choices on
    /// a copy of its conversation that is never saved, with every tool denied (ADR 0075). It ends
    /// with the answer.
    fn answer_side_question(
        &self,
        request: &SideQuestionRequest<'_>,
        emit: &mut dyn FnMut(SideAnswerEvent) -> Flow,
    ) {
        let start = Start {
            folder: request.folder.to_path_buf(),
            conversation: Conversation::Fork {
                id: request.conversation.to_owned(),
                entry: request.resume_at.map(str::to_owned),
            },
            model: request.choices.model.clone(),
            effort: request.choices.effort,
            permission_mode: request.permission_mode,
            allow_bypass: self.bypass_allowed.load(Ordering::Acquire),
            added_folders: request.choices.added_folders.clone(),
        };
        // A question stopped before it is sent is never sent: not before its Claude Code starts,
        // nor while it starts.
        if (request.stopped)() {
            return;
        }
        let connection = match self.launcher.launch(&start) {
            Ok(connection) => connection,
            Err(error) => return side_failed(&Problem::Launch(error), emit),
        };
        let live = Live::begin(
            connection,
            request.session_id,
            &start,
            None,
            None,
            self.reading(),
        );
        let id = self.next_request();
        let greeted = live
            .write(&protocol::initialize_without_tools(&id, NO_TOOLS_HOOK))
            .is_ok()
            && live.wait_for_answer_unless(&id, HANDSHAKE_PATIENCE, request.stopped);
        if (request.stopped)() {
            return;
        }
        let message = side_message(request.question, request.earlier);
        if !greeted || live.send_message(&message).is_err() {
            return side_failed(
                &Problem::Stopped("Claude Code ended before the side question was asked".into()),
                emit,
            );
        }
        let events = lock(&live.events);
        let mut answer = SideAnswer::default();
        loop {
            if (request.stopped)() {
                return;
            }
            let event = match events.recv_timeout(SIDE_LOOK) {
                Ok(event) => event,
                Err(RecvTimeoutError::Timeout) => {
                    if lock(&live.heard).elapsed() < self.side_silence {
                        continue;
                    }
                    return side_failed(
                        &Problem::Stopped("Claude Code stopped answering the side question".into()),
                        emit,
                    );
                }
                Err(RecvTimeoutError::Disconnected) => Event::Ended,
            };
            let frame = match event {
                Event::Frame(frame) => frame,
                Event::Ended => {
                    return side_failed(
                        &Problem::Stopped("Claude Code ended before it answered".into()),
                        emit,
                    );
                }
                Event::Control { .. } => continue,
            };
            match answer.heard(frame) {
                SideStep::Nothing => {}
                SideStep::Event(event) => {
                    if emit(event) == Flow::Stop {
                        return;
                    }
                }
                SideStep::Last(event) => {
                    let _ = emit(event);
                    return;
                }
                SideStep::Reply(frame) => {
                    let _ = live.write(&frame);
                }
            }
        }
    }
}

impl AgentDriver for ClaudeDriver {
    fn side_question(
        &self,
        request: SideQuestionRequest<'_>,
        emit: &mut dyn FnMut(SideAnswerEvent) -> Flow,
    ) {
        self.answer_side_question(&request, emit);
    }

    fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
        if let Some(id) = request.by_itself {
            self.stream_its_own(id, request, emit);
            return;
        }
        let (session_id, turn_id) = (request.session_id, request.turn_id);
        let settled = self.settled(
            session_id,
            request.folder,
            (request.conversation, request.resume_at, request.copied),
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
        forward_controls(request.controls, live.sender.clone(), turn_id);
        if let Err(error) = live.send_message(request.prompt) {
            self.forget(session_id);
            fail(
                turn_id,
                &Problem::Stopped(format!("Claude Code could not be written to: {error}")),
                emit,
            );
            return;
        }
        let mut needs_name = request.names;
        let mut turn = Answering {
            driver: self,
            live: &live,
            session_id,
            turn_id,
            folder: request.folder,
            reply: Reply::new(turn_id, request.folder),
            pending: Vec::new(),
            remember: request.remember,
            by_itself: false,
        };
        let events = lock(&live.events);
        loop {
            let event = match events.recv_timeout(STALL_LOOK) {
                Ok(event) => event,
                Err(RecvTimeoutError::Timeout) if turn.stalled(self.stall_silence) => {
                    drop(events);
                    self.stalled(session_id, turn_id, emit);
                    return;
                }
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            // Wait for Claude Code to accept the message. A command may finish
            // without a replay, so the result is the last chance to ask (ADR 0116).
            if needs_name
                && matches!(
                    event,
                    Event::Frame(Frame::UserMessage { .. } | Frame::Result { .. })
                )
            {
                needs_name = false;
                self.ask_for_name(&live, request.prompt);
            }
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
                        self.report_context(&live, turn_id, emit);
                    }
                    return;
                }
                Next::Ended => {
                    drop(events);
                    self.forget(session_id);
                    fail(turn_id, &live.ended_problem(), emit);
                    return;
                }
            }
        }
    }

    fn end(&self, session_id: &str) {
        self.forget(session_id);
    }

    /// Asks a session's running Claude Code to apply a permission mode at once. One that would
    /// refuse it, and has nothing to do, is ended: the next message starts one that takes it. One
    /// that runs background work keeps it until then (ADR 0077).
    fn set_permission_mode(&self, session_id: &str, mode: PermissionMode) {
        let running = lock(&self.live).get(session_id).map(Arc::clone);
        let Some(live) = running else { return };
        if live.can_apply(mode) {
            self.ask_for_mode(&live, mode);
        } else if live.idle() {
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

    /// Sends the session's running Claude Code the documented `stop_task` (ADR 0077), and waits for
    /// it to take it. It answers at once, and the task's end comes in the frames that follow.
    fn stop_task(&self, session_id: &str, task_id: &str) -> Result<(), String> {
        let running = lock(&self.live).get(session_id).map(Arc::clone);
        let Some(live) = running else { return Ok(()) };
        let id = format!(
            "{STOP_REQUEST}{}",
            self.requests.fetch_add(1, Ordering::Relaxed) + 1
        );
        let stops = &self.awaiting.stops;
        stops.expect(&id);
        if let Err(error) = live.write(&protocol::stop_task(&id, task_id)) {
            stops.forget(&id);
            tracing::warn!(session = %session_id, %error, "Claude Code could not be asked to stop a task");
            return Err(format!("Claude Code could not be asked: {error}"));
        }
        let answer = stops.take(std::slice::from_ref(&id), self.stop_patience);
        let why = match answer.into_iter().next().flatten() {
            Some(None) => return Ok(()),
            Some(Some(refused)) => refused,
            None => "Claude Code did not answer in time".to_owned(),
        };
        tracing::warn!(session = %session_id, %why, "Claude Code did not stop a task");
        Err(why)
    }

    /// The background work of the session's running Claude Code, which a message with other
    /// choices, or a mode it cannot apply, ends with it (ADR 0077).
    fn live_background_tasks(
        &self,
        session_id: &str,
        next: Option<(&Choices, PermissionMode)>,
    ) -> usize {
        let running = lock(&self.live).get(session_id).map(Arc::clone);
        let Some(live) = running else { return 0 };
        match next {
            Some((choices, mode)) if live.answers_with(choices, mode) => 0,
            _ => live.live_tasks(),
        }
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
            (request.conversation, request.resume_at, request.copied),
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
        let deadline = Instant::now() + self.rewind_patience;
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
                Err(RecvTimeoutError::Timeout) if request.dry_run => {
                    return unreachable(&Problem::NotUnderstood(
                        "Claude Code did not answer the rewind".into(),
                    ));
                }
                Err(RecvTimeoutError::Timeout) => {
                    // It may still be putting the files back, and could finish after the person is
                    // told it did not: it is ended now, before the rewind is done with, so nothing
                    // changes after.
                    drop(events);
                    tracing::warn!(session = %session_id, "Claude Code did not answer the rewind of the files in time, and was ended");
                    self.forget(session_id);
                    return FilesRewind::NotRewindable {
                        refusal: FilesRefusal::Unsettled,
                    };
                }
                Ok(_) => {}
            }
        }
    }
}

#[cfg(test)]
mod hearing_tests {
    use super::*;

    /// What a reader hears at once, telling `heard` what it tells.
    fn hearing(heard: &Arc<Mutex<Vec<SessionChange>>>) -> Hearing {
        let heard = Arc::clone(heard);
        let listener: SessionListener = Arc::new(move |_session: &str, change| {
            lock(&heard).push(change);
        });
        Hearing {
            session: "session-1".to_owned(),
            catalog: None,
            usage: Arc::new(Usage::default()),
            listening: Some(Arc::new(Mutex::new(Some(listener)))),
            modes: Arc::new(Modes {
                applied: Mutex::new(PermissionMode::default()),
                wanted: Mutex::new(PermissionMode::default()),
                asked: Mutex::new(HashMap::new()),
            }),
            awaiting: Arc::new(Awaiting::default()),
            background: None,
            current: Arc::new(AtomicBool::new(true)),
        }
    }

    fn says_it_plans() -> Frame {
        Frame::Status {
            permission_mode: Some("plan".to_owned()),
        }
    }

    #[test]
    fn what_the_sessions_claude_code_says_about_the_session_is_told() {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let hearing = hearing(&heard);

        hearing.heard(&says_it_plans());

        assert_eq!(
            *lock(&heard),
            vec![SessionChange::PermissionMode(PermissionMode::Plan)]
        );
    }

    #[test]
    fn an_answer_nobody_waits_for_is_dropped() {
        let awaited = Awaited::<bool>::default();

        assert!(!awaited.answer("reload-1", true));

        assert_eq!(awaited.held(), 0);
    }

    #[test]
    fn an_answer_that_comes_after_its_waiter_gave_up_is_dropped() {
        let awaited = Awaited::<bool>::default();
        let ids = vec!["reload-1".to_owned()];
        awaited.expect(&ids[0]);

        assert_eq!(awaited.take(&ids, Duration::ZERO), vec![None]);
        assert!(!awaited.answer(&ids[0], true), "too late");

        assert_eq!(awaited.held(), 0);
    }

    #[test]
    fn an_answer_that_is_waited_for_reaches_its_waiter_and_is_not_kept() {
        let awaited = Awaited::<bool>::default();
        let ids = vec!["reload-1".to_owned()];
        awaited.expect(&ids[0]);

        assert!(awaited.answer(&ids[0], true));

        assert_eq!(awaited.take(&ids, Duration::from_secs(5)), vec![Some(true)]);
        assert_eq!(awaited.held(), 0);
    }

    #[test]
    fn what_a_retired_claude_code_says_about_the_session_is_not_told() {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let hearing = hearing(&heard);
        hearing.current.store(false, Ordering::Release);

        hearing.heard(&says_it_plans());

        assert!(lock(&heard).is_empty());
    }
}
