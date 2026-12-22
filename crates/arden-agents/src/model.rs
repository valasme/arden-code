//! What the sidebar and the session view show: projects, sessions, turns and their items.

use arden_core::error::ErrorCode;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::changes::ChangeBody;
use crate::context_window::ContextWindow;

/// Which agent answers in a session. Codex arrives with its driver.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AgentKind {
    /// The built-in demonstration agent.
    Demo,
    /// Claude, through the person's own Claude Code (ADR 0038).
    Claude,
}

/// The model Claude works with in a session: the value Claude Code lists for it, an alias such as
/// `opus`, which means the latest of its family, or a full id such as `claude-opus-4-8` (ADR 0042).
/// No choice leaves it to Claude Code's own setting.
///
/// It is text that is passed to a program as an argument, so it is checked again before that
/// ([`Model::is_safe`]), however it came here.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(transparent)]
pub struct Model(String);

impl Model {
    /// The longest model value that is passed on.
    const LONGEST: usize = 64;

    #[must_use]
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// The text Claude Code takes after `--model`.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether it may be passed to Claude Code: letters, digits and `.`, `-`, `_`, `[` and `]`
    /// only, and not too long. Claude Code's own values, such as `claude-fable-5-1[1m]`, pass.
    #[must_use]
    pub fn is_safe(&self) -> bool {
        !self.0.is_empty()
            && self.0.len() <= Self::LONGEST
            && self
                .0
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '[' | ']'))
    }
}

/// How much Claude thinks before it answers in a session, as Claude Code's `--effort` takes it
/// (ADR 0041). No choice leaves it to Claude Code's own setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Effort {
    Low,
    Medium,
    High,
    ExtraHigh,
    Max,
}

impl Effort {
    /// The word Claude Code takes for it, as in `--effort xhigh`.
    #[must_use]
    pub fn word(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::ExtraHigh => "xhigh",
            Self::Max => "max",
        }
    }
}

/// How freely an agent may act in a session before it asks the person (ADR 0044). A session starts
/// in Manual.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PermissionMode {
    /// Asks before it edits files or runs commands.
    #[default]
    Manual,
    /// Edits files without asking, and asks before commands.
    AcceptEdits,
    /// Explores and plans, and changes nothing until the person approves.
    Plan,
    /// A classifier approves or denies actions instead of asking the person.
    Auto,
    /// Never asks: every action runs.
    BypassPermissions,
}

impl PermissionMode {
    /// The name Claude Code takes for it, as in `--permission-mode acceptEdits`. Manual is Claude
    /// Code's `default`, the name every supported Claude Code takes.
    #[must_use]
    pub fn claude_name(self) -> &'static str {
        match self {
            Self::Manual => "default",
            Self::AcceptEdits => "acceptEdits",
            Self::Plan => "plan",
            Self::Auto => "auto",
            Self::BypassPermissions => "bypassPermissions",
        }
    }

    /// The mode Claude Code names, or none for one Arden Code does not offer, such as `dontAsk`.
    #[must_use]
    pub fn from_claude_name(name: &str) -> Option<Self> {
        match name {
            "default" | "manual" => Some(Self::Manual),
            "acceptEdits" => Some(Self::AcceptEdits),
            "plan" => Some(Self::Plan),
            "auto" => Some(Self::Auto),
            "bypassPermissions" => Some(Self::BypassPermissions),
            _ => None,
        }
    }

    /// The mode a new session takes from the session it follows: the same, except that Bypass
    /// permissions is never passed on (councils Q16).
    #[must_use]
    pub fn inherited(self) -> Self {
        match self {
            Self::BypassPermissions => Self::Manual,
            other => other,
        }
    }
}

/// What a session's agent works with apart from its conversation: its model and its effort, each
/// none for the agent's own setting (ADR 0041), and the added folders it may also work in, those
/// that are there (ADR 0074).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Choices {
    pub model: Option<Model>,
    pub effort: Option<Effort>,
    pub added_folders: Vec<std::path::PathBuf>,
}

