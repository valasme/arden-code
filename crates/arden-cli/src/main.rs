//! The `arden-code` terminal command, as a program of its own: what Windows installs as
//! `bin\\arden-code.exe`. On Linux the app itself is the command (`is_terminal_request`), and this
//! program starts only an app [`arden_cli::APP_VARIABLE`] names. The work is in the library.

use std::io::Write;
use std::process::ExitCode;

fn main() -> ExitCode {
    let working_dir = std::env::current_dir();
    let outcome = arden_cli::run_with(std::env::args_os().skip(1), working_dir.as_deref(), || {
        arden_cli::standalone_app(
            &std::env::current_exe()?,
            std::env::var_os(arden_cli::APP_VARIABLE).map(Into::into),
        )
    });
    if !outcome.stdout.is_empty() {
        let _ = writeln!(std::io::stdout(), "{}", outcome.stdout.trim_end());
    }
    if !outcome.stderr.is_empty() {
        let _ = writeln!(std::io::stderr(), "{}", outcome.stderr.trim_end());
    }
    ExitCode::from(u8::try_from(outcome.exit_code).unwrap_or(1))
}
