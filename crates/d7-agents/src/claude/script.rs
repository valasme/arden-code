//! A Claude Code that plays a script, for tests (ADR 0038): it checks each frame the driver writes
//! against the frame it expects, and plays its own frames back when the script says so, as T3
//! Code's replay fixtures do.

use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Barrier, Condvar, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::launch::{Connection, LaunchError, Launcher, Start};

/// How long a script waits for a frame it expects before it gives up.
const PATIENCE: Duration = Duration::from_secs(10);

/// One step of a script.
#[derive(Debug, Clone)]
pub enum Step {
    /// The driver writes a frame that holds everything in this one.
    Expect(Value),
    /// Claude Code writes this frame.
    Play(Value),
    /// Claude Code answers the last request the driver made: this response, with its id.
    Answer(Value),
    /// Claude Code writes a line as it is.
    PlayLine(String),
    /// Claude Code ends, with nothing more written.
    End,
    /// Claude Code's input breaks, as when it is going away: each write fails from now on, while
    /// what it writes still reaches the driver.
    CloseInput,
    /// Claude Code waits here until the test waits at the same barrier, so that the test can act
    /// while this start is held.
    Wait(Arc<Barrier>),
    /// The driver lets Claude Code go, closing its input, before the script's patience runs out;
    /// whatever it writes meanwhile is kept. Claude Code ends then.
    LetGo,
}

/// The usual start: the driver's `initialize`, and Claude Code's answer.
pub fn handshake() -> Vec<Step> {
    vec![
        Step::Expect(
            serde_json::json!({ "type": "control_request", "request": { "subtype": "initialize" } }),
        ),
        Step::Answer(
            serde_json::json!({ "type": "control_response", "response": { "subtype": "success" } }),
        ),
    ]
}

/// How far each script that was started has played: the step it is at, until it is over.
#[derive(Default)]
struct Progress {
    /// For each script started, in turn, the step it waits at, or none once it is over.
    at: Mutex<Vec<Option<usize>>>,
    /// Signalled whenever a script moves on.
    moved: Condvar,
}

impl Progress {
    fn set(&self, script: usize, step: Option<usize>) {
        let mut at = self.at.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(slot) = at.get_mut(script) {
            *slot = step;
        }
        self.moved.notify_all();
    }
}

/// What a scripted Claude Code is asked to start with, and what goes wrong.
pub struct Scripted {
    /// The script for each start, in turn.
    scripts: Mutex<VecDeque<Result<Vec<Step>, LaunchError>>>,
    /// What each start was asked for.
    pub starts: Mutex<Vec<Start>>,
    /// Every frame the driver wrote, in order.
    pub written: Arc<Mutex<Vec<Value>>>,
    /// What did not go as the script said.
    pub failures: Arc<Mutex<Vec<String>>>,
    /// How far each script has played.
    progress: Arc<Progress>,
    /// How long a script waits for a frame it expects.
    patience: Duration,
}

impl Default for Scripted {
    fn default() -> Self {
        Self {
            scripts: Mutex::default(),
            starts: Mutex::default(),
            written: Arc::default(),
            failures: Arc::default(),
            progress: Arc::default(),
            patience: PATIENCE,
        }
    }
}

impl Scripted {
    pub fn new(scripts: Vec<Result<Vec<Step>, LaunchError>>) -> Self {
        Self {
            scripts: Mutex::new(scripts.into()),
            ..Self::default()
        }
    }

    /// Waits this long, not ten seconds, for each frame a script expects.
    #[must_use]
    pub fn with_patience(mut self, patience: Duration) -> Self {
        self.patience = patience;
        self
    }

