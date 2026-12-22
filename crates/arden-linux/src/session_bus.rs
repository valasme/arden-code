//! The desktop's session bus (D-Bus), which a start gives a limit to answer (ADR 0112).
//!
//! GTK and Tauri's window library each connect to the session bus as the app starts, and each waits
//! for its answer for as long as it takes. A bus that takes the connection and never answers would
//! hold the app there for ever, before its window and before its log. So the app asks first, with a
//! limit, and when no answer comes it starts itself again at an address where nothing is:
//! everything that wants the bus is then told at once that there is none, and goes on without it.

use std::env;
use std::ffi::OsString;
use std::fmt;
use std::io;
use std::os::unix::process::CommandExt;
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use zbus::blocking::Connection;
use zbus::blocking::connection::Builder;

/// How long the session bus has to answer. It answers in milliseconds, even as the desktop starts;
/// past this, the person is looking at a window that does not come.
pub const PATIENCE: Duration = Duration::from_secs(5);

/// How long whatever is on the bus has to answer a call made over the connection, the bus itself
/// included. A copy of the app that still starts, or is busy, has this long to take a launch.
pub const CALL_PATIENCE: Duration = Duration::from_secs(10);

/// The variable that says where the session bus is.
const ADDRESS_VARIABLE: &str = "DBUS_SESSION_BUS_ADDRESS";

/// An address nothing is at. It is a well-formed one, so every library fails to connect to it
/// rather than looking for the bus elsewhere.
const NOWHERE: &str = "unix:path=/nonexistent/arden-code-runs-without-d-bus";

/// The variable that says this start goes without the session bus because the bus did not answer.
/// It keeps where the bus was, or nothing when [`ADDRESS_VARIABLE`] was not set.
const SILENT_VARIABLE: &str = "ARDEN_CODE_SILENT_BUS";

/// Why the session bus cannot be used.
#[derive(Debug)]
pub enum Unreachable {
    /// It did not answer in time. Anything else that asks it would wait as well.
    Silent,
    /// There is none, or it refused. Anything else that asks it is told so at once.
    Failed(String),
}

impl fmt::Display for Unreachable {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Silent => write!(
                formatter,
                "D-Bus did not answer within {} seconds",
                PATIENCE.as_secs()
            ),
            Self::Failed(why) => write!(formatter, "D-Bus could not be reached: {why}"),
        }
    }
}

impl From<zbus::Error> for Unreachable {
    fn from(error: zbus::Error) -> Self {
        match &error {
            zbus::Error::InputOutput(why) if why.kind() == io::ErrorKind::TimedOut => Self::Silent,
            _ => Self::Failed(error.to_string()),
        }
    }
}

/// Connects to the session bus, waiting for its answer for at most [`PATIENCE`]. Every call made
/// over the connection is given up on after [`CALL_PATIENCE`].
///
/// # Errors
///
/// Returns why the session bus cannot be used.
pub(crate) fn connect() -> Result<Connection, Unreachable> {
    match connect_with(Builder::session, PATIENCE) {
        // This start was made to go without the bus: what it is told now is not the reason.
        Err(Unreachable::Failed(_)) if env::var_os(SILENT_VARIABLE).is_some() => {
            Err(Unreachable::Silent)
        }
        answer => answer,
    }
}

/// Connects to the bus `at` names, waiting for its answer for at most `limit`. The library has no
/// limit of its own for connecting, so a thread does it, which is left behind when time runs out.
fn connect_with(
    at: impl FnOnce() -> zbus::Result<Builder<'static>> + Send + 'static,
    limit: Duration,
) -> Result<Connection, Unreachable> {
    let (answered, answer) = mpsc::channel();
    thread::Builder::new()
        .name("session-bus".to_owned())
        .spawn(move || {
            answered.send(at().and_then(|bus| bus.method_timeout(CALL_PATIENCE).build()))
        })
        .map_err(|error| Unreachable::Failed(error.to_string()))?;
    Ok(answer
        .recv_timeout(limit)
        .map_err(|_| Unreachable::Silent)??)
}

