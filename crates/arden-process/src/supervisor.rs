//! Starting programs, keeping them in the job, and giving each its own log.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError, mpsc};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::command::{self, Arg, SpawnError};
use crate::job::{Job, Tree};
use crate::resolve::Resolved;

/// How much of a program's output [`Supervisor::run`] keeps in memory. The log has all of it.
const CAPTURE_LIMIT: usize = 64 * 1024;
/// How much of a program's standard output [`Supervisor::run_in`] keeps: enough for a catalog of
/// thousands of plugins (2.1 MB for 3,561, ADR 0053).
const OUTPUT_LIMIT: usize = 64 * 1024 * 1024;
/// How long to wait for a program's output to drain after it has ended.
const DRAIN_TIME: Duration = Duration::from_millis(500);

/// A program that was started.
#[derive(Debug)]
pub struct Started {
    pub child: Child,
    /// The file that holds everything the program wrote.
    pub log: PathBuf,
}

/// A program started with its input and output held by Arden Code, such as an agent that speaks a
/// protocol over them (ADR 0038).
#[derive(Debug)]
pub struct Piped {
    pub child: Child,
    /// What Arden Code writes to the program.
    pub input: ChildStdin,
    /// What the program writes back.
    pub output: ChildStdout,
    /// The file that holds what the program wrote as errors.
    pub log: PathBuf,
}

/// Whether what a program wrote was captured whole, and if not, why.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Capture {
    /// It wrote more than is kept, and the end was left out.
    pub truncated: bool,
    /// Its output was still held open, by a program it started, when the wait for it gave up.
    pub drain_incomplete: bool,
    /// Reading its output failed, with why.
    pub read_error: Option<String>,
}

impl Capture {
    /// Whether nothing it wrote is missing.
    #[must_use]
    pub fn is_whole(&self) -> bool {
        *self == Self::default()
    }

    /// Why it is not whole, to say in an error; nothing when it is.
    #[must_use]
    pub fn problem(&self) -> Option<String> {
        if let Some(error) = &self.read_error {
            Some(format!("its output could not be read: {error}"))
        } else if self.truncated {
            Some("it wrote more than is kept".to_owned())
        } else if self.drain_incomplete {
            Some("something it started still held its output".to_owned())
        } else {
            None
        }
    }
}

/// What a program run to its end did, its standard output apart from its errors.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Separated {
    /// The exit code, or nothing when the program was ended for taking too long.
    pub exit_code: Option<i32>,
    /// What it wrote on its standard output: its answer. A program run in a folder or privately
    /// never has it in its log.
    pub output: String,
    /// Whether `output` is all it wrote on its standard output.
    pub capture: Capture,
    /// What it wrote as errors, without the end when there was a great deal. The log has all of it.
    pub errors: String,
    pub timed_out: bool,
    pub log: PathBuf,
}

/// What a program run to its end with [`Supervisor::read_in`] did: what was made of its standard
/// output as it wrote it, apart from its errors.
#[derive(Debug)]
pub struct ReadOut<T> {
    /// The exit code, or nothing when the program was ended for taking too long.
    pub exit_code: Option<i32>,
    /// What the reader made of its standard output, or why its output was not read to its end.
    pub answer: Result<T, String>,
    /// What it wrote as errors, without the end when there was a great deal. The log has all of it.
    pub errors: String,
    pub timed_out: bool,
    pub log: PathBuf,
}

/// Starts programs for the app, all in one job so that they end when the app ends.
#[derive(Debug)]
pub struct Supervisor {
    job: Job,
    log_folder: PathBuf,
    sequence: AtomicU64,
}

/// A name that is safe in a file name.
fn file_safe(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' {
                character.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "program".to_owned()
    } else {
        cleaned
    }
}

impl Supervisor {
    /// A supervisor that writes the logs of the programs it starts into `log_folder`.
    ///
    /// # Errors
    ///
    /// Returns an error when the job cannot be made.
    pub fn new(log_folder: impl Into<PathBuf>) -> io::Result<Self> {
        Ok(Self {
            job: Job::new()?,
            log_folder: log_folder.into(),
            sequence: AtomicU64::new(0),
        })
    }

