//! The interface every agent implements (ADR 0017, ADR 0038).

use std::path::Path;
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, SyncSender};

use arden_core::error::ErrorCode;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::background::BackgroundWork;
use crate::model::{AgentKind, Choices, PermissionMode, QuestionAnswer, TurnEvent};
use crate::rewind::{FilesRefusal, FilesRewind};

/// Whether the driver should carry on after an event, or stop because nobody is listening.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flow {
    Continue,
    Stop,
}

/// The person's answer to an approval request (ADR 0039).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    Allow,
    /// Allow, and remember the rule the agent suggested.
    AlwaysAllow,
    /// Allow, and add the folder the request is about to the session's folders (ADR 0078).
    AllowAndAddFolder,
    /// Refuse, and stop the reply.
    Deny,
}

/// The person's answer to a plan the agent asks to start (ADR 0044).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlanAnswer {
    /// Start it, editing files without asking.
    StartAcceptingEdits,
    /// Start it, asking before edits and commands.
    StartAskingFirst,
    /// Keep planning, with what should change.
    KeepPlanning,
}

/// Where a driver says whether the person's answer reached its agent (#292): that it did, or why
/// not, in which case the request still waits. A receipt let go unanswered says the answer was for
/// nothing that waits any more.
#[derive(Debug, Clone)]
pub struct Receipt(SyncSender<Result<(), String>>);

impl Receipt {
    /// A receipt, and where what it says arrives.
    #[must_use]
    pub fn new() -> (Self, Receiver<Result<(), String>>) {
        let (sender, receiver) = mpsc::sync_channel(1);
        (Self(sender), receiver)
    }

    /// Says the answer reached the agent.
    pub fn delivered(&self) {
        let _ = self.0.try_send(Ok(()));
    }

    /// Says the answer did not reach the agent, and why, for the logs.
    pub fn failed(&self, why: impl Into<String>) {
        let _ = self.0.try_send(Err(why.into()));
    }
}

/// Receipts are all alike: what the person did is what tells two controls apart.
impl PartialEq for Receipt {
    fn eq(&self, _other: &Self) -> bool {
        true
    }
}

impl Eq for Receipt {}

/// Something the person does while a reply runs. The driver hears it at once, even while it waits
/// for its agent, as a real agent does during a long tool. An answer carries the receipt the driver
/// says on whether it reached the agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Control {
    /// The person stopped the reply.
    Stop,
    /// The person answered the approval request that is the item with this id.
    Answer {
        item_id: String,
        answer: Answer,
        receipt: Receipt,
    },
    /// The person answered the questions that are the item with this id.
    Answers {
        item_id: String,
        answers: Vec<QuestionAnswer>,
        receipt: Receipt,
    },
    /// The person answered the plan that is the item with this id, with what should change when
    /// they keep planning.
    Plan {
        item_id: String,
        answer: PlanAnswer,
        feedback: Option<String>,
        receipt: Receipt,
    },
}

/// A message for an agent to answer, and the way the driver hears the person while it answers.
pub struct ReplyRequest<'a> {
    pub session_id: &'a str,
    pub turn_id: &'a str,
    /// What the person wrote, or what Arden Code tells the agent in its place, such as the
    /// instruction `/subtask` stands for (ADR 0077).
    pub prompt: &'a str,
    /// The project's folder, where the agent works.
    pub folder: &'a Path,
    /// The agent's own conversation for the session, once it has answered in it, to carry on in.
    pub conversation: Option<&'a str>,
    /// The entry of that conversation to carry on from, leaving the later ones behind: after a
    /// rewind of the turns, until the agent has answered there (ADR 0071).
    pub resume_at: Option<&'a str>,
    /// Whether that conversation is another session's, which the session was copied from: the
    /// agent carries on in a copy of it, until it has answered there (ADR 0076).
    pub copied: bool,
    /// The model and effort the session works with (ADR 0041).
    pub choices: Choices,
    /// How freely the agent may act before it asks (ADR 0044).
    pub permission_mode: PermissionMode,
    /// Whether the agent may name the session from this message: the session's first, while its
    /// name is still the one that message gave it (ADR 0050).
    pub names: bool,
    /// Remembers the agent's own conversation for the session, once it has answered in it, and says
    /// whether it was saved. One that was not is remembered again when the agent next answers.
    pub remember: &'a dyn Fn(&str) -> bool,
    /// The driver's id for a turn the agent started by itself, which this reply streams: no
    /// message is sent, and the prompt is empty (ADR 0077). None for a reply to the person's
    /// message.
    pub by_itself: Option<&'a str>,
    /// What the person does while the reply runs. It closes when the reply has ended.
    pub controls: Receiver<Control>,
}

