//! Saving the window's state to a file and reading it back.

use std::fs;
use std::io;
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::Duration;

use crate::placement::WindowState;

/// Reads the saved state. A missing, damaged or nonsensical file means "nothing saved": the window
/// then opens at its default place, and the next save replaces the bad file.
#[must_use]
pub fn load(path: &Path) -> Option<WindowState> {
    let text = fs::read_to_string(path).ok()?;
    let state: WindowState = serde_json::from_str(&text).ok()?;
    let sensible = state.width > 0
        && state.height > 0
        && state.scale_factor.is_finite()
        && state.scale_factor > 0.0;
    sensible.then_some(state)
}

/// Writes the state safely: to a temporary file first, then renamed over the real one, so a crash
/// mid-write cannot leave a half-written file.
///
/// # Errors
///
/// Returns an error when the folder or file cannot be written.
pub fn save(path: &Path, state: &WindowState) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(state)?)?;
    fs::rename(&temporary, path)
}

/// Saves the window's state on a thread of its own, one save at a time, so a newer state is never
/// overwritten by an older one: a state that changes again within `delay` is saved once, with the
/// last change, and [`Saver::flush`] saves the latest at once, as the window closes.
pub struct Saver {
    messages: Sender<Message>,
}

enum Message {
    Changed(WindowState),
    /// Save what changed now, then answer.
    Flush(Sender<()>),
}

impl Saver {
    /// Starts the thread that calls `save` with each state to keep.
    pub fn start(delay: Duration, mut save: impl FnMut(&WindowState) + Send + 'static) -> Self {
        let (messages, received) = mpsc::channel();
        std::thread::spawn(move || {
            let mut changed = None;
            loop {
                // While nothing waits to be saved there is nothing to time.
                let message = if changed.is_some() {
                    received.recv_timeout(delay)
                } else {
                    received.recv().map_err(|_| RecvTimeoutError::Disconnected)
                };
                match message {
                    Ok(Message::Changed(state)) => changed = Some(state),
                    Ok(Message::Flush(answer)) => {
                        if let Some(state) = changed.take() {
                            save(&state);
                        }
                        let _ = answer.send(());
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        if let Some(state) = changed.take() {
                            save(&state);
                        }
                    }
                    Err(RecvTimeoutError::Disconnected) => {
                        if let Some(state) = changed.take() {
                            save(&state);
                        }
                        return;
                    }
                }
            }
        });
        Self { messages }
    }

    /// The window's state changed: it is saved once it has stayed so for the delay.
    pub fn changed(&self, state: WindowState) {
        let _ = self.messages.send(Message::Changed(state));
    }

    /// Saves the latest state now, after every save before it, and waits at most `within` for it.
    /// Answers whether it was saved in time.
    #[must_use]
    pub fn flush(&self, within: Duration) -> bool {
        let (answer, answered) = mpsc::channel();
        self.messages.send(Message::Flush(answer)).is_ok() && answered.recv_timeout(within).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::placement::WindowState;

    fn sample() -> WindowState {
        WindowState {
            x: -300,
            y: 40,
            width: 1400,
            height: 900,
            scale_factor: 1.25,
            maximized: true,
        }
    }

    #[test]
    fn saved_state_is_read_back_unchanged() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("window-state.json");

        save(&path, &sample()).unwrap();

        assert_eq!(load(&path), Some(sample()));
    }

    #[test]
    fn creates_missing_folders() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory
            .path()
            .join("a")
            .join("b")
            .join("window-state.json");

        save(&path, &sample()).unwrap();

        assert_eq!(load(&path), Some(sample()));
    }

    #[test]
    fn a_missing_file_means_no_saved_state() {
        let directory = tempfile::tempdir().unwrap();

        assert_eq!(load(&directory.path().join("nothing.json")), None);
    }

    #[test]
    fn a_damaged_file_is_ignored_instead_of_crashing_the_app() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("window-state.json");
        std::fs::write(&path, "{ this is not json").unwrap();

        assert_eq!(load(&path), None);
    }

    #[test]
    fn a_file_with_impossible_values_is_ignored() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("window-state.json");
        std::fs::write(
            &path,
            r#"{"x":0,"y":0,"width":0,"height":900,"scale_factor":1.0,"maximized":false}"#,
        )
        .unwrap();

        assert_eq!(load(&path), None);
    }

    #[test]
    fn saving_replaces_the_old_state_and_leaves_no_temporary_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("window-state.json");
        save(&path, &sample()).unwrap();
        let newer = WindowState { x: 5, ..sample() };

        save(&path, &newer).unwrap();

        assert_eq!(load(&path), Some(newer));
        let files: Vec<_> = std::fs::read_dir(directory.path()).unwrap().collect();
        assert_eq!(files.len(), 1);
    }

    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// A saver that keeps each state it saves, in order, instead of writing a file.
    fn recording(delay: Duration) -> (Saver, Arc<Mutex<Vec<i32>>>) {
        let written = Arc::new(Mutex::new(Vec::new()));
        let keep = Arc::clone(&written);
        let saver = Saver::start(delay, move |state: &WindowState| {
            keep.lock().unwrap().push(state.x);
        });
        (saver, written)
    }

    fn at(x: i32) -> WindowState {
        WindowState { x, ..sample() }
    }

    #[test]
    fn a_burst_of_changes_is_saved_once_with_the_last_of_them() {
        let (saver, written) = recording(Duration::from_millis(50));

        for x in 1..=5 {
            saver.changed(at(x));
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while written.lock().unwrap().is_empty() {
            assert!(Instant::now() < deadline, "never written");
            std::thread::sleep(Duration::from_millis(5));
        }

        assert_eq!(*written.lock().unwrap(), [5]);
    }

    #[test]
    fn flushing_saves_the_latest_change_before_it_answers() {
        let (saver, written) = recording(Duration::from_secs(60));
        saver.changed(at(1));
        saver.changed(at(2));

        assert!(saver.flush(Duration::from_secs(5)));

        assert_eq!(*written.lock().unwrap(), [2]);
    }

    #[test]
    fn flushing_with_nothing_changed_saves_nothing() {
        let (saver, written) = recording(Duration::from_secs(60));

        assert!(saver.flush(Duration::from_secs(5)));

        assert!(written.lock().unwrap().is_empty());
    }

    #[test]
    fn states_are_saved_in_the_order_they_changed() {
        let (saver, written) = recording(Duration::from_secs(60));

        saver.changed(at(1));
        assert!(saver.flush(Duration::from_secs(5)));
        saver.changed(at(2));
        assert!(saver.flush(Duration::from_secs(5)));
        assert!(
            saver.flush(Duration::from_secs(5)),
            "a second flush, as on close"
        );

        assert_eq!(*written.lock().unwrap(), [1, 2]);
    }

    #[test]
    fn flushing_gives_up_on_a_save_that_takes_too_long() {
        let saver = Saver::start(Duration::from_secs(60), |_: &WindowState| {
            std::thread::sleep(Duration::from_millis(500));
        });
        saver.changed(at(1));

        assert!(!saver.flush(Duration::from_millis(20)));
    }

    #[test]
    fn a_change_still_waiting_is_saved_when_the_saver_goes() {
        let (saver, written) = recording(Duration::from_secs(60));
        saver.changed(at(1));

        drop(saver);

        let deadline = Instant::now() + Duration::from_secs(5);
        while written.lock().unwrap().is_empty() {
            assert!(Instant::now() < deadline, "never written");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(*written.lock().unwrap(), [1]);
    }
}