    /// Makes the log file of a new program, with a line that says what was started. Text that
    /// came from a person or an agent is not written: it may be private.
    fn open_log(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
    ) -> io::Result<(File, PathBuf)> {
        fs::create_dir_all(&self.log_folder)?;
        let seconds = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs());
        let sequence = self.sequence.fetch_add(1, Ordering::Relaxed);
        let path = self
            .log_folder
            .join(format!("{}-{seconds}-{sequence}.log", file_safe(name)));
        let mut file = File::create_new(&path)?;
        let literal: Vec<&str> = args
            .iter()
            .filter_map(|arg| match arg {
                Arg::Literal(text) => Some(*text),
                Arg::Untrusted(_) => None,
            })
            .collect();
        let hidden = args.len() - literal.len();
        let program_name = program
            .path
            .file_name()
            .map_or_else(|| "program".into(), |file_name| file_name.to_string_lossy());
        writeln!(
            file,
            "# Arden Code started {program_name} with {} (and {hidden} argument(s) not written here)",
            literal.join(" ")
        )?;
        Ok((file, path))
    }

    /// Starts a program with its output going to a log of its own, and puts it in the job.
    ///
    /// # Errors
    ///
    /// Returns an error when the arguments are not allowed for this kind of program, or when the
    /// program cannot be started or cannot be put in the job (it is then ended).
    pub fn spawn(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
    ) -> Result<Started, SpawnError> {
        let mut command = command::build(program, args)?;
        let (log, path) = self
            .open_log(name, program, args)
            .map_err(|error| SpawnError::Io(error.to_string()))?;
        let errors = log
            .try_clone()
            .map_err(|error| SpawnError::Io(error.to_string()))?;
        command
            .stdin(Stdio::null())
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(errors));
        // A program that is not in the job would outlive the app. It is not allowed to exist.
        let (child, _tree) = self
            .job
            .start(command)
            .map_err(|error| SpawnError::Io(error.to_string()))?;
        Ok(Started { child, log: path })
    }

    /// Starts a program whose input and output Arden Code holds, in `folder`, with the variables
    /// named in `without` left out of its environment and those in `with` set, and puts it in the
    /// job. What it writes as errors goes to its log. What it writes on its output does not: for
    /// an agent, that is the conversation itself (ADR 0038).
    ///
    /// # Errors
    ///
    /// Returns an error when the arguments are not allowed for this kind of program, or when the
    /// program cannot be started or cannot be put in the job (it is then ended).
    pub fn spawn_piped(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
        folder: &Path,
        without: &[&str],
        with: &[(&str, &str)],
    ) -> Result<Piped, SpawnError> {
        let mut command = command::build(program, args)?;
        let (log, path) = self
            .open_log(name, program, args)
            .map_err(|error| SpawnError::Io(error.to_string()))?;
        command
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(log));
        for variable in without {
            command.env_remove(variable);
        }
        for (variable, value) in with {
            command.env(variable, value);
        }
        let (mut child, _tree) = self
            .job
            .start(command)
            .map_err(|error| SpawnError::Io(error.to_string()))?;
        let (Some(input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(SpawnError::Io(
                "the program's input and output could not be opened".into(),
            ));
        };
        Ok(Piped {
            child,
            input,
            output,
            log: path,
        })
    }

    /// Runs a program until it ends or takes longer than `timeout`, and returns what it wrote, its
    /// answer apart from its errors, both of which its log has.
    ///
    /// # Errors
    ///
    /// Returns an error when the program cannot be started, as [`Supervisor::spawn`] does.
    pub fn run(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
        timeout: Duration,
    ) -> Result<Separated, SpawnError> {
        self.run_with(name, program, args, timeout, true)
    }

    /// Runs a program as [`Supervisor::run`] does, but leaves what it wrote out of its log, which
    /// only says that it was withheld: for a program whose answer can hold private details, such
    /// as the email of the account an agent is signed in to. Its errors come back apart from its
    /// answer, for saying why it failed.
    ///
    /// # Errors
    ///
    /// Returns an error when the program cannot be started, as [`Supervisor::spawn`] does.
    pub fn run_private(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
        timeout: Duration,
    ) -> Result<Separated, SpawnError> {
        self.run_with(name, program, args, timeout, false)
    }

    /// Runs a program in `folder`, with the variables named in `without` left out of its
    /// environment, until it ends or takes longer than `timeout`. Its standard output comes back
    /// apart from its errors and is never written to its log, which has its errors: for a program
    /// whose answer can hold secrets, such as the settings of an agent's plugins (ADR 0053).
    ///
    /// # Errors
    ///
    /// Returns an error when the program cannot be started, as [`Supervisor::spawn`] does.
    pub fn run_in(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
        folder: &Path,
        without: &[&str],
        timeout: Duration,
    ) -> Result<Separated, SpawnError> {
        let (mut child, tree, log, path) =
            self.start_private(name, program, args, folder, without)?;
        let log = Arc::new(Mutex::new(log));
        let output = Arc::new(Mutex::new(Captured::default()));
        let errors = Arc::new(Mutex::new(Captured::default()));
        let readers = Arc::new(AtomicUsize::new(0));
        if let Some(stream) = child.stdout.take() {
            copy_in_background(stream, None, &output, OUTPUT_LIMIT, &readers);
        }
        if let Some(stream) = child.stderr.take() {
            copy_in_background(stream, Some(&log), &errors, CAPTURE_LIMIT, &readers);
        }
        let (exit_code, timed_out, drained) = wait_for(&mut child, &tree, timeout, &readers)?;
        let (output, capture) = finish(&output, drained);
        Ok(Separated {
            exit_code,
            output,
            capture,
            errors: finish(&errors, drained).0,
            timed_out,
            log: path,
        })
    }

    /// Runs a program in `folder`, as [`Supervisor::run_in`] does, giving its standard output to
    /// `read` as it writes it, byte for byte, so that nothing holds more of it than `read` keeps.
    /// What `read` leaves is read to its end, so the program never waits to write it.
    ///
    /// # Errors
    ///
    /// Returns an error when the program cannot be started, as [`Supervisor::spawn`] does.
    #[allow(clippy::too_many_arguments)]
    pub fn read_in<T: Send + 'static>(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
        folder: &Path,
        without: &[&str],
        timeout: Duration,
        read: impl FnOnce(&mut dyn BufRead) -> T + Send + 'static,
    ) -> Result<ReadOut<T>, SpawnError> {
        let (mut child, tree, log, path) =
            self.start_private(name, program, args, folder, without)?;
        let log = Arc::new(Mutex::new(log));
        let errors = Arc::new(Mutex::new(Captured::default()));
        let readers = Arc::new(AtomicUsize::new(0));
        let (answered, answer) = mpsc::channel();
        if let Some(stream) = child.stdout.take() {
            readers.fetch_add(1, Ordering::AcqRel);
            let readers = Arc::clone(&readers);
            thread::spawn(move || {
                let mut stream = BufReader::new(stream);
                let made = read(&mut stream);
                let rest = io::copy(&mut stream, &mut io::sink());
                let _ = answered.send(match rest {
                    Ok(_) => Ok(made),
                    Err(error) => Err(format!("its output could not be read: {error}")),
                });
                readers.fetch_sub(1, Ordering::AcqRel);
            });
        }
        if let Some(stream) = child.stderr.take() {
            copy_in_background(stream, Some(&log), &errors, CAPTURE_LIMIT, &readers);
        }
        let (exit_code, timed_out, drained) = wait_for(&mut child, &tree, timeout, &readers)?;
        let answer = if drained {
            answer
                .try_recv()
                .unwrap_or_else(|_| Err("its output could not be read".to_owned()))
        } else {
            Err("something it started still held its output".to_owned())
        };
        Ok(ReadOut {
            exit_code,
            answer,
            errors: finish(&errors, drained).0,
            timed_out,
            log: path,
        })
    }

    fn run_with(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
        timeout: Duration,
        logged: bool,
    ) -> Result<Separated, SpawnError> {
        let command = command::build(program, args)?;
        let (mut log, path) = self
            .open_log(name, program, args)
            .map_err(|error| SpawnError::Io(error.to_string()))?;
        if !logged {
            let _ = writeln!(log, "(what the program writes is not kept here)");
        }
        let (mut child, tree) = self.start_captured(command)?;

        let log = logged.then(|| Arc::new(Mutex::new(log)));
        let output = Arc::new(Mutex::new(Captured::default()));
        let errors = Arc::new(Mutex::new(Captured::default()));
        let readers = Arc::new(AtomicUsize::new(0));
        if let Some(stream) = child.stdout.take() {
            copy_in_background(stream, log.as_ref(), &output, CAPTURE_LIMIT, &readers);
        }
        if let Some(stream) = child.stderr.take() {
            copy_in_background(stream, log.as_ref(), &errors, CAPTURE_LIMIT, &readers);
        }
        let (exit_code, timed_out, drained) = wait_for(&mut child, &tree, timeout, &readers)?;
        let (output, capture) = finish(&output, drained);
        Ok(Separated {
            exit_code,
            output,
            capture,
            errors: finish(&errors, drained).0,
            timed_out,
            log: path,
        })
    }

    /// Starts a program with no input and both its outputs piped to Arden Code, and puts it in
    /// the job.
    /// Starts a program in `folder`, as [`Supervisor::run_in`] and [`Supervisor::read_in`] do: with
    /// the variables named in `without` left out of its environment, and a log that keeps its
    /// errors only. Answers the program, its tree, the log and the log's path.
    fn start_private(
        &self,
        name: &str,
        program: &Resolved,
        args: &[Arg],
        folder: &Path,
        without: &[&str],
    ) -> Result<(Child, Tree, File, PathBuf), SpawnError> {
        let mut command = command::build(program, args)?;
        let (mut log, path) = self
            .open_log(name, program, args)
            .map_err(|error| SpawnError::Io(error.to_string()))?;
        let _ = writeln!(
            log,
            "(what the program writes on its output is not kept here)"
        );
        command.current_dir(folder);
        for variable in without {
            command.env_remove(variable);
        }
        let (child, tree) = self.start_captured(command)?;
        Ok((child, tree, log, path))
    }

    fn start_captured(
        &self,
        mut command: std::process::Command,
    ) -> Result<(Child, Tree), SpawnError> {
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        self.job
            .start(command)
            .map_err(|error| SpawnError::Io(error.to_string()))
    }

    /// Ends every program the supervisor started, with what they started, now: for when the app
    /// is about to end, and its own end would leave some running (ADR 0058).
    pub fn end_all(&self) {
        self.job.end();
    }

    /// The folder the logs of the programs go to.
    #[must_use]
    pub fn log_folder(&self) -> &Path {
        &self.log_folder
    }
}

