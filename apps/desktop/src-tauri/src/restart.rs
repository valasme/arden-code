//! Starting the app again: to finish a reset, for a setting that needs it, and when the web engine
//! is gone.
//!
//! A new start must not touch the app's files until the old one has ended, and with it everything
//! it started: its web engine goes on writing to its folder for a moment after the app has ended.
//! So the old start hands the new one its identity and the identities of everything it started,
//! read while it still runs, and the new one waits for those whole trees before anything else
//! ([`wait_for_previous`]). Read later, they would be lost: once a process ends, Linux hands what it
//! started to another parent.
//!
//! Tauri's own restart is not used. It starts the new process from inside its event loop with
//! nothing handed over, and under `tauri dev` the process it ends is the one the dev server belongs
//! to (see `restarter`).

use std::ffi::OsString;
use std::io;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::platform::process::{self, Identity};
use tauri::AppHandle;

use crate::{launch, restarter};

/// The variable that hands a new start the identities of the one it replaces and of everything that
/// one started, separated by commas.
const RESTARTED_FROM_VARIABLE: &str = "ARDEN_CODE_RESTARTED_FROM";

/// How long a new start waits for the old one. The web engine needs a fraction of a second; past
/// this, something holds on, and the start goes on. If that is the old app itself, the start ends
/// there: only one copy of the app holds its folders (ADR 0112).
const PATIENCE: Duration = Duration::from_secs(10);

/// Whether the app should start again once it has stopped.
static REQUESTED: AtomicBool = AtomicBool::new(false);

/// Stops the app and starts it again. Nothing stops when this program could not be started again,
/// such as when it was removed or replaced while it ran: the error says why, and the app goes on.
///
/// # Errors
///
/// Returns why this program could not be started again.
pub fn request(app: &AppHandle) -> io::Result<()> {
    check()?;
    tracing::info!("Arden Code is starting again");
    REQUESTED.store(true, Ordering::Relaxed);
    app.exit(0);
    Ok(())
}

/// Whether this program can be started again, for what must not begin when it cannot.
///
/// # Errors
///
/// Returns why this program could not be started again.
pub fn check() -> io::Result<()> {
    can_start(&std::env::current_exe()?)
}

/// Whether the program at `program` is there to be started.
fn can_start(program: &Path) -> io::Result<()> {
    if std::fs::metadata(program)?.is_file() {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("{} is not a program", program.display()),
        ))
    }
}

/// Ends this process once the app has stopped, with `code`, or starts the app again when that was
/// asked for. A start that fails ends it with a failure code, so whatever started the app can tell.
pub fn finish(code: i32) -> ! {
    if !REQUESTED.load(Ordering::Relaxed) {
        std::process::exit(code);
    }
    if restarter::runs_this() {
        // The restarter starts the app again once this process has ended.
        std::process::exit(restarter::RESTART_EXIT_CODE);
    }
    if let Err(error) = start_again() {
        tracing::error!(%error, "could not start Arden Code again");
        std::process::exit(1);
    }
    std::process::exit(0);
}

/// Starts this program again, handing over this process's identity and those of everything it
/// started.
fn start_again() -> io::Result<()> {
    let mut held = vec![Identity::current()?];
    held.extend(process::descendants());
    this_program_again(&held)?.spawn().map(drop)
}

/// Whether this start replaces another one, which was asked to start again: then it opens the
/// session that was open, as the person did not leave it.
pub fn replaces_another() -> bool {
    std::env::var_os(RESTARTED_FROM_VARIABLE).is_some()
}

/// This program, with this process's arguments, to start again. `replaces` holds the start it
/// replaces and what that one started, which it waits for.
pub fn this_program_again(replaces: &[Identity]) -> io::Result<Command> {
    #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
    let mut again = program_again(
        &std::env::current_exe()?,
        std::env::args_os().skip(1),
        replaces,
    );
    #[cfg(target_os = "linux")]
    arden_linux::session_bus::give_back(&mut again);
    Ok(again)
}

/// `program` with `arguments`, to start again. A start that replaces another is not asked again
/// what the first one was asked to do once, such as to open a folder.
fn program_again(
    program: &Path,
    arguments: impl IntoIterator<Item = OsString>,
    replaces: &[Identity],
) -> Command {
    let mut again = Command::new(program);
    if replaces.is_empty() {
        again.args(arguments);
    } else {
        again.args(launch::without_requests(arguments));
        again.env(RESTARTED_FROM_VARIABLE, handed_over(replaces));
    }
    again
}

/// Identities as the text a new start is handed.
fn handed_over(identities: &[Identity]) -> String {
    identities
        .iter()
        .map(Identity::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

/// The identities in the text a new start was handed, or `None` when any of it is not one.
fn read_handed_over(text: &str) -> Option<Vec<Identity>> {
    text.split(',')
        .map(|identity| identity.parse().ok())
        .collect()
}

/// When this start replaces another, waits for that one and everything it started to end. Returns
/// `None` when it replaces none, and otherwise whether they ended in time, or the error when the
/// platform could not say.
pub fn wait_for_previous() -> Option<io::Result<bool>> {
    let previous = read_handed_over(&std::env::var(RESTARTED_FROM_VARIABLE).ok()?)?;
    Some(process::wait_for_trees(&previous, PATIENCE))
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;

    use super::*;

    fn arguments_of(program: &Command) -> Vec<&OsStr> {
        program.get_args().collect()
    }

    #[test]
    fn a_restart_starts_the_program_without_the_folder_it_was_asked_to_open() {
        let replaced: Identity = "10:100".parse().expect("an identity");
        let arguments = ["--open", "/home/ada/app"].map(std::ffi::OsString::from);

        let program = program_again(Path::new("/opt/arden-code"), arguments, &[replaced]);

        assert!(arguments_of(&program).is_empty());
        assert!(
            program
                .get_envs()
                .any(|(name, value)| name == RESTARTED_FROM_VARIABLE && value.is_some())
        );
    }

    #[test]
    fn a_first_run_by_the_restarter_keeps_the_folder_it_was_asked_to_open() {
        let arguments = ["--open", "/home/ada/app"].map(std::ffi::OsString::from);

        let program = program_again(Path::new("/opt/arden-code"), arguments, &[]);

        assert_eq!(arguments_of(&program), ["--open", "/home/ada/app"]);
    }

    #[test]
    fn a_program_that_is_no_longer_there_cannot_be_started_again() {
        let gone = std::env::temp_dir().join("arden-code-that-was-removed");

        assert!(can_start(&gone).is_err());
        assert!(can_start(&std::env::current_exe().expect("this test's program")).is_ok());
    }

    #[test]
    fn the_identities_handed_to_a_new_start_are_read_back_in_order() {
        let identities: Vec<Identity> = ["10:100", "11:110", "12:120"]
            .iter()
            .map(|text| text.parse().expect("an identity"))
            .collect();

        let text = handed_over(&identities);

        assert_eq!(text, "10:100,11:110,12:120");
        assert_eq!(read_handed_over(&text), Some(identities));
    }

    #[test]
    fn a_single_identity_is_handed_over_as_a_list_of_one() {
        let identity: Identity = "10:100".parse().expect("an identity");

        assert_eq!(read_handed_over("10:100"), Some(vec![identity]));
    }

    #[test]
    fn text_that_is_not_identities_is_ignored() {
        assert_eq!(read_handed_over("10:100,x"), None);
        assert_eq!(read_handed_over(""), None);
    }
}
