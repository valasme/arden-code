//! Rewind (ADR 0071): taking a Claude session back to just before one of the person's messages:
//! its turns since, with its agent conversation, the files Claude edited since, or both, chosen each
//! time. The session store cuts the turns; the Claude driver has Claude Code rewind the files.

use arden_core::error::ErrorCode;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::model::{Item, StatusKind, Turn};

/// What a rewind takes back, chosen each time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RewindScope {
    /// The turns since the message, with the agent conversation, and the files Claude edited since.
    TurnsAndFiles,
    /// The turns since the message, with the agent conversation; the files stay as they are.
    TurnsOnly,
    /// The files Claude edited since the message; the turns stay.
    FilesOnly,
}

impl RewindScope {
    /// Whether it takes back the turns.
    #[must_use]
    pub const fn turns(self) -> bool {
        !matches!(self, Self::FilesOnly)
    }

    /// Whether it takes back the files.
    #[must_use]
    pub const fn files(self) -> bool {
        !matches!(self, Self::TurnsOnly)
    }
}

/// Why the turns since a message cannot be rewound, though its files may be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TurnsRefusal {
    /// The turn before it kept no entry for the agent conversation to go back to: it was sent
    /// before Arden Code kept what a rewind needs, or stopped before Claude answered.
    NoResumePoint,
    /// Claude moved to another agent conversation after the turn before it, so the conversation
    /// cannot go back there.
    ConversationChanged,
}

/// Why the files Claude edited since a message cannot be rewound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FilesRefusal {
    /// Claude Code kept no checkpoint of the files for the message: it was sent before Claude Code
    /// kept them.
    NoCheckpoint,
    /// Claude Code's file checkpoints are turned off, in its own settings.
    CheckpointsOff,
    /// Claude Code could not be started, or did not answer: the code says why, the details are for
    /// the logs.
    Unreachable { code: ErrorCode, details: String },
    /// Claude Code refused, for a reason it gave in its own words.
    Refused { reason: String },
    /// Claude Code did not answer a rewind of the files in time, so it was ended: it may have put
    /// back some of them, or all, or none.
    Unsettled,
}

/// What rewinding the files does, or would do in a dry run, as Claude Code says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FilesRewind {
    /// They can be rewound. A dry run lists the files that change, relative to the project when
    /// they are inside it, and the lines the rewind adds and removes; a rewind lists none.
    Rewindable {
        files: Vec<String>,
        insertions: u32,
        deletions: u32,
    },
    NotRewindable {
        refusal: FilesRefusal,
    },
}

/// What rewinding a session to one of the person's messages would do, for them to choose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RewindPreview {
    /// The turns that go with a rewind of the turns: the message's own and every later one, by id,
    /// in order.
    pub turn_ids: Vec<String>,
    /// Why the turns cannot be rewound, when they cannot.
    pub turns_refusal: Option<TurnsRefusal>,
    /// What rewinding the files would change, from Claude Code's dry run.
    pub files: FilesRewind,
}

/// What a rewind came to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Rewound {
    /// The text of the message rewound to, which comes back into the message box.
    pub prompt: String,
}

/// Where a rewind of the turns takes the session's agent conversation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Landing {
    /// No turn is kept: the next message starts a new agent conversation.
    Fresh,
    /// The agent conversation resumes at this entry, the kept turn's last assistant entry.
    At(String),
}

/// Where rewinding the turns to the one at `position` takes the agent conversation, which the
/// session knows as `conversation` once the agent has answered in it.
pub(crate) fn landing(
    turns: &[Turn],
    position: usize,
    conversation: Option<&str>,
) -> Result<Landing, TurnsRefusal> {
    let Some(kept) = position.checked_sub(1).and_then(|at| turns.get(at)) else {
        return Ok(Landing::Fresh);
    };
    // The agent conversation the session carries on began in a turn that goes: the kept turn's
    // entries are in another one.
    if turns
        .get(position..)
        .unwrap_or_default()
        .iter()
        .any(began_a_conversation)
    {
        return Err(TurnsRefusal::ConversationChanged);
    }
    match (&kept.rewind.last_entry, conversation) {
        (Some(entry), Some(_)) => Ok(Landing::At(entry.clone())),
        _ => Err(TurnsRefusal::NoResumePoint),
    }
}

/// The entry a copy of a session made now carries the agent conversation on from (ADR 0076): the
/// last assistant entry of the latest turn Claude answered in the conversation the session carries
/// on. A turn stopped before Claude answered kept none, so the copy stops at the answer before it;
/// never one before the turn the conversation began in, which is in another conversation. None
/// when Claude has answered no turn of that conversation, or none that kept its entry.
pub(crate) fn copy_point(turns: &[Turn]) -> Option<String> {
    for turn in turns.iter().rev() {
        if let Some(entry) = &turn.rewind.last_entry {
            return Some(entry.clone());
        }
        if began_a_conversation(turn) {
            return None;
        }
    }
    None
}

/// Whether the agent moved to a new agent conversation during the turn.
fn began_a_conversation(turn: &Turn) -> bool {
    turn.items.iter().any(|item| {
        matches!(
            item,
            Item::Status {
                kind: StatusKind::NewConversation,
                ..
            }
        )
    })
}

#[cfg(test)]
mod tests;