/// Waits for a program to end, ending it and everything it started once it has taken longer than
/// `timeout`, then for what is left in its pipes. A program it started that is still running and
/// still holds them is ended too: the program is done, and what it left behind would keep the
/// pipes open for ever. Answers its exit code, whether it was ended, and whether its pipes were
/// read to their end.
fn wait_for(
    child: &mut Child,
    tree: &Tree,
    timeout: Duration,
    readers: &AtomicUsize,
) -> Result<(Option<i32>, bool, bool), SpawnError> {
    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() >= timeout => {
                timed_out = true;
                tree.end();
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(10)),
            Err(error) => {
                tree.end();
                let _ = child.kill();
                let _ = child.wait();
                return Err(SpawnError::Io(error.to_string()));
            }
        }
    };
    // What a program that has ended still has in its pipes arrives a moment later.
    let mut whole = drained(readers, DRAIN_TIME);
    if !whole {
        // A program it started holds them open.
        tree.end();
        whole = drained(readers, DRAIN_TIME);
    }
    Ok((status.and_then(|status| status.code()), timed_out, whole))
}

/// Waits for every reader to reach the end of its stream, for at most `patience`. Returns whether
/// they all did.
fn drained(readers: &AtomicUsize, patience: Duration) -> bool {
    let started = Instant::now();
    loop {
        if readers.load(Ordering::Acquire) == 0 {
            return true;
        }
        if started.elapsed() >= patience {
            return false;
        }
        thread::sleep(Duration::from_millis(5));
    }
}