/// What a new session starts with: its agent, model, effort and permission mode (ADR 0039, 0041
/// and 0044).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewSession {
    pub agent: AgentKind,
    /// None for the agent's own setting.
    pub model: Option<Model>,
    /// None for the agent's own setting.
    pub effort: Option<Effort>,
    pub permission_mode: PermissionMode,
}

impl From<AgentKind> for NewSession {
    /// A new session with the agent, on its own model and effort, in Manual.
    fn from(agent: AgentKind) -> Self {
        Self {
            agent,
            model: None,
            effort: None,
            permission_mode: PermissionMode::default(),
        }
    }
}

/// What a project is: the Playground, which the app makes for itself, or a folder the person opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProjectKind {
    /// The folder the app makes for itself, for sessions that need no folder of the person's, with
    /// any agent.
    Playground,
    /// A folder the person opened, for example with the `arden-code` command.
    Folder,
}

/// A folder on disk where agents work.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub kind: ProjectKind,
    /// The folder's name.
    pub name: String,
    /// The folder's full path.
    pub path: String,
    /// Whether the person trusts the folder, so Claude may work in it (ADR 0039): Claude Code runs
    /// a project's own hooks, MCP servers and environment. The Playground is always trusted.
    pub trusted: bool,
}

/// How a tool call ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ToolStatus {
    /// The agent is still using the tool.
    Running,
    Done,
    Failed,
    /// The person stopped the reply while the tool was running.
    Stopped,
}

/// What happened to a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeKind {
    Created,
    Modified,
    Deleted,
}

/// A moment in a reply that is not text, shown as a line of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StatusKind {
    /// The agent started working on the message.
    Started,
    /// The person stopped the reply.
    Stopped,
    /// The agent could not find the session's earlier conversation, so the reply starts a new one.
    NewConversation,
}

/// What an agent asks permission to do, in Arden Code's words (ADR 0039).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalAction {
    RunCommand,
    EditFile,
    CreateFile,
    OpenPage,
    SearchWeb,
    /// Any other tool, such as one of an MCP server.
    UseTool,
}

/// Where an approval request stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalState {
    /// The agent waits for the person's answer.
    Waiting,
    Allowed,
    /// Allowed, with the rule the agent suggested, so it is not asked again.
    AlwaysAllowed,
    /// Allowed, with the folder it is about added to the session's folders (ADR 0078).
    AllowedAndAddedFolder,
    /// Refused; the reply stopped with it.
    Denied,
    /// No answer is needed any more: the reply stopped, or the agent gave up on asking.
    Cancelled,
}

/// One choice a question offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub label: String,
    /// What choosing it means, when the agent said.
    pub description: Option<String>,
}

/// Something the agent asks the person to choose (ADR 0039).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    /// A word or two that names the question, such as "Library".
    pub header: String,
    pub question: String,
    pub options: Vec<QuestionOption>,
    /// Whether several options may be chosen.
    pub multi_select: bool,
}

/// The person's answer to one question: the options chosen, or words of their own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QuestionAnswer {
    /// The question's text, which the answer goes back to the agent under.
    pub question: String,
    pub answer: String,
}

/// Where the agent's questions stand.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum QuestionState {
    /// The agent waits for the person's answers.
    Waiting,
    Answered,
    /// No answer is needed any more: the reply stopped, or the agent gave up on asking.
    Cancelled,
}

/// Where a plan the agent asks to start stands (ADR 0044).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlanState {
    /// The agent waits for the person's answer.
    Waiting,
    /// Started in Accept edits.
    StartedAcceptingEdits,
    /// Started in Manual, asking before edits and commands.
    StartedAskingFirst,
    /// The person asked the agent to keep planning, with what should change.
    KeptPlanning,
    /// No answer is needed any more: the reply stopped, or the agent gave up on asking.
    Cancelled,
}