/// Whether this start already goes without the session bus, because the bus did not answer.
#[must_use]
pub fn is_left_out() -> bool {
    env::var_os(SILENT_VARIABLE).is_some()
}

/// Starts this program again in this process, with the same arguments, without the session bus.
/// It returns only when that fails. The process is replaced, rather than its environment changed,
/// because the environment must not change once threads run, and connecting starts some.
#[must_use]
pub fn start_again_without() -> io::Error {
    let program = match env::current_exe() {
        Ok(program) => program,
        Err(error) => return error,
    };
    let mut arguments = env::args_os();
    let name = arguments
        .next()
        .unwrap_or_else(|| program.clone().into_os_string());
    Command::new(program)
        .arg0(name)
        .args(arguments)
        .env(
            SILENT_VARIABLE,
            env::var_os(ADDRESS_VARIABLE).unwrap_or_default(),
        )
        .env(ADDRESS_VARIABLE, NOWHERE)
        .exec()
}

/// Gives the session bus back to `program`, which this start starts to replace it, when this one
/// goes without: the bus may answer by then.
pub fn give_back(program: &mut Command) {
    give_back_from(env::var_os(SILENT_VARIABLE), program);
}

fn give_back_from(silent: Option<OsString>, program: &mut Command) {
    let Some(address) = silent else {
        return;
    };
    program.env_remove(SILENT_VARIABLE);
    if address.is_empty() {
        program.env_remove(ADDRESS_VARIABLE);
    } else {
        program.env(ADDRESS_VARIABLE, address);
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::os::unix::net::UnixListener;
    use std::time::Instant;

    use super::*;

    /// The variables `program` is started with a value of its own for, or without when it has none.
    fn changes(program: &Command) -> Vec<(&str, Option<&str>)> {
        program
            .get_envs()
            .map(|(name, value)| (name.to_str().unwrap(), value.and_then(OsStr::to_str)))
            .collect()
    }

    #[test]
    fn a_bus_that_takes_the_connection_and_never_answers_is_given_up_on_in_time() {
        let folder = tempfile::tempdir().unwrap();
        let socket = folder.path().join("bus");
        let _listener = UnixListener::bind(&socket).unwrap();
        let address = format!("unix:path={}", socket.display());
        let asked = Instant::now();

        let answer = connect_with(
            move || Builder::address(address.as_str()),
            Duration::from_millis(200),
        );

        assert!(matches!(answer, Err(Unreachable::Silent)), "{answer:?}");
        assert!(asked.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn nothing_waits_at_the_address_a_start_without_the_bus_is_given() {
        let answer = connect_with(|| Builder::address(NOWHERE), Duration::from_secs(5));

        assert!(matches!(answer, Err(Unreachable::Failed(_))), "{answer:?}");
    }

    #[test]
    fn a_start_that_replaces_one_without_the_bus_is_given_the_bus_back() {
        let mut program = Command::new("arden-code");

        give_back_from(Some("unix:path=/run/user/1000/bus".into()), &mut program);

        assert_eq!(
            changes(&program),
            [
                ("ARDEN_CODE_SILENT_BUS", None),
                (
                    "DBUS_SESSION_BUS_ADDRESS",
                    Some("unix:path=/run/user/1000/bus")
                ),
            ]
        );
    }

    #[test]
    fn a_bus_that_had_no_address_is_given_back_without_one() {
        let mut program = Command::new("arden-code");

        give_back_from(Some(OsString::new()), &mut program);

        assert_eq!(
            changes(&program),
            [
                ("ARDEN_CODE_SILENT_BUS", None),
                ("DBUS_SESSION_BUS_ADDRESS", None),
            ]
        );
    }

    #[test]
    fn a_start_with_the_bus_leaves_the_next_one_as_it_is() {
        let mut program = Command::new("arden-code");

        give_back_from(None, &mut program);

        assert_eq!(changes(&program), []);
    }
}