/// What a stream produced, as far as it is kept.
#[derive(Default)]
struct Captured {
    bytes: Vec<u8>,
    truncated: bool,
    read_error: Option<String>,
}

/// The text of what a stream produced, and whether it is whole, given whether it was read to its
/// end.
fn finish(captured: &Mutex<Captured>, drained: bool) -> (String, Capture) {
    let captured = captured.lock().unwrap_or_else(PoisonError::into_inner);
    (
        String::from_utf8_lossy(&captured.bytes).into_owned(),
        Capture {
            truncated: captured.truncated,
            drain_incomplete: !drained,
            read_error: captured.read_error.clone(),
        },
    )
}

/// Copies everything a stream produces to the log and to a buffer, up to `limit` bytes, on a
/// thread of its own, noting whether it kept everything.
fn copy_in_background(
    mut stream: impl Read + Send + 'static,
    log: Option<&Arc<Mutex<File>>>,
    captured: &Arc<Mutex<Captured>>,
    limit: usize,
    readers: &Arc<AtomicUsize>,
) {
    let log = log.map(Arc::clone);
    let captured = Arc::clone(captured);
    let readers = Arc::clone(readers);
    readers.fetch_add(1, Ordering::AcqRel);
    thread::spawn(move || {
        let mut chunk = [0_u8; 4096];
        loop {
            let count = match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => {
                    captured
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .read_error = Some(error.to_string());
                    break;
                }
            };
            let bytes = &chunk[..count];
            if let Some(log) = &log {
                let _ = log
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .write_all(bytes);
            }
            let mut kept = captured.lock().unwrap_or_else(PoisonError::into_inner);
            let room = limit.saturating_sub(kept.bytes.len());
            if count > room {
                kept.truncated = true;
            }
            kept.bytes.extend_from_slice(&bytes[..count.min(room)]);
        }
        readers.fetch_sub(1, Ordering::AcqRel);
    });
}

#[cfg(all(test, windows))]
mod tests {
    use std::ffi::OsStr;
    use std::fs;

    use super::*;
    use crate::resolve::{ProgramKind, resolve, resolve_from_environment};

    fn system(name: &str) -> Resolved {
        resolve_from_environment(name).unwrap_or_else(|| panic!("{name} is part of Windows"))
    }

    fn supervisor() -> (Supervisor, tempfile::TempDir) {
        let logs = tempfile::tempdir().expect("a temporary folder");
        (
            Supervisor::new(logs.path().join("agents")).expect("a supervisor"),
            logs,
        )
    }

    /// A program that runs for a minute unless something ends it.
    fn long_running() -> (Resolved, Vec<Arg>) {
        (
            system("ping"),
            vec![
                Arg::Literal("-n"),
                Arg::Literal("60"),
                Arg::Literal("127.0.0.1"),
            ],
        )
    }

    #[test]
    fn a_private_run_returns_what_the_program_wrote_and_keeps_it_out_of_the_log() {
        let (supervisor, _logs) = supervisor();

        let done = supervisor
            .run_private(
                "cmd",
                &system("cmd"),
                &[
                    Arg::Literal("/c"),
                    Arg::Untrusted("echo ada@example.com".into()),
                ],
                Duration::from_secs(20),
            )
            .expect("the program runs");

        assert!(done.output.contains("ada@example.com"), "{}", done.output);
        let log = fs::read_to_string(&done.log).expect("the log");
        assert!(!log.contains("ada@example.com"), "{log}");
        assert!(log.contains("not kept here"), "{log}");
    }

    #[test]
    fn runs_a_program_and_returns_what_it_wrote() {
        let (supervisor, _logs) = supervisor();

        let done = supervisor
            .run(
                "cmd",
                &system("cmd"),
                &[
                    Arg::Literal("/c"),
                    Arg::Untrusted("echo hello from a child".into()),
                ],
                Duration::from_secs(20),
            )
            .expect("the program runs");

        assert_eq!(done.exit_code, Some(0));
        assert!(!done.timed_out);
        assert!(
            done.output.contains("hello from a child"),
            "{}",
            done.output
        );
    }