/// A request to rewind the files the agent edited since one of the person's messages, or to say
/// what that would change (ADR 0071). It holds what starting the session's agent needs, as a reply
/// does, for when none is running.
pub struct FilesRewindRequest<'a> {
    pub session_id: &'a str,
    /// The project's folder, where the agent works.
    pub folder: &'a Path,
    /// As in [`ReplyRequest`].
    pub conversation: Option<&'a str>,
    /// As in [`ReplyRequest`].
    pub resume_at: Option<&'a str>,
    /// As in [`ReplyRequest`].
    pub copied: bool,
    pub choices: Choices,
    pub permission_mode: PermissionMode,
    /// The agent's own id for the person's message.
    pub message_id: &'a str,
    /// Whether only to say what would change, changing nothing.
    pub dry_run: bool,
}

/// An earlier side question of the session and its answer, sent again with a new one, as context
/// (ADR 0075).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredSideQuestion {
    pub question: String,
    pub answer: String,
}

/// A side question for a session's agent (ADR 0075): answered from the session's conversation,
/// without tools, and kept out of it. It holds what starting the session's agent needs, as a
/// reply does.
pub struct SideQuestionRequest<'a> {
    pub session_id: &'a str,
    /// The project's folder, where the agent works.
    pub folder: &'a Path,
    /// The agent's own conversation for the session, which the side question is about.
    pub conversation: &'a str,
    /// As in [`ReplyRequest`].
    pub resume_at: Option<&'a str>,
    pub choices: Choices,
    pub permission_mode: PermissionMode,
    /// What the person asked.
    pub question: &'a str,
    /// The session's earlier side questions, oldest first.
    pub earlier: &'a [AnsweredSideQuestion],
    /// Whether the person stopped it, by closing it or asking another. The driver looks often,
    /// even while its agent says nothing.
    pub stopped: &'a dyn Fn() -> bool,
}

/// What happens while a side question is answered (ADR 0075). The UI receives these through a
/// channel; nothing is saved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SideAnswerEvent {
    /// A piece of the answer, to add to what came before.
    Text { text: String },
    /// The answer is complete.
    Finished,
    /// The agent could not answer: what it said, or Arden Code's details, and Arden Code's code.
    Failed {
        message: String,
        code: Option<ErrorCode>,
    },
}

/// What an agent says about a session outside the items of its replies (ADR 0044).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionChange {
    /// The permission mode the agent now applies, whoever changed it.
    PermissionMode(PermissionMode),
    /// The agent refused a permission mode, and kept the one it is in.
    PermissionModeRefused {
        kept: PermissionMode,
        /// The agent's own words, for the details.
        reason: String,
    },
    /// The name the agent suggests for the session, from its first message (ADR 0050).
    Named(String),
    /// The agent started a turn by itself, when background work finished, with the summary of each
    /// piece of it that finished (ADR 0077). The session opens a turn for it, and has the driver
    /// stream it as a reply, by this id.
    TurnStartedByItself {
        /// The driver's id for the turn, which the reply that streams it gives back.
        id: String,
        summaries: Vec<String>,
    },
    /// The session's background work changed: what runs, and what ended (ADR 0077). It is empty
    /// when the session's agent starts again.
    BackgroundWorkChanged(BackgroundWork),
}

/// Hears what an agent says about a session, by the session's id, from whichever thread hears it.
pub type SessionListener = Arc<dyn Fn(&str, SessionChange) + Send + Sync>;

