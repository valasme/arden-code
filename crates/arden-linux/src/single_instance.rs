//! One copy of the app in a desktop session (ADR 0112).
//!
//! The copy that runs owns a name on the session bus. A launch that finds the name taken hands
//! what it was asked to that copy and ends. Nothing here waits without limit, and a launch is never
//! dropped without a word: the copy that has the name either says it took the launch, or is gone,
//! and then this launch is the one that opens, or does not answer, and then the person is told.
//!
//! The name, the path and the call are those of Tauri's single-instance plugin, which the app used
//! before, so a launch and a running copy of different versions reach each other.

use std::env;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use arden_core::APP_IDENTIFIER;
use zbus::blocking::Connection;
use zbus::fdo::RequestNameFlags;

use crate::session_bus::{self, Unreachable};

/// The interface the running copy answers on.
const INTERFACE: &str = "org.SingleInstance.DBus";

/// The call with which a launch hands itself over.
const HAND_OVER: &str = "ExecuteCallback";

/// How long to wait before asking for the name again when the copy that had it did not take the
/// launch because it is ending.
const PAUSE: Duration = Duration::from_millis(50);

/// What a launch was asked: its arguments, the program's name first, and the folder it was started
/// in, empty when that is not known.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub arguments: Vec<String>,
    pub working_dir: String,
}

impl Launch {
    /// The launch this process is.
    #[must_use]
    pub fn of_this_process() -> Self {
        Self {
            arguments: env::args_os()
                .map(|argument| argument.to_string_lossy().into_owned())
                .collect(),
            working_dir: env::current_dir()
                .ok()
                .and_then(|folder| folder.into_os_string().into_string().ok())
                .unwrap_or_default(),
        }
    }
}

/// What came of asking to be the one copy of the app.
#[derive(Debug)]
pub enum Claim {
    /// No other copy runs: this one is it, for as long as the process lives.
    Only(OnlyCopy),
    /// Another copy runs, and took the launch.
    HandedOver,
    /// Another copy runs, and did not take the launch in time.
    NotTaken,
}

/// Asks to be the one copy of the app, or hands `launch` to the copy that runs.
///
/// # Errors
///
/// Returns why the session bus could not say whether another copy runs.
pub fn claim(launch: &Launch) -> Result<Claim, Unreachable> {
    claim_on(session_bus::connect()?, launch, session_bus::CALL_PATIENCE)
}

/// Asks on `bus`, whose calls are answered or given up on within `limit`.
fn claim_on(bus: Connection, launch: &Launch, limit: Duration) -> Result<Claim, Unreachable> {
    let name = format!("{APP_IDENTIFIER}.SingleInstance");
    let path = format!("/{}", name.replace('.', "/"));
    let asked = Instant::now();
    let (queue, launches) = mpsc::channel();
    // Launches are answered for before the name is this copy's, so none can come too early.
    bus.object_server().at(path.as_str(), Desk { queue })?;
    loop {
        match bus.request_name_with_flags(name.as_str(), RequestNameFlags::DoNotQueue.into()) {
            Ok(_) => return Ok(Claim::Only(OnlyCopy { bus, launches })),
            Err(zbus::Error::NameTaken) => {}
            Err(error) => return Err(error.into()),
        }
        let taken = bus.call_method(
            Some(name.as_str()),
            path.as_str(),
            Some(INTERFACE),
            HAND_OVER,
            &(&launch.arguments, &launch.working_dir),
        );
        if taken.is_ok() {
            return Ok(Claim::HandedOver);
        }
        if asked.elapsed() >= limit {
            return Ok(Claim::NotTaken);
        }
        // The copy is ending, or has ended: the bus says so as soon as it is gone. The name is
        // free by then, or soon.
        thread::sleep(PAUSE);
    }
}

/// A launch that waits for this copy, and where to say whether it was taken.
type Waiting = (Launch, Sender<bool>);

/// Where other launches hand themselves over.
struct Desk {
    queue: Sender<Waiting>,
}

#[zbus::interface(name = "org.SingleInstance.DBus")]
impl Desk {
    /// Answers once the launch was taken, so that no answer means what it says.
    fn execute_callback(&self, argv: Vec<String>, cwd: String) -> zbus::fdo::Result<()> {
        let launch = Launch {
            arguments: argv,
            working_dir: cwd,
        };
        let (answer, taken) = mpsc::channel();
        if self.queue.send((launch, answer)).is_ok() && taken.recv() == Ok(true) {
            Ok(())
        } else {
            Err(zbus::fdo::Error::Failed("the app is ending".to_owned()))
        }
    }
}

/// This process as the one copy of the app. Other launches wait until [`OnlyCopy::receive`].
#[derive(Debug)]
pub struct OnlyCopy {
    bus: Connection,
    launches: Receiver<Waiting>,
}