    #[test]
    fn everything_a_program_writes_goes_to_a_log_of_its_own() {
        let (supervisor, _logs) = supervisor();
        let cmd = system("cmd");
        let say = |text: &str| {
            supervisor
                .run(
                    "Claude Code",
                    &cmd,
                    &[Arg::Literal("/c"), Arg::Untrusted(format!("echo {text}"))],
                    Duration::from_secs(20),
                )
                .expect("the program runs")
        };

        let first = say("first words");
        let second = say("second words");

        assert_ne!(first.log, second.log);
        assert!(first.log.starts_with(supervisor.log_folder()));
        let name = first.log.file_name().expect("a file").to_string_lossy();
        assert!(
            name.starts_with("claude-code-") && name.ends_with(".log"),
            "{name}"
        );
        let text = fs::read_to_string(&first.log).expect("the log");
        assert!(text.contains("first words") && !text.contains("second words"));
        assert!(text.starts_with("# Arden Code started cmd.exe"), "{text}");
        // What a person typed is not written into the log's first line.
        assert!(
            !text
                .lines()
                .next()
                .unwrap_or_default()
                .contains("first words")
        );
    }

    #[test]
    fn a_program_that_takes_too_long_is_ended() {
        let (supervisor, _logs) = supervisor();
        let (ping, args) = long_running();
        let started = Instant::now();

        let done = supervisor
            .run("ping", &ping, &args, Duration::from_millis(300))
            .expect("the program starts");

        assert!(done.timed_out);
        assert_eq!(done.exit_code, None);
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_program_runs_in_the_folder_given_without_the_variables_left_out() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");

        let done = supervisor
            .run_in(
                "cmd",
                &system("cmd"),
                &[Arg::Literal("/c"), Arg::Literal("cd & echo %OS%")],
                folder.path(),
                &["OS"],
                Duration::from_secs(20),
            )
            .expect("the program runs");

        let lines: Vec<&str> = done.output.lines().collect();
        assert_eq!(done.exit_code, Some(0));
        assert_eq!(
            fs::canonicalize(lines[0]).expect("a folder"),
            fs::canonicalize(folder.path()).expect("a folder")
        );
        assert_eq!(lines[1], "%OS%", "the variable was left out");
    }

    #[test]
    fn a_program_run_in_a_folder_keeps_its_output_apart_from_its_errors_and_out_of_the_log() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");

        let done = supervisor
            .run_in(
                "cmd",
                &system("cmd"),
                &[
                    Arg::Literal("/c"),
                    Arg::Untrusted("echo token-1234& echo trouble 1>&2".into()),
                ],
                folder.path(),
                &[],
                Duration::from_secs(20),
            )
            .expect("the program runs");