/// One part of an agent's reply.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Item {
    /// What the agent says, in Markdown. It grows while the reply streams.
    #[serde(rename_all = "camelCase")]
    Text { id: String, text: String },
    /// The agent's reasoning. It grows while the reply streams.
    #[serde(rename_all = "camelCase")]
    Thinking { id: String, text: String },
    /// The agent using a tool, such as reading a file or running a command.
    #[serde(rename_all = "camelCase")]
    ToolCall {
        id: String,
        /// The tool's name, such as `read_file`.
        name: String,
        /// What the tool was asked to do, in a line.
        input: String,
        status: ToolStatus,
        /// What the tool answered, once it has.
        output: Option<String>,
    },
    /// A file the agent created, changed or deleted.
    #[serde(rename_all = "camelCase")]
    FileChange {
        id: String,
        /// The file's path, relative to the project.
        path: String,
        change: FileChangeKind,
        added: u32,
        removed: u32,
        /// What the change opens to: the lines of this edit alone, or that they are too many
        /// (ADR 0073). None for a notebook edit, or a file change saved before lines were kept.
        #[serde(default)]
        body: Option<ChangeBody>,
    },
    /// Something that went wrong: reported by the agent, or found by Arden Code, which then gives
    /// the error's code so the person is told what to do.
    #[serde(rename_all = "camelCase")]
    Error {
        id: String,
        /// What the agent said, or Arden Code's details for the logs.
        message: String,
        /// Arden Code's code for the error, when it is one Arden Code knows. Items saved before
        /// codes existed have none.
        #[serde(default)]
        code: Option<ErrorCode>,
    },
    /// A marker between the parts of a reply.
    #[serde(rename_all = "camelCase")]
    Status { id: String, kind: StatusKind },
    /// The agent asks the person to allow or deny an action (ADR 0039).
    #[serde(rename_all = "camelCase")]
    Approval {
        id: String,
        /// The tool call it is about, when it has one.
        tool_call_id: Option<String>,
        action: ApprovalAction,
        /// The command, the file, the address or the tool, in a line.
        subject: String,
        /// More to decide by: a command's description, the change to a file, a tool's input.
        detail: Option<String>,
        /// The rule the agent suggests remembering, in a line. Always allow is offered with it.
        rule: Option<String>,
        /// The folder outside the session's folders that the request is about, by its full path.
        /// Allow and add folder is offered with it (ADR 0078).
        #[serde(default)]
        folder: Option<String>,
        state: ApprovalState,
    },
    /// The agent asks the person to choose (ADR 0039).
    #[serde(rename_all = "camelCase")]
    Questions {
        id: String,
        /// The tool call that asks them, when it has one.
        tool_call_id: Option<String>,
        questions: Vec<Question>,
        /// The person's answers, once given.
        answers: Vec<QuestionAnswer>,
        state: QuestionState,
    },
    /// The agent has a plan and asks to start it (ADR 0044).
    #[serde(rename_all = "camelCase")]
    Plan {
        id: String,
        /// The tool call that asks, when it has one.
        tool_call_id: Option<String>,
        /// The plan, as Markdown, when the agent sent its text.
        plan: Option<String>,
        /// What the person said should change, when they asked to keep planning.
        feedback: Option<String>,
        state: PlanState,
    },
    /// How the session's folders changed since the last message, said at the start of the reply
    /// that is the first to work with the change (ADR 0074). It is Arden Code's, not the agent's.
    #[serde(rename_all = "camelCase")]
    Folders { id: String, change: FolderChange },
}

/// A change to a session's folders, as the next reply says it (ADR 0074).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FolderChange {
    /// A folder was added, by its full path.
    #[serde(rename_all = "camelCase")]
    Added { folder: String },
    /// An added folder was removed.
    #[serde(rename_all = "camelCase")]
    Removed { folder: String },
    /// The session moved to another project, by its name.
    #[serde(rename_all = "camelCase")]
    Moved { project: String },
    /// An added folder is not there, so the agent works without it this time.
    #[serde(rename_all = "camelCase")]
    NotFound { folder: String },
}

