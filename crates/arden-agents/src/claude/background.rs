//! A session's background work, as its Claude Code reports it in its task frames (ADR 0077): the
//! set of live tasks `background_tasks_changed` sends, without foreground commands or Claude Code's
//! ambient work, and what ended, from `task_notification`. What ended is told once, both in the
//! list and in the summaries a turn Claude Code starts by itself opens with.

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

/// How a task ended, by the `status` of its notification: unknown when it has none, or one Arden
/// Code does not know.
fn end_of(status: Option<&str>) -> TaskEnd {
    match status {
        Some("completed") => TaskEnd::Completed,
        Some("failed") => TaskEnd::Failed,
        Some("stopped" | "killed") => TaskEnd::Stopped,
        _ => TaskEnd::Unknown,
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
    /// The tasks whose end was heard: Claude Code telling one again does not end it twice.
    ended: HashSet<String>,
    work: BackgroundWork,
    /// The summary of each piece of listed work that ended since Claude Code last started a turn
    /// by itself, for the next one it starts.
    summaries: Vec<String>,
}

impl Tasks {
    /// Takes in a frame. Answers whether the work it lists changed.
    pub(super) fn hear(&mut self, frame: &Frame) -> bool {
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
                false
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
                (*ended || *backgrounded == Some(false)) && self.stop_listing(task_id)
            }
            Frame::TaskNotification {
                task_id,
                summary,
                status,
                ambient,
            } => self.finish(task_id, summary, status.as_deref(), *ambient),
            Frame::BackgroundTasksChanged { tasks } => self.replace(tasks),
            // What finished joined the reply that runs: the next turn Claude Code starts by itself
            // is for what finishes after.
            Frame::NotificationReplayed => {
                self.summaries.clear();
                false
            }
            _ => false,
        }
    }

    /// What it lists.
    pub(super) fn work(&self) -> &BackgroundWork {
        &self.work
    }

    /// The summaries of what ended since it was last asked, for the turn Claude Code starts by
    /// itself.
    pub(super) fn take_summaries(&mut self) -> Vec<String> {
        std::mem::take(&mut self.summaries)
    }

    /// Claude Code ended, and its background work with it. Answers whether anything was running.
    pub(super) fn ended(&mut self) -> bool {
        let running = !self.work.running.is_empty();
        self.work.running.clear();
        running
    }

    /// Answers whether it was listed.
    fn stop_listing(&mut self, task_id: &str) -> bool {
        let before = self.work.running.len();
        self.work.running.retain(|task| task.id != task_id);
        self.work.running.len() != before
    }

    /// A task ended: it is listed under what finished, and its summary kept for the next turn
    /// Claude Code starts by itself, unless it ran in the foreground, was Claude Code's own, or its
    /// end was heard before. Answers whether the work it lists changed.
    fn finish(
        &mut self,
        task_id: &str,
        summary: &str,
        status: Option<&str>,
        ambient: bool,
    ) -> bool {
        let listed = self.stop_listing(task_id);
        let started = self.started.remove(task_id);
        let ambient = self.ambient.remove(task_id) || ambient;
        let first = self.ended.insert(task_id.to_owned());
        if !first || ambient || started.as_ref().is_some_and(|started| started.foreground) {
            return listed;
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
        if !summary.is_empty() {
            self.summaries.push(summary.to_owned());
        }
        true
    }

    /// Takes the live set Claude Code sent in place of the one before, keeping when each task
    /// started. Answers whether it differs.
    fn replace(&mut self, tasks: &[ListedTask]) -> bool {
        let before: HashMap<&str, &BackgroundTask> = self
            .work
            .running
            .iter()
            .map(|task| (task.id.as_str(), task))
            .collect();
        let mut running = Vec::with_capacity(tasks.len());
        for task in tasks {
            if task.ambient {
                self.ambient.insert(task.task_id.clone());
                continue;
            }
            let started = self.started.get(&task.task_id);
            if started.is_some_and(|started| started.foreground) {
                continue;
            }
            let started_at = before
                .get(task.task_id.as_str())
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
        drop(before);
        if running == self.work.running {
            return false;
        }
        self.work.running = running;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(ids: &[&str]) -> Frame {
        Frame::BackgroundTasksChanged {
            tasks: ids
                .iter()
                .map(|&id| ListedTask {
                    task_id: id.to_owned(),
                    task_type: Some("local_bash".to_owned()),
                    description: id.to_owned(),
                    ambient: false,
                })
                .collect(),
        }
    }

    fn ends(id: &str, ambient: bool) -> Frame {
        Frame::TaskNotification {
            task_id: id.to_owned(),
            summary: format!("{id} ended."),
            status: Some("completed".to_owned()),
            ambient,
        }
    }

    #[test]
    fn each_frame_answers_whether_the_work_it_lists_changed() {
        let mut tasks = Tasks::default();

        assert!(tasks.hear(&set(&["t-server"])));
        assert!(!tasks.hear(&set(&["t-server"])), "the same set again");
        assert!(!tasks.hear(&Frame::TaskStarted {
            task_id: "t-test".to_owned(),
            foreground: true,
            task_type: None,
            description: String::new(),
        }));
        assert!(
            !tasks.hear(&Frame::TaskUpdated {
                task_id: "t-test".to_owned(),
                backgrounded: Some(false),
                ended: false,
            }),
            "a task not listed moves to the foreground"
        );
        assert!(
            !tasks.hear(&ends("t-test", false)),
            "a foreground task ends"
        );
        assert!(
            !tasks.hear(&ends("t-dream", true)),
            "Claude Code's own work ends"
        );
        assert!(tasks.hear(&ends("t-server", false)));
        assert!(!tasks.hear(&ends("t-server", false)), "the same end again");
        assert!(!tasks.hear(&Frame::NotificationReplayed));
        assert_eq!(tasks.work().finished.len(), 1);
    }
}
