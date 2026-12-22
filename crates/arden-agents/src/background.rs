//! The background work an agent keeps running in a session, as the session lists it (ADR 0077).

use serde::{Deserialize, Serialize};
use specta::Type;

/// How many pieces of background work that ended a session keeps, newest first.
pub const FINISHED_KEPT: usize = 20;

/// What a piece of background work is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TaskKind {
    /// A command, such as a dev server.
    Command,
    /// A subagent, on this computer or remote.
    Subagent,
    /// A workflow.
    Workflow,
    /// A call to an MCP server's tool.
    McpCall,
    /// Anything else the agent runs.
    Other,
}

/// How a piece of background work ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TaskEnd {
    Completed,
    Failed,
    /// Stopped by the person, or by the agent.
    Stopped,
    /// The agent did not say how, or said it in words Arden Code does not know.
    Unknown,
}

/// A piece of background work that runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundTask {
    /// The agent's id for it, which stops it.
    pub id: String,
    pub description: String,
    pub kind: TaskKind,
    /// When the session first heard of it, in RFC 3339.
    pub started_at: String,
}

/// A piece of background work that ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FinishedTask {
    pub id: String,
    pub description: String,
    pub kind: TaskKind,
    pub ended: TaskEnd,
    /// The agent's line that sums it up.
    pub summary: String,
}

/// A session's background work: what runs, in the order it started, and what ended, newest
/// first. It is kept in memory, and starts empty when the session's agent starts again.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundWork {
    pub running: Vec<BackgroundTask>,
    pub finished: Vec<FinishedTask>,
}

impl BackgroundWork {
    /// Whether an agent works in it. A command does not count: agents report a build and a dev
    /// server the same way, and a dev server may never end (ADR 0111).
    #[must_use]
    pub fn working(&self) -> bool {
        self.running.iter().any(|task| {
            matches!(
                task.kind,
                TaskKind::Subagent | TaskKind::Workflow | TaskKind::McpCall
            )
        })
    }
}