impl Item {
    /// Whether it is an approval request or questions that wait for the person (ADR 0039).
    #[must_use]
    pub fn waits_for_answer(&self) -> bool {
        matches!(
            self,
            Self::Approval {
                state: ApprovalState::Waiting,
                ..
            } | Self::Questions {
                state: QuestionState::Waiting,
                ..
            } | Self::Plan {
                state: PlanState::Waiting,
                ..
            }
        )
    }

    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Text { id, .. }
            | Self::Thinking { id, .. }
            | Self::ToolCall { id, .. }
            | Self::FileChange { id, .. }
            | Self::Error { id, .. }
            | Self::Status { id, .. }
            | Self::Approval { id, .. }
            | Self::Questions { id, .. }
            | Self::Plan { id, .. }
            | Self::Folders { id, .. } => id,
        }
    }
}

/// How far a turn has come.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TurnStatus {
    /// The agent is still replying.
    Running,
    Done,
    /// The reply stopped because something went wrong.
    Failed,
    /// The person stopped the reply.
    Stopped,
}

/// What a rewind needs of a turn, by the agent's own ids (ADR 0071). Only Claude turns sent since
/// Arden Code kept them have any. They stay in Rust: the page only learns whether a turn can be
/// rewound to.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RewindIds {
    /// The id of the person's message, which Claude Code rewinds files to.
    pub message: Option<String>,
    /// The id of the reply's last assistant entry, which Claude Code resumes the agent conversation
    /// at when this is the last turn a rewind keeps.
    pub last_entry: Option<String>,
}

/// Whether a turn can be rewound to, which is all the page is told of its ids.
fn can_rewind<S: serde::Serializer>(ids: &RewindIds, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_bool(ids.message.is_some())
}

/// What started a turn (ADR 0077).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TurnOrigin {
    /// The person's message.
    #[default]
    Message,
    /// The agent started it by itself, when background work finished: the summary of each piece
    /// of it that finished, in the order they did.
    BackgroundWork { summaries: Vec<String> },
}

/// The person's message and the agent's reply to it, or a turn the agent started by itself, when
/// background work finished (ADR 0077).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub id: String,
    /// What the person wrote: nothing in a turn the agent started by itself.
    pub prompt: String,
    /// What started the turn.
    pub origin: TurnOrigin,
    /// When the message was sent, in UTC, as `2026-09-30T14:05:09Z`.
    pub started_at: String,
    pub status: TurnStatus,
    pub items: Vec<Item>,
    /// What a rewind needs of the turn (ADR 0071). The page gets only whether it can be rewound
    /// to, as `canRewind`.
    // Turns and sessions are only ever written out, to the page: what Rust keeps is in the
    // sessions file's columns, so nothing reads a turn back from JSON and loses its ids.
    #[serde(rename = "canRewind", serialize_with = "can_rewind")]
    #[specta(type = bool)]
    pub rewind: RewindIds,
}

impl Turn {
    /// Whether the turn can be rewound to: it kept its message's id (ADR 0071).
    #[must_use]
    pub fn can_rewind(&self) -> bool {
        self.rewind.message.is_some()
    }

    /// Whether its agent works on the reply: it runs, and does not wait for the person. Other tool
    /// calls that stand as running while it waits do not count: an agent asks for several at once
    /// and starts the next only once the first is answered.
    #[must_use]
    pub fn working(&self) -> bool {
        self.status == TurnStatus::Running && !self.items.iter().any(Item::waits_for_answer)
    }

    /// Ends the turn as stopped by the person: what was still under way ends with it (see
    /// [`Turn::settle`]), and a marker records it.
    fn stop(&mut self) {
        self.status = TurnStatus::Stopped;
        self.settle();
        let marker = format!("{}-stopped", self.id);
        if !self.items.iter().any(|item| item.id() == marker) {
            self.items.push(Item::Status {
                id: marker,
                kind: StatusKind::Stopped,
            });
        }
    }

    /// Settles what was still under way in a turn that is over: a tool that was running stopped
    /// with it, and an approval request or questions that still waited need no answer any more.
    pub fn settle(&mut self) {
        for item in &mut self.items {
            match item {
                Item::ToolCall { status, .. } if *status == ToolStatus::Running => {
                    *status = ToolStatus::Stopped;
                }
                Item::Approval { state, .. } if *state == ApprovalState::Waiting => {
                    *state = ApprovalState::Cancelled;
                }
                Item::Questions { state, .. } if *state == QuestionState::Waiting => {
                    *state = QuestionState::Cancelled;
                }
                Item::Plan { state, .. } if *state == PlanState::Waiting => {
                    *state = PlanState::Cancelled;
                }
                _ => {}
            }
        }
    }

