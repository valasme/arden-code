//! A session's background work, as its Claude Code reports it in its task frames (ADR 0077): the
//! set of live tasks `background_tasks_changed` sends, without foreground commands or Claude Code's
//! ambient work, and what ended, from `task_notification`.

use std::collections::{HashMap, HashSet};

use super::protocol::{Frame, ListedTask};
use crate::background::{
    BackgroundTask, BackgroundWork, FINISHED_KEPT, FinishedTask, TaskEnd, TaskKind,
};
use crate::store::now_utc;

/// What a task is, by Claude Code's `task_type`.
fn kind_of(task_type: Option<&str>) -> TaskKind {
    match task_type {
        Some("local_bash") => TaskKind::Command,
        Some("local_agent" | "remote_agent") => TaskKind::Subagent,
        Some("local_workflow") => TaskKind::Workflow,
        Some("mcp_task") => TaskKind::McpCall,
        _ => TaskKind::Other,
    }
}

/// How a task ended, by the `status` of its notification.
fn end_of(status: Option<&str>) -> TaskEnd {
    match status {
        Some("failed") => TaskEnd::Failed,
        Some("stopped" | "killed") => TaskEnd::Stopped,
        _ => TaskEnd::Completed,
    }
}

/// A task Claude Code said it started, until it ends.
struct Started {
    kind: TaskKind,
    description: String,
    /// When it was heard of, in RFC 3339.
    since: String,
    foreground: bool,
}

/// What one Claude Code reported of its tasks.
#[derive(Default)]
pub(super) struct Tasks {
    started: HashMap<String, Started>,
    /// The tasks a set marked as Claude Code's own: never listed.
    ambient: HashSet<String>,
    work: BackgroundWork,
}

impl Tasks {
    /// Takes in a frame. Answers whether the work it lists changed.
    pub(super) fn hear(&mut self, frame: &Frame) -> bool {
        let before = self.work.clone();
        match frame {
            Frame::TaskStarted {
                task_id,
                foreground,
                task_type,
                description,
            } => {
                self.started.insert(
                    task_id.clone(),
                    Started {
                        kind: kind_of(task_type.as_deref()),
                        description: description.clone(),
                        since: now_utc(),
                        foreground: *foreground,
                    },
                );
            }
            Frame::TaskUpdated {
                task_id,
                backgrounded,
                ended,
            } => {
                if let (Some(backgrounded), Some(started)) =
                    (backgrounded, self.started.get_mut(task_id))
                {
                    started.foreground = !backgrounded;
                }
                if *ended || *backgrounded == Some(false) {
                    self.stop_listing(task_id);
                }
            }
            Frame::TaskNotification {
                task_id,
                summary,
                status,
                ambient,
            } => self.finish(task_id, summary, status.as_deref(), *ambient),
            Frame::BackgroundTasksChanged { tasks } => self.replace(tasks),
            _ => {}
        }
        self.work != before
    }

    /// What it lists.
    pub(super) fn work(&self) -> &BackgroundWork {
        &self.work
    }

    /// Claude Code ended, and its background work with it. Answers whether anything was running.
    pub(super) fn ended(&mut self) -> bool {
        let running = !self.work.running.is_empty();
        self.work.running.clear();
        running
    }

    fn stop_listing(&mut self, task_id: &str) {
        self.work.running.retain(|task| task.id != task_id);
    }

    /// A task ended: it is listed under what finished, unless it ran in the foreground or was
    /// Claude Code's own.
    fn finish(&mut self, task_id: &str, summary: &str, status: Option<&str>, ambient: bool) {
        self.stop_listing(task_id);
        let started = self.started.remove(task_id);
        let ambient = self.ambient.remove(task_id) || ambient;
        if ambient || started.as_ref().is_some_and(|started| started.foreground) {
            return;
        }
        let (kind, description) = started.map_or((TaskKind::Other, String::new()), |started| {
            (started.kind, started.description)
        });
        self.work.finished.insert(
            0,
            FinishedTask {
                id: task_id.to_owned(),
                description,
                kind,
                ended: end_of(status),
                summary: summary.to_owned(),
            },
        );
        self.work.finished.truncate(FINISHED_KEPT);
    }

    /// Takes the live set Claude Code sent in place of the one before, keeping when each task
    /// started.
    fn replace(&mut self, tasks: &[ListedTask]) {
        let mut running = Vec::new();
        for task in tasks {
            if task.ambient {
                self.ambient.insert(task.task_id.clone());
                continue;
            }
            let started = self.started.get(&task.task_id);
            if started.is_some_and(|started| started.foreground) {
                continue;
            }
            let started_at = self
                .work
                .running
                .iter()
                .find(|listed| listed.id == task.task_id)
                .map(|listed| listed.started_at.clone())
                .or_else(|| started.map(|started| started.since.clone()))
                .unwrap_or_else(now_utc);
            let description = match started {
                Some(started) if task.description.is_empty() => started.description.clone(),
                _ => task.description.clone(),
            };
            running.push(BackgroundTask {
                id: task.task_id.clone(),
                description,
                kind: match (&task.task_type, started) {
                    (None, Some(started)) => started.kind,
                    (task_type, _) => kind_of(task_type.as_deref()),
                },
                started_at,
            });
        }
        self.work.running = running;
    }
}