        assert_eq!(done.output.trim(), "token-1234");
        assert_eq!(done.errors.trim(), "trouble");
        let log = fs::read_to_string(&done.log).expect("the log");
        assert!(log.contains("trouble"), "{log}");
        assert!(!log.contains("token-1234"), "{log}");
        assert!(log.contains("not kept here"), "{log}");
    }

    #[test]
    fn a_program_run_in_a_folder_returns_a_long_output_whole() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");

        let done = supervisor
            .run_in(
                "cmd",
                &system("cmd"),
                &[
                    Arg::Literal("/c"),
                    Arg::Literal("for /l %i in (1,1,20000) do @echo line %i"),
                ],
                folder.path(),
                &[],
                Duration::from_secs(60),
            )
            .expect("the program runs");

        assert!(done.output.len() > CAPTURE_LIMIT, "{}", done.output.len());
        assert_eq!(done.output.lines().last(), Some("line 20000"));
    }

    #[test]
    fn a_program_run_in_a_folder_that_takes_too_long_is_ended() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let (ping, args) = long_running();
        let started = Instant::now();

        let done = supervisor
            .run_in(
                "ping",
                &ping,
                &args,
                folder.path(),
                &[],
                Duration::from_millis(300),
            )
            .expect("the program starts");

        assert!(done.timed_out);
        assert_eq!(done.exit_code, None);
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_program_in_the_job_ends_when_the_supervisor_is_closed() {
        let (supervisor, _logs) = supervisor();
        let (ping, args) = long_running();
        let mut started = supervisor
            .spawn("ping", &ping, &args)
            .expect("the program starts");
        thread::sleep(Duration::from_millis(300));
        assert!(
            started.child.try_wait().expect("the state").is_none(),
            "the program is running"
        );

        // This is what happens when Arden Code ends, however it ends: its handle to the job closes.
        drop(supervisor);

        let deadline = Instant::now() + Duration::from_secs(10);
        let mut ended = false;
        while Instant::now() < deadline {
            if started.child.try_wait().expect("the state").is_some() {
                ended = true;
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert!(ended, "Windows ended the program with the job");
    }

    /// Everything a piped program writes, once it has ended.
    fn everything_written(piped: Piped) -> String {
        let Piped {
            mut child,
            input,
            mut output,
            ..
        } = piped;
        drop(input);
        let mut text = String::new();
        output.read_to_string(&mut text).expect("its output");
        child.wait().expect("it ends");
        text
    }

    #[test]
    fn a_piped_program_reads_what_arden_code_writes_and_answers_on_its_output() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let mut piped = supervisor
            .spawn_piped("sort", &system("sort"), &[], folder.path(), &[], &[])
            .expect("the program starts");

        piped
            .input
            .write_all(b"pear\r\napple\r\n")
            .expect("it reads");

        assert_eq!(everything_written(piped), "apple\r\npear\r\n");
    }

    #[test]
    fn a_piped_program_runs_in_the_folder_it_was_given_without_the_variables_left_out() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let piped = supervisor
            .spawn_piped(
                "cmd",
                &system("cmd"),
                &[Arg::Literal("/c"), Arg::Literal("cd & echo %OS%")],
                folder.path(),
                &["OS"],
                &[],
            )
            .expect("the program starts");

        let written = everything_written(piped);
        let lines: Vec<&str> = written.lines().collect();

        assert_eq!(
            fs::canonicalize(lines[0]).expect("a folder"),
            fs::canonicalize(folder.path()).expect("a folder")
        );
        assert_eq!(lines[1], "%OS%", "the variable was left out");
    }

    #[test]
    fn a_piped_program_has_the_variables_it_was_given() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let piped = supervisor
            .spawn_piped(
                "cmd",
                &system("cmd"),
                &[Arg::Literal("/c"), Arg::Literal("echo %ARDEN_GIVEN%")],
                folder.path(),
                &[],
                &[("ARDEN_GIVEN", "1")],
            )
            .expect("the program starts");

        assert_eq!(everything_written(piped).trim_end(), "1");
    }

    #[test]
    fn what_a_piped_program_writes_as_errors_goes_to_its_log() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let piped = supervisor
            .spawn_piped(
                "cmd",
                &system("cmd"),
                &[Arg::Literal("/c"), Arg::Literal("echo trouble 1>&2")],
                folder.path(),
                &[],
                &[],
            )
            .expect("the program starts");
        let log = piped.log.clone();

        assert_eq!(
            everything_written(piped),
            "",
            "errors are not on its output"
        );
        let text = fs::read_to_string(log).expect("the log");
        assert!(text.starts_with("# Arden Code started cmd.exe"), "{text}");
        assert!(text.contains("trouble"), "{text}");
    }

    #[test]
    fn a_piped_program_ends_when_the_supervisor_is_closed() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let (ping, args) = long_running();
        let mut piped = supervisor
            .spawn_piped("ping", &ping, &args, folder.path(), &[], &[])
            .expect("the program starts");

        drop(supervisor);

        let deadline = Instant::now() + Duration::from_secs(10);
        while piped.child.try_wait().expect("the state").is_none() {
            assert!(
                Instant::now() < deadline,
                "Windows ended the program with the job"
            );
            thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn a_piped_script_never_gets_untrusted_text() {
        let (supervisor, _logs) = supervisor();
        let bin = tempfile::tempdir().expect("a temporary folder");
        fs::write(bin.path().join("claude.cmd"), "@echo off\r\necho %*\r\n").expect("a script");
        let script = Resolved {
            path: bin.path().join("claude.cmd"),
            kind: ProgramKind::Script,
        };

        let refused = supervisor.spawn_piped(
            "claude",
            &script,
            &[Arg::Untrusted("& calc.exe".into())],
            bin.path(),
            &[],
            &[],
        );

        assert!(matches!(refused, Err(SpawnError::UnsafeArguments)));
    }

    /// The file that marks a folder as one [`helper_that_starts_a_program`] works in, and says
    /// whether it waits for the program it starts (`wait`) or ends at once (`leave`).
    const MARK: &str = "arden-helper";
    /// The file the helper writes the number of the program it started to.
    const GRANDCHILD: &str = "grandchild";

    /// This test program, run as [`helper_that_starts_a_program`].
    fn helper() -> (Resolved, Vec<Arg>) {
        (
            Resolved {
                path: std::env::current_exe().expect("this test program"),
                kind: ProgramKind::Executable,
            },
            vec![
                Arg::Literal("--exact"),
                Arg::Literal("supervisor::tests::helper_that_starts_a_program"),
                Arg::Literal("--ignored"),
            ],
        )
    }

    /// A process, opened to be waited for, so its number cannot mean another one meanwhile.
    struct Watched(std::os::windows::io::OwnedHandle);

    impl Watched {
        /// Waits for the file the helper writes, and opens the process it names.
        fn grandchild(folder: &Path) -> Self {
            use std::os::windows::io::FromRawHandle;

            use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};

            let file = folder.join(GRANDCHILD);
            let deadline = Instant::now() + Duration::from_secs(60);
            let id: u32 = loop {
                if let Some(id) = fs::read_to_string(&file)
                    .ok()
                    .and_then(|text| text.trim().parse().ok())
                {
                    break id;
                }
                assert!(
                    Instant::now() < deadline,
                    "the helper never started its program"
                );
                thread::sleep(Duration::from_millis(10));
            };
            // SAFETY: a plain request for a handle, owned from then on by `OwnedHandle`.
            #[allow(unsafe_code)]
            unsafe {
                let handle = OpenProcess(PROCESS_SYNCHRONIZE, false, id).expect("the process");
                Self(std::os::windows::io::OwnedHandle::from_raw_handle(handle.0))
            }
        }

        /// Waits for the process to end, for at most `timeout`. Returns whether it did.
        fn ends_within(&self, timeout: Duration) -> bool {
            use std::os::windows::io::AsRawHandle;

            use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
            use windows::Win32::System::Threading::WaitForSingleObject;

            let milliseconds = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX - 1);
            // SAFETY: the handle is open until `self` is dropped, and allows waiting.
            #[allow(unsafe_code)]
            let waited =
                unsafe { WaitForSingleObject(HANDLE(self.0.as_raw_handle()), milliseconds) };
            waited == WAIT_OBJECT_0
        }
    }

    #[test]
    fn what_a_program_that_ends_at_once_started_ends_with_the_job() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        fs::write(folder.path().join(MARK), "leave").expect("the mark");
        let (program, args) = helper();
        let mut piped = supervisor
            .spawn_piped("helper", &program, &args, folder.path(), &[], &[])
            .expect("the helper starts");
        let grandchild = Watched::grandchild(folder.path());
        piped.child.wait().expect("the helper ends at once");

        assert!(
            !grandchild.ends_within(Duration::ZERO),
            "the program it started outlives it"
        );
        drop(supervisor);

        assert!(
            grandchild.ends_within(Duration::from_secs(10)),
            "Windows ended the program the helper started with the job"
        );
    }

    #[test]
    fn a_program_that_takes_too_long_is_ended_with_what_it_started() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        fs::write(folder.path().join(MARK), "wait").expect("the mark");
        let (program, args) = helper();
        let watcher = {
            let folder = folder.path().to_path_buf();
            thread::spawn(move || Watched::grandchild(&folder))
        };

        let done = supervisor
            .run_in(
                "helper",
                &program,
                &args,
                folder.path(),
                &[],
                Duration::from_secs(10),
            )
            .expect("the helper starts");

        assert!(done.timed_out);
        assert!(
            watcher
                .join()
                .expect("the program it started")
                .ends_within(Duration::from_secs(10)),
            "what the helper started was ended with it"
        );
    }

    /// Run by the tests above in a folder they mark: starts a program that runs for two minutes,
    /// with this one's output, writes its number, and ends at once or waits for it.
    #[test]
    #[ignore = "run by the tests that start what a program started"]
    // Leaving the program running is what the helper is for.
    #[allow(clippy::zombie_processes)]
    fn helper_that_starts_a_program() {
        let Ok(mode) = fs::read_to_string(MARK) else {
            return;
        };
        let mut ping = std::process::Command::new("ping")
            .args(["-n", "120", "127.0.0.1"])
            .spawn()
            .expect("ping starts");
        fs::write(GRANDCHILD, ping.id().to_string()).expect("the number is written");
        if mode == "wait" {
            let _ = ping.wait();
        }
    }

    #[test]
    fn a_script_runs_with_arguments_arden_code_wrote_and_never_with_others() {
        let bin = tempfile::tempdir().expect("a temporary folder");
        fs::write(
            bin.path().join("codex.cmd"),
            "@echo off\r\necho codex-cli 9.9.9\r\n",
        )
        .expect("a script");
        let script = resolve(
            "codex",
            OsStr::new(&bin.path().display().to_string()),
            OsStr::new(".CMD"),
        )
        .expect("the script");
        assert_eq!(script.kind, ProgramKind::Script);
        let (supervisor, _logs) = supervisor();

        let done = supervisor
            .run(
                "codex",
                &script,
                &[Arg::Literal("--version")],
                Duration::from_secs(20),
            )
            .expect("the script runs");
        let refused = supervisor.run(
            "codex",
            &script,
            &[Arg::Untrusted("& calc.exe".into())],
            Duration::from_secs(20),
        );

        assert!(done.output.contains("codex-cli 9.9.9"), "{}", done.output);
        assert_eq!(refused.err(), Some(SpawnError::UnsafeArguments));
        // Nothing was started for the refused one, so it has no log.
        let logs = fs::read_dir(supervisor.log_folder())
            .expect("the folder")
            .count();
        assert_eq!(logs, 1);
    }

    #[test]
    fn a_program_that_does_not_exist_cannot_be_started() {
        let (supervisor, _logs) = supervisor();
        let missing = Resolved {
            path: PathBuf::from(r"C:\definitely\not\here.exe"),
            kind: ProgramKind::Executable,
        };

        assert!(matches!(
            supervisor.run("missing", &missing, &[], Duration::from_secs(5)),
            Err(SpawnError::Io(_))
        ));
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use std::fs;
    use std::path::Path;

    use super::*;
    use crate::resolve::ProgramKind;

    fn supervisor() -> (Supervisor, tempfile::TempDir) {
        let logs = tempfile::tempdir().expect("a temporary folder");
        (
            Supervisor::new(logs.path().join("agents")).expect("a supervisor"),
            logs,
        )
    }

    fn shell() -> Resolved {
        Resolved {
            path: PathBuf::from("/bin/sh"),
            kind: ProgramKind::Executable,
        }
    }

    /// Whether a process runs: it exists and has not ended.
    fn runs(pid: u32) -> bool {
        fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| {
            stat.rsplit_once(')')
                .and_then(|(_, rest)| rest.split_whitespace().next())
                .is_some_and(|state| state != "Z" && state != "X")
        })
    }

    /// Waits for a process to end, for at most a few seconds. Returns whether it did.
    fn ends(pid: u32) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if !runs(pid) {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// The number written to `file`.
    fn number_in(file: &Path) -> u32 {
        fs::read_to_string(file)
            .expect("the number was written")
            .trim()
            .parse()
            .expect("a number")
    }

    #[test]
    fn a_program_that_takes_too_long_is_ended_with_what_it_started() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("pid");
        let script = format!("sleep 60 & echo $! > '{}'; wait", file.display());

        let done = supervisor
            .run(
                "sh",
                &shell(),
                &[Arg::Literal("-c"), Arg::Untrusted(script)],
                Duration::from_millis(500),
            )
            .expect("the program starts");

        assert!(done.timed_out);
        assert!(ends(number_in(&file)), "what the program started was ended");
    }

    #[test]
    fn a_program_that_outlives_the_one_that_started_it_and_holds_its_output_is_ended() {
        let (supervisor, _logs) = supervisor();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("pid");
        let script = format!("sleep 60 & echo $! > '{}'", file.display());

        let done = supervisor
            .run_in(
                "sh",
                &shell(),
                &[Arg::Literal("-c"), Arg::Untrusted(script)],
                folder.path(),
                &[],
                Duration::from_secs(20),
            )
            .expect("the program runs");

        assert_eq!(done.exit_code, Some(0));
        assert!(!done.timed_out);
        assert!(ends(number_in(&file)), "the program left behind was ended");
    }
}