    /// Records one event of the reply. An event for another turn changes nothing. The item an
    /// event is about is looked for from the end: it is the last one, or near it.
    pub fn apply(&mut self, event: &TurnEvent) {
        if event.turn_id() != self.id {
            return;
        }
        match event {
            TurnEvent::ItemAdded { item, .. } => {
                match self
                    .items
                    .iter_mut()
                    .rev()
                    .find(|known| known.id() == item.id())
                {
                    Some(known) => *known = item.clone(),
                    None => self.items.push(item.clone()),
                }
            }
            TurnEvent::TextDelta { item_id, text, .. } => {
                match self
                    .items
                    .iter_mut()
                    .rev()
                    .find(|item| item.id() == item_id)
                {
                    Some(Item::Text { text: whole, .. } | Item::Thinking { text: whole, .. }) => {
                        whole.push_str(text);
                    }
                    Some(_) => {}
                    None => self.items.push(Item::Text {
                        id: item_id.clone(),
                        text: text.clone(),
                    }),
                }
            }
            TurnEvent::ToolCallEnded {
                item_id,
                status,
                output: result,
                ..
            } => {
                if let Some(Item::ToolCall {
                    status: current,
                    output,
                    ..
                }) = self
                    .items
                    .iter_mut()
                    .rev()
                    .find(|item| item.id() == item_id)
                {
                    *current = *status;
                    output.clone_from(result);
                }
            }
            // A reply that ended, finished or failed, settles what was under way, as a stopped one
            // does: nothing can answer a request of a reply that is over (#292).
            TurnEvent::Finished { .. } => {
                self.status = TurnStatus::Done;
                self.settle();
            }
            TurnEvent::Failed { .. } => {
                self.status = TurnStatus::Failed;
                self.settle();
            }
            TurnEvent::Stopped { .. } => self.stop(),
            TurnEvent::Rewindable { ids, .. } => self.rewind.clone_from(ids),
            // About the session, not the turn.
            TurnEvent::ContextWindowChanged { .. } => {}
        }
    }
}

/// A session: the turns with one agent, in one project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub project_id: String,
    pub agent: AgentKind,
    /// Its name: the one the person gave it, else the one its agent gave it from its first message
    /// (ADR 0050), else that message, shortened; nothing until one of them is there.
    pub title: Option<String>,
    /// When the session was created, in UTC.
    pub created_at: String,
    /// When a message was last sent in it, or when it was created if none was, in UTC.
    pub updated_at: String,
    /// Whether it is pinned to the top of the sidebar (ADR 0036).
    pub pinned: bool,
    /// When it was archived, in UTC, while it is (ADR 0036). An archived session is read-only.
    pub archived_at: Option<String>,
    /// The session it was started from, while that one exists: a linked session (ADR 0036).
    pub linked_from: Option<String>,
    /// The model the agent works with, or none for the agent's own setting (ADR 0041).
    #[serde(default)]
    pub model: Option<Model>,
    /// How much the agent thinks, or none for the agent's own setting (ADR 0041).
    #[serde(default)]
    pub effort: Option<Effort>,
    /// How full the agent's context window is, as it last reported, or none until it has (ADR 0044).
    #[serde(default)]
    pub context_window: Option<ContextWindow>,
    /// How freely the agent may act before it asks (ADR 0044).
    #[serde(default)]
    pub permission_mode: PermissionMode,
    /// The full paths of the folders outside its project that the agent may also read and edit,
    /// in the order they were added (ADR 0074).
    #[serde(default)]
    pub added_folders: Vec<String>,
    /// How its folders changed since its last message, for the next reply to say (ADR 0074). Kept
    /// in Rust: the page sees them once they are in a turn.
    #[serde(skip)]
    pub folder_changes: Vec<FolderChange>,
    pub turns: Vec<Turn>,
    /// How many turns came before `turns` that the page has not been sent yet: a long session
    /// comes by page (ADR 0101). None in the store, which keeps them all.
    #[serde(default)]
    pub earlier_turns: u32,
}

