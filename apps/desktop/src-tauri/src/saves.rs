//! The saving worker (ADR 0101): one thread of its own that runs the commands that read or change
//! the sessions and the settings, one at a time, in the order they reach Rust. The main thread only
//! hands each one over, so a slow write never freezes the window, and the order is the page's.

use std::sync::mpsc::{Sender, channel};

use arden_core::error::{AppError, ErrorCode};

type Job = Box<dyn FnOnce() + Send>;

/// The saving worker. Cloning it gives another handle to the same thread.
#[derive(Clone)]
pub struct Saves {
    jobs: Sender<Job>,
}

impl Saves {
    /// Starts the worker's thread. It ends when the last handle is dropped.
    ///
    /// # Panics
    ///
    /// When the system cannot start a thread.
    #[must_use]
    pub fn start() -> Self {
        let (jobs, waiting) = channel::<Job>();
        std::thread::Builder::new()
            .name("saving worker".into())
            .spawn(move || {
                for job in waiting {
                    // One job that panics fails alone; the next one still runs.
                    if std::panic::catch_unwind(std::panic::AssertUnwindSafe(job)).is_err() {
                        tracing::error!("a job on the saving worker panicked");
                    }
                }
            })
            .expect("the system starts the saving worker's thread");
        Self { jobs }
    }

    /// Hands `job` over to run after every job handed over before it, and returns at once.
    pub fn hand_over(&self, job: impl FnOnce() + Send + 'static) {
        if self.jobs.send(Box::new(job)).is_err() {
            tracing::error!("the saving worker has stopped");
        }
    }

    /// Runs `job` after every job handed over before it, and waits for its result without
    /// holding up the thread that waits.
    ///
    /// # Errors
    ///
    /// Returns an unexpected error when `job` panicked or the worker has stopped.
    pub async fn run<T: Send + 'static>(
        &self,
        job: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, AppError> {
        let (done, result) = channel();
        self.hand_over(move || {
            let _ = done.send(job());
        });
        tauri::async_runtime::spawn_blocking(move || result.recv())
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(|| {
                AppError::new(ErrorCode::Unexpected)
                    .with_details("the saving worker did not finish the job")
            })
    }
}

/// The commands that run on the saving worker (ADR 0101): every session and settings command that
/// is not `async`, and those that reset or restart the app. `async` ones hand their saving step to
/// [`Saves::run`] themselves. None of them may need the main thread.
pub const ON_THE_WORKER: &[&str] = &[
    // sessions.rs
    "take_sessions_notice",
    "list_sessions",
    "new_session",
    "claude_catalog",
    "set_session_model",
    "set_session_effort",
    "set_session_permission_mode",
    "create_session",
    "set_session_agent",
    "set_session_project",
    "create_linked_session",
    "copy_session",
    "get_session",
    "earlier_turns",
    "remember_open_session",
    "rename_session",
    "set_session_pinned",
    "set_session_archived",
    "undo_archive_session",
    "delete_session",
    "remove_project",
    "trust_project",
    "stop_reply",
    "background_work",
    "live_background_tasks",
    "ask_side_question",
    "stop_side_question",
    "restart_agent",
    "resolve_folder",
    "add_folder",
    "move_to_folder",
    "remove_folder",
    "debug_fill_session",
    "send_message",
    "take_pending_open",
    // settings.rs
    "get_settings",
    "change_setting",
    "reset_setting",
    "assign_shortcut",
    "remove_shortcut",
    "reset_shortcuts",
    "reset_settings",
    "take_settings_notice",
    // commands.rs
    "reset_app",
    "restart_app",
];

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::*;

    #[test]
    fn jobs_run_one_at_a_time_in_the_order_they_were_handed_over_off_the_caller_s_thread() {
        let saves = Saves::start();
        let ran = Arc::new(Mutex::new(Vec::new()));
        let caller = std::thread::current().id();
        for number in 0..50 {
            let ran = Arc::clone(&ran);
            saves.hand_over(move || {
                // A slow first job must not let the later ones pass it.
                if number == 0 {
                    std::thread::sleep(Duration::from_millis(50));
                }
                assert_ne!(std::thread::current().id(), caller);
                ran.lock().unwrap().push(number);
            });
        }
        let finished = tauri::async_runtime::block_on(saves.run(|| "last"));
        assert_eq!(finished.unwrap(), "last");
        assert_eq!(*ran.lock().unwrap(), (0..50).collect::<Vec<_>>());
    }

    /// The commands in `source` that are not `async`.
    fn plain_commands(source: &str) -> Vec<String> {
        source
            // Spelled in two, so the contract test's scan for commands does not count this one.
            .split(concat!("#[tauri::", "command"))
            .skip(1)
            .filter_map(|after| {
                let signature = after.split_once("pub ")?.1;
                let name = signature.strip_prefix("fn ")?;
                Some(name.split('(').next()?.trim().to_owned())
            })
            .collect()
    }

    #[test]
    fn every_session_and_settings_command_that_is_not_async_runs_on_the_worker() {
        let plain: Vec<String> = [include_str!("sessions.rs"), include_str!("settings.rs")]
            .into_iter()
            .flat_map(plain_commands)
            .filter(|name| name != "open_settings_file" && name != "get_system_preferences")
            .collect();
        assert!(plain.len() > 30, "{plain:?}");
        for name in &plain {
            assert!(
                ON_THE_WORKER.contains(&name.as_str()),
                "{name} is not on the saving worker"
            );
        }
    }

    #[test]
    fn every_command_on_the_worker_is_one_the_page_can_call() {
        let known = crate::release_command_names();
        for name in ON_THE_WORKER {
            assert!(
                known.contains(name) || name.starts_with("debug_"),
                "{name} is not a command"
            );
        }
    }

    #[test]
    fn a_job_that_panics_fails_alone_and_the_next_one_runs() {
        let saves = Saves::start();
        let failed = tauri::async_runtime::block_on(saves.run(|| -> u8 { panic!("on purpose") }));
        assert_eq!(failed.unwrap_err().code, ErrorCode::Unexpected);
        assert_eq!(tauri::async_runtime::block_on(saves.run(|| 7)).unwrap(), 7);
    }
}