/// An agent that answers messages. Claude implements this beside the Demo agent, and Codex will.
pub trait AgentDriver: Send + Sync {
    /// Answers the request's prompt, passing each event of the reply to `emit` as it happens. The
    /// reply ends with [`TurnEvent::Finished`] or [`TurnEvent::Failed`], unless `emit` says to stop
    /// or the person stops it.
    fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow);

    /// Lets go of whatever the agent keeps running for a session, as when it is archived or
    /// deleted. Its conversation is kept, to carry on in.
    fn end(&self, _session_id: &str) {}

    /// Asks a session's running agent to apply a permission mode at once, during a reply or not
    /// (ADR 0044). What becomes of it is told to [`Self::on_session_changes`]. A session with no
    /// agent running takes its mode when its next one starts.
    fn set_permission_mode(&self, _session_id: &str, _mode: PermissionMode) {}

    /// Whether agents are started so that Bypass permissions can be chosen in them, as Settings
    /// says (ADR 0044). One already running keeps how it was started.
    fn allow_bypass_permissions(&self, _allowed: bool) {}

    /// Has `listener` hear what the agent says about its sessions outside the items of its
    /// replies, in place of whoever heard it before.
    fn on_session_changes(&self, _listener: SessionListener) {}

    /// Asks a session's running agent to stop one piece of its background work, by the agent's id
    /// for it (ADR 0077), and waits for the agent to take the request. What becomes of the work is
    /// told to [`Self::on_session_changes`]. With no agent running, nothing runs to stop.
    ///
    /// # Errors
    ///
    /// Returns why, when the agent could not be asked, refused, or did not answer in time: the
    /// work may still run.
    fn stop_task(&self, _session_id: &str, _task_id: &str) -> Result<(), String> {
        Ok(())
    }

    /// How many pieces of a session's background work run in its agent, which starting the agent
    /// again stops (ADR 0077): none while no agent runs. With the choices and permission mode the
    /// session's next message is sent with, only when that message would start it again, as for
    /// another model or effort (ADR 0041), or Bypass permissions in an agent not started for it
    /// (ADR 0044).
    fn live_background_tasks(
        &self,
        _session_id: &str,
        _next: Option<(&Choices, PermissionMode)>,
    ) -> usize {
        0
    }

    /// Rewinds the files the agent edited since one of the person's messages, or says what that
    /// would change (ADR 0071). Only Claude can: another agent keeps no checkpoint of them.
    fn rewind_files(&self, _request: FilesRewindRequest<'_>) -> FilesRewind {
        FilesRewind::NotRewindable {
            refusal: FilesRefusal::NoCheckpoint,
        }
    }

    /// Answers a side question about a session, passing each event of the answer to `emit` as it
    /// happens, until it ends with [`SideAnswerEvent::Finished`] or [`SideAnswerEvent::Failed`],
    /// or `emit` says to stop (ADR 0075). Only Claude can: the store asks no other agent.
    fn side_question(
        &self,
        _request: SideQuestionRequest<'_>,
        emit: &mut dyn FnMut(SideAnswerEvent) -> Flow,
    ) {
        let _ = emit(SideAnswerEvent::Failed {
            message: "this agent takes no side questions".into(),
            code: None,
        });
    }
}

/// The driver of each agent. The session store hands each session's work to its agent's driver.
#[derive(Clone)]
pub struct Agents {
    pub demo: Arc<dyn AgentDriver>,
    pub claude: Arc<dyn AgentDriver>,
}

impl Agents {
    /// The driver of an agent.
    #[must_use]
    pub fn of(&self, agent: AgentKind) -> &dyn AgentDriver {
        match agent {
            AgentKind::Demo => self.demo.as_ref(),
            AgentKind::Claude => self.claude.as_ref(),
        }
    }

    /// Every agent's driver.
    pub fn all(&self) -> impl Iterator<Item = &dyn AgentDriver> {
        [self.demo.as_ref(), self.claude.as_ref()].into_iter()
    }
}