    /// Fails the test with what did not go as the script said. A script plays on a thread of its
    /// own, so this first waits for every script that was started to play its last step, or to
    /// fail one: a step still waiting is not yet a step that went well.
    pub fn assert_followed(&self) {
        let deadline = Instant::now() + self.patience + Duration::from_secs(2);
        let progress = &self.progress;
        let mut at = progress.at.lock().unwrap_or_else(PoisonError::into_inner);
        while at.iter().any(Option::is_some) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            at = progress
                .moved
                .wait_timeout(at, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        let waiting: Vec<String> = at
            .iter()
            .enumerate()
            .filter_map(|(script, step)| {
                step.map(|step| format!("script {script} is still waiting at step {step}"))
            })
            .collect();
        drop(at);
        let mut failures = self
            .failures
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        failures.extend(waiting);
        assert!(failures.is_empty(), "{failures:#?}");
    }
}

impl Launcher for Scripted {
    fn launch(&self, start: &Start) -> Result<Connection, LaunchError> {
        self.starts
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(start.clone());
        let steps = self
            .scripts
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .pop_front()
            .unwrap_or_else(|| Err(LaunchError::Failed("no script left".into())))?;
        let (to_claude, from_driver) = mpsc::channel::<Vec<u8>>();
        let input_closed = Arc::new(AtomicBool::new(false));
        let (to_driver, from_claude) = mpsc::channel::<Vec<u8>>();
        let written = Arc::clone(&self.written);
        let failures = Arc::clone(&self.failures);
        let progress = Arc::clone(&self.progress);
        let script = {
            let mut at = progress.at.lock().unwrap_or_else(PoisonError::into_inner);
            at.push(Some(0));
            at.len() - 1
        };
        let player = Player {
            input_closed: Arc::clone(&input_closed),
            patience: self.patience,
            written,
            failures,
            progress,
            script,
        };
        thread::spawn(move || player.play(&steps, &from_driver, to_driver));
        Ok(Connection {
            input: Box::new(Pipe {
                to_claude,
                closed: input_closed,
            }),
            output: Box::new(Reading {
                chunks: from_claude,
                current: VecDeque::new(),
            }),
            process: None,
        })
    }
}

/// Whether `actual` holds everything in `expected`: every key of an object, every item of a list.
fn holds(actual: &Value, expected: &Value) -> bool {
    match (actual, expected) {
        (Value::Object(actual), Value::Object(expected)) => expected
            .iter()
            .all(|(key, value)| actual.get(key).is_some_and(|found| holds(found, value))),
        _ => actual == expected,
    }
}

/// The lines the driver writes, one at a time.
struct Lines<'a> {
    chunks: &'a Receiver<Vec<u8>>,
    pending: Vec<u8>,
}

impl Lines<'_> {
    fn next(&mut self, patience: Duration) -> Result<String, RecvTimeoutError> {
        loop {
            if let Some(end) = self.pending.iter().position(|&byte| byte == b'\n') {
                let line: Vec<u8> = self.pending.drain(..=end).collect();
                return Ok(String::from_utf8_lossy(&line).trim_end().to_owned());
            }
            let chunk = self.chunks.recv_timeout(patience)?;
            self.pending.extend(chunk);
        }
    }
}

/// Whether a frame is the driver's request for a session's name (ADR 0050).
fn asks_for_a_name(frame: &Value) -> bool {
    frame["request"]["subtype"] == "generate_session_title"
}

/// The next frame the driver writes for an `Expect` step. A request for the session's name is
/// kept but passed over unless the step expects one: most scripts are not about names, and the
/// driver does not wait for the answer.
fn next_expected(
    lines: &mut Lines<'_>,
    expected: &Value,
    written: &Mutex<Vec<Value>>,
    patience: Duration,
) -> Option<Value> {
    loop {
        let line = lines.next(patience).ok()?;
        let actual: Value = serde_json::from_str(&line).unwrap_or(Value::String(line));
        if asks_for_a_name(&actual) && !asks_for_a_name(expected) {
            written
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(actual);
            continue;
        }
        return Some(actual);
    }
}

/// One script playing, and where it reports what it does.
struct Player {
    /// Whether Claude Code's input broke ([`Step::CloseInput`]).
    input_closed: Arc<AtomicBool>,
    patience: Duration,
    written: Arc<Mutex<Vec<Value>>>,
    failures: Arc<Mutex<Vec<String>>>,
    progress: Arc<Progress>,
    /// Which script this is, in the order they were started.
    script: usize,
}

impl Player {
    fn play(&self, steps: &[Step], from_driver: &Receiver<Vec<u8>>, to_driver: Sender<Vec<u8>>) {
        let mut lines = Lines {
            chunks: from_driver,
            pending: Vec::new(),
        };
        let stays = play_steps(self, steps, &mut lines, &to_driver);
        self.progress.set(self.script, None);
        if !stays {
            // Claude Code ended, or a step failed: what it writes ends here.
            return;
        }
        // The script is over: Claude Code stays, and keeps what the driver writes, until the
        // driver lets it go.
        while let Ok(line) = lines.next(Duration::from_secs(3600)) {
            let actual: Value = serde_json::from_str(&line).unwrap_or(Value::String(line));
            self.written
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(actual);
        }
        drop(to_driver);
    }
}