impl OnlyCopy {
    /// Has `open` do what each other launch was asked, one at a time on a thread of its own, for as
    /// long as the process lives. `open` returns whether it did; the launch hears nothing until
    /// then.
    ///
    /// # Errors
    ///
    /// Returns an error when the thread cannot be started.
    pub fn receive(self, open: impl Fn(Launch) -> bool + Send + 'static) -> std::io::Result<()> {
        thread::Builder::new()
            .name("other-launches".to_owned())
            .spawn(move || {
                let Self { bus, launches } = self;
                for (launch, answer) in launches {
                    let _ = answer.send(open(launch));
                }
                drop(bus);
            })
            .map(drop)
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::process::{Child, Command, Stdio};

    use tempfile::TempDir;
    use zbus::blocking::connection::Builder;

    use super::*;

    /// A session bus of a test's own.
    struct Bus {
        daemon: Child,
        address: String,
        _folder: TempDir,
    }

    impl Bus {
        fn start() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let mut daemon = Command::new("dbus-daemon")
                .args(["--session", "--nofork", "--nopidfile", "--print-address"])
                .arg(format!("--address=unix:dir={}", folder.path().display()))
                .stdout(Stdio::piped())
                .spawn()
                .expect("dbus-daemon, which the tests need");
            let mut address = String::new();
            BufReader::new(daemon.stdout.take().unwrap())
                .read_line(&mut address)
                .unwrap();
            Self {
                daemon,
                address: address.trim().to_owned(),
                _folder: folder,
            }
        }

        /// Launches the app, whose calls are given up on after `limit`.
        fn launch(&self, arguments: &[&str], limit: Duration) -> Claim {
            let bus = Builder::address(self.address.as_str())
                .unwrap()
                .method_timeout(limit)
                .build()
                .unwrap();
            claim_on(bus, &launch(arguments), limit).unwrap()
        }
    }

    impl Drop for Bus {
        fn drop(&mut self) {
            let _ = self.daemon.kill();
            let _ = self.daemon.wait();
        }
    }

    fn launch(arguments: &[&str]) -> Launch {
        Launch {
            arguments: arguments.iter().map(ToString::to_string).collect(),
            working_dir: "/home/ada".to_owned(),
        }
    }

    const PLENTY: Duration = Duration::from_secs(10);

    #[test]
    fn a_second_launch_is_handed_to_the_copy_that_runs() {
        let bus = Bus::start();
        let Claim::Only(first) = bus.launch(&["arden-code"], PLENTY) else {
            panic!("the first launch is the only copy");
        };
        let (opened, launches) = mpsc::channel();
        first
            .receive(move |launch| opened.send(launch).is_ok())
            .unwrap();

        let second = bus.launch(&["arden-code", "--open", "/home/ada/app"], PLENTY);

        assert!(matches!(second, Claim::HandedOver), "{second:?}");
        assert_eq!(
            launches.recv().unwrap(),
            launch(&["arden-code", "--open", "/home/ada/app"])
        );
    }

    #[test]
    fn a_launch_that_comes_while_the_first_copy_still_starts_waits_for_it() {
        let bus = Bus::start();
        let Claim::Only(first) = bus.launch(&["arden-code"], PLENTY) else {
            panic!("the first launch is the only copy");
        };

        let second = thread::scope(|scope| {
            let second = scope.spawn(|| bus.launch(&["arden-code"], PLENTY));
            thread::sleep(Duration::from_millis(200));
            assert!(!second.is_finished(), "nothing has taken the launch yet");
            first.receive(|_| true).unwrap();
            second.join().unwrap()
        });

        assert!(matches!(second, Claim::HandedOver), "{second:?}");
    }

    #[test]
    fn a_copy_that_does_not_answer_is_given_up_on_in_time() {
        let bus = Bus::start();
        let Claim::Only(_first) = bus.launch(&["arden-code"], PLENTY) else {
            panic!("the first launch is the only copy");
        };
        let asked = Instant::now();

        let second = bus.launch(&["arden-code"], Duration::from_millis(300));

        assert!(matches!(second, Claim::NotTaken), "{second:?}");
        assert!(asked.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_launch_that_a_copy_does_not_take_as_it_ends_becomes_the_only_copy() {
        let bus = Bus::start();
        let Claim::Only(first) = bus.launch(&["arden-code"], PLENTY) else {
            panic!("the first launch is the only copy");
        };

        let second = thread::scope(|scope| {
            let second = scope.spawn(|| bus.launch(&["arden-code"], PLENTY));
            thread::sleep(Duration::from_millis(200));
            assert!(!second.is_finished(), "the first copy still has the name");
            first.bus.close().unwrap();
            second.join().unwrap()
        });

        assert!(matches!(second, Claim::Only(_)), "{second:?}");
    }
}