/// Turns of a session that came before the ones the page has, and how many came before them
/// (ADR 0101).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TurnPage {
    pub turns: Vec<Turn>,
    pub earlier: u32,
}

/// A session as the sidebar lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub project_id: String,
    pub agent: AgentKind,
    pub title: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub pinned: bool,
    pub archived_at: Option<String>,
    pub linked_from: Option<String>,
    /// The model the agent works with, or none for the agent's own setting (ADR 0041).
    pub model: Option<Model>,
    /// How many turns it has, whether each finished, was stopped or failed.
    pub turns: u32,
}

/// A project and its sessions, the most recently used first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProjectListing {
    pub project: Project,
    pub sessions: Vec<SessionSummary>,
}

/// The sessions as the sidebar lists them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SessionList {
    /// The pinned sessions, whatever their project, in the order they were pinned.
    pub pinned: Vec<SessionSummary>,
    /// Every project, the Playground first and the others in the order they were opened, each with
    /// its sessions that are neither pinned nor archived.
    pub projects: Vec<ProjectListing>,
    /// The archived sessions, whatever their project, the last archived first.
    pub archived: Vec<SessionSummary>,
}

/// What happens while a reply streams. The store applies these, and the UI receives them through a
/// channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TurnEvent {
    /// A new part of the reply, with whatever it holds so far.
    #[serde(rename_all = "camelCase")]
    ItemAdded { turn_id: String, item: Item },
    /// More text for a text or thinking item. The first delta of an unknown item creates a text item.
    #[serde(rename_all = "camelCase")]
    TextDelta {
        turn_id: String,
        item_id: String,
        text: String,
    },
    /// A tool call ended, with what the tool answered.
    #[serde(rename_all = "camelCase")]
    ToolCallEnded {
        turn_id: String,
        item_id: String,
        status: ToolStatus,
        output: Option<String>,
    },
    /// The reply is complete.
    #[serde(rename_all = "camelCase")]
    Finished { turn_id: String },
    /// The reply stopped because something went wrong.
    #[serde(rename_all = "camelCase")]
    Failed { turn_id: String },
    /// The person stopped the reply.
    #[serde(rename_all = "camelCase")]
    Stopped { turn_id: String },
    /// How full the session's context window is, as the agent reported it once the reply ended
    /// (ADR 0044).
    #[serde(rename_all = "camelCase")]
    ContextWindowChanged {
        turn_id: String,
        context_window: ContextWindow,
    },
    /// The ids a rewind needs, as far as the agent has given them, once it has given the message's:
    /// the turn can be rewound to (ADR 0071). The ids are for the store: the page gets only the
    /// turn.
    #[serde(rename_all = "camelCase")]
    Rewindable {
        turn_id: String,
        #[serde(skip)]
        #[specta(skip)]
        ids: RewindIds,
    },
}