#[cfg(all(test, target_os = "linux"))]
mod capture_tests {
    use super::*;
    use crate::resolve::ProgramKind;

    fn supervisor() -> (Supervisor, tempfile::TempDir) {
        let logs = tempfile::tempdir().expect("a temporary folder");
        (
            Supervisor::new(logs.path().join("agents")).expect("a supervisor"),
            logs,
        )
    }

    fn run(script: &str) -> Separated {
        let (supervisor, _logs) = supervisor();
        supervisor
            .run(
                "sh",
                &Resolved {
                    path: PathBuf::from("/bin/sh"),
                    kind: ProgramKind::Executable,
                },
                &[Arg::Literal("-c"), Arg::Untrusted(script.to_owned())],
                Duration::from_secs(20),
            )
            .expect("the program runs")
    }

    #[test]
    fn what_a_program_wrote_whole_is_said_to_be_whole() {
        let done = run("echo hello");

        assert_eq!(done.capture, Capture::default());
        assert!(done.capture.is_whole());
    }

    #[test]
    fn a_run_keeps_what_a_program_writes_as_errors_apart_from_its_answer() {
        let done = run("echo 1.2.3; echo 'a warning' >&2");

        assert_eq!(done.output.trim(), "1.2.3");
        assert_eq!(done.errors.trim(), "a warning");
    }