/// Plays the steps, until they are played or one fails. Whether Claude Code stays afterwards: not
/// when the script ends it, or a step failed.
fn play_steps(
    player: &Player,
    steps: &[Step],
    lines: &mut Lines<'_>,
    to_driver: &Sender<Vec<u8>>,
) -> bool {
    let written = &*player.written;
    let fail = |text: String| {
        player
            .failures
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(text);
    };
    let mut last_request = String::new();
    let send = |frame: &Value| {
        let _ = to_driver.send(format!("{frame}\n").into_bytes());
    };
    for (number, step) in steps.iter().enumerate() {
        player.progress.set(player.script, Some(number));
        match step {
            Step::Expect(expected) => {
                let Some(actual) = next_expected(lines, expected, written, player.patience) else {
                    fail(format!("step {number}: the driver never wrote {expected}"));
                    return false;
                };
                if actual["type"] == "control_request" {
                    last_request = actual["request_id"].as_str().unwrap_or_default().to_owned();
                }
                written
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(actual.clone());
                if !holds(&actual, expected) {
                    fail(format!("step {number}: expected {expected}, got {actual}"));
                }
            }
            Step::Play(frame) => send(frame),
            Step::Answer(response) => {
                let mut response = response.clone();
                response["response"]["request_id"] = Value::String(last_request.clone());
                send(&response);
            }
            Step::PlayLine(line) => {
                let _ = to_driver.send(format!("{line}\n").into_bytes());
            }
            Step::End => return false,
            Step::CloseInput => player.input_closed.store(true, Ordering::Release),
            Step::Wait(barrier) => {
                barrier.wait();
            }
            Step::LetGo => loop {
                match lines.next(player.patience) {
                    Ok(line) => {
                        let actual: Value =
                            serde_json::from_str(&line).unwrap_or(Value::String(line));
                        written
                            .lock()
                            .unwrap_or_else(PoisonError::into_inner)
                            .push(actual);
                    }
                    Err(RecvTimeoutError::Disconnected) => return false,
                    Err(RecvTimeoutError::Timeout) => {
                        fail(format!(
                            "step {number}: the driver never let Claude Code go"
                        ));
                        return false;
                    }
                }
            },
        }
    }
    true
}

/// What the driver writes, sent to the script, until its input breaks.
struct Pipe {
    to_claude: Sender<Vec<u8>>,
    closed: Arc<AtomicBool>,
}

impl Write for Pipe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.closed.load(Ordering::Acquire) {
            return Err(io::Error::from(io::ErrorKind::BrokenPipe));
        }
        self.to_claude
            .send(buf.to_vec())
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// What the script writes, read by the driver. It ends when the script ends.
struct Reading {
    chunks: Receiver<Vec<u8>>,
    current: VecDeque<u8>,
}

impl Read for Reading {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.current.is_empty() {
            match self.chunks.recv() {
                Ok(chunk) => self.current.extend(chunk),
                Err(_) => return Ok(0),
            }
        }
        let count = buf.len().min(self.current.len());
        for (slot, byte) in buf.iter_mut().zip(self.current.drain(..count)) {
            *slot = byte;
        }
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use std::panic::{self, AssertUnwindSafe};
    use std::path::PathBuf;

    use serde_json::json;

    use super::super::launch::Conversation;
    use super::*;
    use crate::model::PermissionMode;

    fn start() -> Start {
        Start {
            folder: PathBuf::from("."),
            conversation: Conversation::Listing,
            model: None,
            effort: None,
            permission_mode: PermissionMode::default(),
            allow_bypass: false,
            added_folders: Vec::new(),
        }
    }

    /// What `assert_followed` panicked with, or none when it passed.
    fn check(scripted: &Scripted) -> Option<String> {
        panic::catch_unwind(AssertUnwindSafe(|| scripted.assert_followed()))
            .err()
            .map(|payload| {
                payload
                    .downcast_ref::<String>()
                    .cloned()
                    .unwrap_or_default()
            })
    }

    // The script plays on a thread of its own, so a step it is still waiting for has not failed
    // yet when the test checks it. The check waits for the script, and does not pass early.
    #[test]
    fn a_step_still_waiting_when_the_test_checks_fails_the_check() {
        let scripted = Scripted::new(vec![Ok(vec![Step::Expect(json!({ "type": "never" }))])])
            .with_patience(Duration::from_millis(200));
        let _connection = scripted.launch(&start()).expect("a connection");

        let failure = check(&scripted).expect("the check fails");

        assert!(failure.contains("never wrote"), "{failure}");
    }

    #[test]
    fn a_script_played_to_its_end_passes_the_check() {
        let scripted = Scripted::new(vec![Ok(vec![
            Step::Expect(json!({ "type": "hello" })),
            Step::Play(json!({ "type": "hello back" })),
        ])])
        .with_patience(Duration::from_millis(200));
        let mut connection = scripted.launch(&start()).expect("a connection");

        connection
            .input
            .write_all(b"{\"type\":\"hello\"}\n")
            .expect("written");

        assert_eq!(check(&scripted), None);
    }
}