impl TurnEvent {
    /// The turn the event is about.
    #[must_use]
    pub fn turn_id(&self) -> &str {
        match self {
            Self::ItemAdded { turn_id, .. }
            | Self::TextDelta { turn_id, .. }
            | Self::ToolCallEnded { turn_id, .. }
            | Self::Finished { turn_id }
            | Self::Failed { turn_id }
            | Self::Stopped { turn_id }
            | Self::ContextWindowChanged { turn_id, .. }
            | Self::Rewindable { turn_id, .. } => turn_id,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn() -> Turn {
        Turn {
            id: "turn-1".into(),
            prompt: "hi".into(),
            origin: TurnOrigin::Message,
            started_at: String::new(),
            status: TurnStatus::Running,
            items: Vec::new(),
            rewind: RewindIds::default(),
        }
    }

    fn thinking() -> Item {
        Item::Thinking {
            id: "t".into(),
            text: String::new(),
        }
    }

    #[test]
    fn the_page_learns_whether_a_turn_can_be_rewound_to_but_never_its_ids() {
        let ids = RewindIds {
            message: Some("message-uuid".into()),
            last_entry: Some("entry-uuid".into()),
        };
        let event = TurnEvent::Rewindable {
            turn_id: "turn-1".into(),
            ids: ids.clone(),
        };
        let mut rewindable = turn();
        rewindable.apply(&event);

        assert_eq!(rewindable.rewind, ids);
        assert_eq!(
            serde_json::to_value(&event).expect("JSON"),
            serde_json::json!({ "type": "rewindable", "turnId": "turn-1" })
        );
        let sent = serde_json::to_value(&rewindable).expect("JSON");
        assert_eq!(sent["canRewind"], true);
        assert!(!sent.to_string().contains("uuid"), "{sent}");
        assert_eq!(
            serde_json::to_value(turn()).expect("JSON")["canRewind"],
            false
        );
    }

    #[test]
    fn text_deltas_grow_a_thinking_item_too() {
        let mut turn = turn();
        turn.apply(&TurnEvent::ItemAdded {
            turn_id: "turn-1".into(),
            item: thinking(),
        });

        for piece in ["Let ", "me ", "see."] {
            turn.apply(&TurnEvent::TextDelta {
                turn_id: "turn-1".into(),
                item_id: "t".into(),
                text: piece.into(),
            });
        }

        assert_eq!(
            turn.items,
            vec![Item::Thinking {
                id: "t".into(),
                text: "Let me see.".into()
            }]
        );
    }

    #[test]
    fn adding_an_item_again_replaces_it() {
        let mut turn = turn();
        let added = |text: &str| TurnEvent::ItemAdded {
            turn_id: "turn-1".into(),
            item: Item::Error {
                id: "e".into(),
                message: text.into(),
                code: None,
            },
        };

        turn.apply(&added("first"));
        turn.apply(&added("second"));

        assert_eq!(turn.items.len(), 1);
        assert!(matches!(&turn.items[0], Item::Error { message, .. } if message == "second"));
    }

    #[test]
    fn a_tool_call_that_ends_takes_its_status_and_output() {
        let mut turn = turn();
        turn.apply(&TurnEvent::ItemAdded {
            turn_id: "turn-1".into(),
            item: Item::ToolCall {
                id: "c".into(),
                name: "read_file".into(),
                input: "a.txt".into(),
                status: ToolStatus::Running,
                output: None,
            },
        });

        turn.apply(&TurnEvent::ToolCallEnded {
            turn_id: "turn-1".into(),
            item_id: "c".into(),
            status: ToolStatus::Done,
            output: Some("3 lines".into()),
        });

        assert!(matches!(
            &turn.items[0],
            Item::ToolCall { status: ToolStatus::Done, output: Some(text), .. } if text == "3 lines"
        ));
    }

    #[test]
    fn an_error_of_arden_codes_own_carries_its_code_and_one_saved_before_codes_reads_without() {
        let coded = Item::Error {
            id: "e".into(),
            message: "Not logged in".into(),
            code: Some(ErrorCode::ClaudeSignedOut),
        };
        let saved = serde_json::to_value(&coded).expect("JSON");
        assert_eq!(saved["code"], "ARD-AGT-009");

        let older: Item = serde_json::from_str(r#"{"type":"error","id":"e","message":"It broke"}"#)
            .expect("an item saved before error codes");
        assert_eq!(
            older,
            Item::Error {
                id: "e".into(),
                message: "It broke".into(),
                code: None
            }
        );
    }

    #[test]
    fn events_for_another_turn_or_an_item_that_is_not_there_change_nothing() {
        let mut turn = turn();

        turn.apply(&TurnEvent::Finished {
            turn_id: "turn-9".into(),
        });
        turn.apply(&TurnEvent::ToolCallEnded {
            turn_id: "turn-1".into(),
            item_id: "nothing".into(),
            status: ToolStatus::Failed,
            output: None,
        });

        assert_eq!(turn.status, TurnStatus::Running);
        assert!(turn.items.is_empty());
    }
}