    #[test]
    fn output_past_the_limit_is_said_to_be_cut() {
        let done = run(&format!("head -c {} /dev/zero", CAPTURE_LIMIT + 1));

        assert!(done.capture.truncated);
        assert!(!done.capture.is_whole());
        assert_eq!(done.output.len(), CAPTURE_LIMIT);
    }

    #[test]
    fn output_still_held_open_when_the_wait_gives_up_is_said_to_be_unfinished() {
        // `setsid` takes the sleep out of the program's group, so ending the tree does not end it,
        // and it holds the output open for a while.
        let done = run("setsid sleep 3 &");

        assert!(done.capture.drain_incomplete);
        assert!(!done.capture.is_whole());
    }
}

#[cfg(all(test, target_os = "linux"))]
mod reading_tests {
    use std::io::BufRead;

    use super::*;
    use crate::resolve::ProgramKind;

    fn read<T: Send + 'static>(
        script: &str,
        reader: impl FnOnce(&mut dyn BufRead) -> T + Send + 'static,
    ) -> ReadOut<T> {
        let logs = tempfile::tempdir().expect("a temporary folder");
        let supervisor = Supervisor::new(logs.path().join("agents")).expect("a supervisor");
        supervisor
            .read_in(
                "sh",
                &Resolved {
                    path: PathBuf::from("/bin/sh"),
                    kind: ProgramKind::Executable,
                },
                &[Arg::Literal("-c"), Arg::Untrusted(script.to_owned())],
                logs.path(),
                &[],
                Duration::from_secs(20),
                reader,
            )
            .expect("the program runs")
    }

    #[test]
    fn a_program_s_output_is_read_as_it_writes_it_byte_for_byte() {
        let done = read("printf 'bad\\377name\\0'; echo oops >&2", |output| {
            let mut bytes = Vec::new();
            output.read_to_end(&mut bytes).map(|_| bytes)
        });

        assert_eq!(done.exit_code, Some(0));
        assert!(!done.timed_out);
        assert_eq!(done.errors.trim(), "oops");
        let bytes = done.answer.expect("read whole").expect("no error");
        assert_eq!(bytes, b"bad\xffname\0");
    }

    #[test]
    fn what_the_reader_leaves_is_read_to_its_end_so_the_program_ends() {
        // Far more than a pipe holds: the program would wait for ever to write the rest.
        let done = read("head -c 10000000 /dev/zero; echo done >&2", |output| {
            let mut first = [0_u8; 4];
            output.read_exact(&mut first).map(|()| first)
        });

        assert_eq!(done.exit_code, Some(0));
        assert!(!done.timed_out);
        assert_eq!(done.errors.trim(), "done");
        assert_eq!(done.answer.expect("read").expect("no error"), [0; 4]);
    }

    #[test]
    fn output_still_held_open_when_the_wait_gives_up_has_no_answer() {
        let done = read("setsid sleep 3 &", |output| {
            let mut bytes = Vec::new();
            output.read_to_end(&mut bytes).map(|_| bytes)
        });

        assert!(done.answer.is_err(), "{:?}", done.answer);
    }
}
