//! The `arden-code` terminal command (ADR 0021).
//!
//! On Windows the app is a window program: started from a terminal it cannot print to it. This
//! small console program can. Installed as `bin\arden-code.exe` and put on the user's `PATH`, it
//! opens the app (or brings the open one forward), opens a folder as a project, and prints its
//! version and help.
//!
//! On Linux a program can be both, and the package puts the app itself on `PATH` as `arden-code`,
//! so the app runs this library when it is started as the command ([`is_terminal_request`]).
//!
//! It never does the work itself: it starts the app with `--open <folder>`, apart from the
//! terminal, and the app's single-instance mechanism hands that to the copy that is already
//! running, if there is one.

pub mod path_env;
pub mod path_list;

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The name of the environment variable that tells the command where the app is. Tests use it;
/// an installed command finds the app next to its own folder.
pub const APP_VARIABLE: &str = "ARDEN_CODE_APP";

/// What the person asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Request {
    /// Open the app, or bring it forward.
    OpenApp,
    /// Open a folder as a project.
    OpenFolder(PathBuf),
    /// Print the version.
    Version,
    /// Print the help.
    Help,
    /// Used by the installer: put the command's folder on the user's `PATH`.
    AddToPath,
    /// Used by the installer: take the command's folder off the user's `PATH`.
    RemoveFromPath,
}

/// Why the arguments were refused, with what to tell the person and the exit code to end with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub message: String,
    pub exit_code: i32,
}

/// The help text.
#[must_use]
pub fn help() -> String {
    format!(
        "arden-code {version}\n\
         \n\
         Opens Arden Code, or a folder as a project, from the terminal.\n\
         \n\
         USAGE:\n\
         \x20   arden-code              Open Arden Code, or bring it forward\n\
         \x20   arden-code <FOLDER>     Open a folder as a project (arden-code . for this one)\n\
         \n\
         OPTIONS:\n\
         \x20   -h, --help              Print this help\n\
         \x20   -V, --version           Print the version\n",
        version = env!("CARGO_PKG_VERSION")
    )
}

/// The version line.
#[must_use]
pub fn version() -> String {
    format!("arden-code {}", env!("CARGO_PKG_VERSION"))
}

/// Removes the `\\?\` prefix that `canonicalize` puts on a path, which programs other than Rust
/// often cannot read. A network path (`\\?\UNC\server\share`) becomes `\\server\share`.
#[must_use]
pub fn plain_path(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// The folder an argument names, as a full path, when it exists and is a folder. A relative one
/// is read from `working_dir`, the folder the terminal is in, which may not be known.
fn folder(argument: &OsString, working_dir: Result<&Path, &io::Error>) -> Result<PathBuf, Refusal> {
    let refused = |message: String| Refusal {
        message: format!("arden-code: {message}"),
        exit_code: 1,
    };
    let given = Path::new(argument);
    let full = if given.is_absolute() {
        given.to_path_buf()
    } else {
        match working_dir {
            Ok(working_dir) => working_dir.join(given),
            Err(error) => {
                return Err(refused(format!(
                    "could not tell which folder the terminal is in, to find {}: {error}",
                    given.display()
                )));
            }
        }
    };
    match full.canonicalize() {
        // Arden Code keeps a project's folder as text.
        Ok(path) if path.is_dir() && path.to_str().is_none() => Err(refused(format!(
            "the name of the folder {} is not Unicode text, which Arden Code cannot keep",
            given.display()
        ))),
        Ok(path) if path.is_dir() => Ok(plain_path(&path)),
        Ok(_) => Err(refused(format!("{} is not a folder", given.display()))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Err(refused(format!(
            "the folder {} does not exist",
            given.display()
        ))),
        Err(error) => Err(refused(format!(
            "the folder {} cannot be opened: {error}",
            given.display()
        ))),
    }
}

/// Reads the arguments the command was started with, in the folder the terminal is in.
///
/// # Errors
///
/// As [`parse_from`].
pub fn parse(
    arguments: impl IntoIterator<Item = OsString>,
    working_dir: &Path,
) -> Result<Request, Refusal> {
    parse_from(arguments, Ok(working_dir))
}

/// Reads the arguments the command was started with. `--` ends the options: what follows is a
/// folder, even when its name starts with a dash. One folder at most is taken.
///
/// # Errors
///
/// Returns a [`Refusal`] for an option that does not exist, more than one folder, or a folder that
/// does not exist, cannot be reached, or is relative while the terminal's folder is not known.
pub fn parse_from(
    arguments: impl IntoIterator<Item = OsString>,
    working_dir: Result<&Path, &io::Error>,
) -> Result<Request, Refusal> {
    let mut named: Option<OsString> = None;
    let mut options_ended = false;
    for argument in arguments {
        if !options_ended {
            match argument.to_str() {
                Some("--") => {
                    options_ended = true;
                    continue;
                }
                Some("-h" | "--help") => return Ok(Request::Help),
                Some("-V" | "--version") => return Ok(Request::Version),
                Some(option @ ("--add-to-path" | "--remove-from-path")) => {
                    return installer_option(option);
                }
                Some(option) if option.starts_with('-') && option.len() > 1 => {
                    return Err(Refusal {
                        message: format!(
                            "arden-code: unknown option {option}\nTry 'arden-code --help'."
                        ),
                        exit_code: 2,
                    });
                }
                _ => {}
            }
        }
        if named.is_some() {
            return Err(Refusal {
                message: "arden-code: only one folder can be opened at a time".to_owned(),
                exit_code: 2,
            });
        }
        named = Some(argument);
    }
    match named {
        Some(argument) => Ok(Request::OpenFolder(folder(&argument, working_dir)?)),
        None => Ok(Request::OpenApp),
    }
}

/// An option only the Windows installer gives, to change the user's `PATH`: elsewhere there is no
/// such `PATH` to change, and the package manager puts the command where it belongs.
fn installer_option(option: &str) -> Result<Request, Refusal> {
    if !cfg!(windows) {
        return Err(Refusal {
            message: format!(
                "arden-code: {option} is for the installer, which works only on Windows"
            ),
            exit_code: 2,
        });
    }
    Ok(if option == "--add-to-path" {
        Request::AddToPath
    } else {
        Request::RemoveFromPath
    })
}

/// Whether the arguments the app was started with ask for the terminal command rather than the
/// window: any arguments at all, except the `--open <folder>` the command itself starts the app
/// with. Only Linux starts the app this way.
#[must_use]
pub fn is_terminal_request(arguments: &[OsString]) -> bool {
    arguments.first().is_some_and(|first| first != "--open")
}

/// Where the app is: next to the folder this command lives in (`bin\arden-code.exe` and
/// `arden-code.exe`), or where [`APP_VARIABLE`] says.
///
/// # Errors
///
/// Returns an error when the command cannot tell where it is.
#[cfg(windows)]
pub fn app_path() -> io::Result<PathBuf> {
    if let Some(path) = std::env::var_os(APP_VARIABLE) {
        return Ok(PathBuf::from(path));
    }
    let own = std::env::current_exe()?;
    own.parent()
        .and_then(Path::parent)
        .map(|install| install.join("arden-code.exe"))
        .ok_or_else(|| io::Error::other("the command is not inside the app's folder"))
}

/// Where the app is: this very program, which is the command too, or where [`APP_VARIABLE`] says.
///
/// # Errors
///
/// Returns an error when the program cannot tell where it is.
#[cfg(not(windows))]
pub fn app_path() -> io::Result<PathBuf> {
    match std::env::var_os(APP_VARIABLE) {
        Some(path) => Ok(PathBuf::from(path)),
        None => std::env::current_exe(),
    }
}

/// Where the app is, for this command when it runs as a program of its own (`arden-cli`) rather
/// than as the app. It must be another file than `own`, the command itself, or the command would
/// start itself again and again. On Windows it is next to the command's folder, unless
/// [`APP_VARIABLE`] says; on Linux the app is the command itself, so only [`APP_VARIABLE`] can say.
///
/// # Errors
///
/// Returns an error when no app is named, the one named is not a file, or it is the command.
pub fn standalone_app(own: &Path, given: Option<PathBuf>) -> io::Result<PathBuf> {
    #[cfg(windows)]
    let app = match given {
        Some(app) => app,
        None => own
            .parent()
            .and_then(Path::parent)
            .map(|install| install.join("arden-code.exe"))
            .ok_or_else(|| io::Error::other("the command is not inside the app's folder"))?,
    };
    #[cfg(not(windows))]
    let app = given.ok_or_else(|| {
        io::Error::other(format!(
            "on Linux the app itself is the arden-code command; set {APP_VARIABLE} to run this one"
        ))
    })?;
    if !app.is_file() {
        return Err(io::Error::other(format!(
            "Arden Code is not at {}",
            app.display()
        )));
    }
    let same = |path: &Path| path.canonicalize().ok();
    if same(&app).is_some() && same(&app) == same(own) {
        return Err(io::Error::other(
            "the command would start itself instead of Arden Code",
        ));
    }
    Ok(app)
}

/// Starts the app, apart from this terminal, with a folder to open when there is one. A copy that
/// is already running gets the folder instead, through its single-instance mechanism.
///
/// # Errors
///
/// Returns an error when the app cannot be started.
pub fn launch(app: &Path, folder: Option<&Path>) -> io::Result<()> {
    let mut command = Command::new(app);
    if let Some(folder) = folder {
        command.arg("--open").arg(folder);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // The app must outlive the terminal, and must not take its console.
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        use std::process::Stdio;
        // The app must outlive the terminal: it is in a group of its own, which the terminal's
        // Ctrl+C does not reach, and it does not write to the terminal.
        command
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
    }
    command.spawn().map(drop)
}

/// Runs the command with the given arguments, as the app, which it starts as found by
/// [`app_path`]. Says what to print and how to end.
#[must_use]
pub fn run(arguments: impl IntoIterator<Item = OsString>, working_dir: &Path) -> Outcome {
    run_with(arguments, Ok(working_dir), app_path)
}

/// Runs the command with the given arguments, in the folder the terminal is in when it is known,
/// starting the app `app` finds. Says what to print and how to end.
#[must_use]
pub fn run_with(
    arguments: impl IntoIterator<Item = OsString>,
    working_dir: Result<&Path, &io::Error>,
    app: impl FnOnce() -> io::Result<PathBuf>,
) -> Outcome {
    let request = match parse_from(arguments, working_dir) {
        Ok(request) => request,
        Err(refusal) => {
            return Outcome {
                stdout: String::new(),
                stderr: refusal.message,
                exit_code: refusal.exit_code,
            };
        }
    };
    let done = |stdout: String| Outcome {
        stdout,
        stderr: String::new(),
        exit_code: 0,
    };
    let failed = |error: &dyn std::fmt::Display| Outcome {
        stdout: String::new(),
        stderr: format!("arden-code: {error}"),
        exit_code: 1,
    };
    match request {
        Request::Help => done(help()),
        Request::Version => done(version()),
        Request::OpenApp | Request::OpenFolder(_) => {
            let folder = match &request {
                Request::OpenFolder(path) => Some(path.as_path()),
                _ => None,
            };
            match app().and_then(|app| launch(&app, folder)) {
                Ok(()) => done(String::new()),
                Err(error) => failed(&format!("could not start Arden Code: {error}")),
            }
        }
        Request::AddToPath | Request::RemoveFromPath => {
            let own = match std::env::current_exe() {
                Ok(path) => path,
                Err(error) => return failed(&error),
            };
            let Some(folder) = own.parent() else {
                return failed(&"the command is not inside a folder");
            };
            let result = if request == Request::AddToPath {
                path_env::add_to_user_path(folder)
            } else {
                path_env::remove_from_user_path(folder)
            };
            match result {
                Ok(()) => done(String::new()),
                Err(error) => failed(&format!("could not change the PATH: {error}")),
            }
        }
    }
}

/// What a run of the command prints, and how it ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn no_arguments_opens_the_app() {
        assert_eq!(parse(args(&[]), Path::new(".")), Ok(Request::OpenApp));
    }

    #[test]
    fn version_and_help_are_asked_for_in_both_spellings() {
        for flag in ["-V", "--version"] {
            assert_eq!(parse(args(&[flag]), Path::new(".")), Ok(Request::Version));
        }
        for flag in ["-h", "--help"] {
            assert_eq!(parse(args(&[flag]), Path::new(".")), Ok(Request::Help));
        }
    }

    #[test]
    fn the_installer_options_are_only_for_the_windows_installer() {
        for (flag, request) in [
            ("--add-to-path", Request::AddToPath),
            ("--remove-from-path", Request::RemoveFromPath),
        ] {
            let parsed = parse(args(&[flag]), Path::new("."));
            if cfg!(windows) {
                assert_eq!(parsed, Ok(request));
            } else {
                let refusal = parsed.expect_err("refused away from Windows");
                assert_eq!(refusal.exit_code, 2);
                assert!(
                    refusal.message.contains("only on Windows"),
                    "{}",
                    refusal.message
                );
            }
        }
    }

    #[test]
    fn a_folder_is_opened_by_its_full_path_wherever_it_was_named_from() {
        let root = tempfile::tempdir().expect("a temporary folder");
        fs::create_dir(root.path().join("project")).expect("a folder");

        let by_name = parse(args(&["project"]), root.path()).expect("a request");
        let by_dot = parse(args(&["."]), &root.path().join("project")).expect("a request");
        let by_full = parse(
            args(&[root.path().join("project").to_str().expect("text")]),
            Path::new("."),
        )
        .expect("a request");

        let expected = plain_path(&root.path().join("project").canonicalize().expect("a path"));
        assert_eq!(by_name, Request::OpenFolder(expected.clone()));
        assert_eq!(by_dot, Request::OpenFolder(expected.clone()));
        assert_eq!(by_full, Request::OpenFolder(expected));
    }

    #[test]
    fn a_folder_path_has_no_verbatim_prefix() {
        let root = tempfile::tempdir().expect("a temporary folder");

        let Ok(Request::OpenFolder(path)) = parse(args(&["."]), root.path()) else {
            panic!("a folder request");
        };

        assert!(
            !path.to_string_lossy().starts_with(r"\\?\"),
            "{}",
            path.display()
        );
    }

    #[test]
    fn a_folder_that_is_missing_or_is_a_file_is_refused_with_exit_code_1() {
        let root = tempfile::tempdir().expect("a temporary folder");
        fs::write(root.path().join("file.txt"), "x").expect("a file");

        let missing = parse(args(&["nowhere"]), root.path()).expect_err("refused");
        let file = parse(args(&["file.txt"]), root.path()).expect_err("refused");

        assert_eq!(missing.exit_code, 1);
        assert!(
            missing.message.contains("does not exist"),
            "{}",
            missing.message
        );
        assert_eq!(file.exit_code, 1);
        assert!(file.message.contains("is not a folder"), "{}", file.message);
    }

    #[test]
    fn an_unknown_option_and_a_second_folder_are_refused_with_exit_code_2() {
        let root = tempfile::tempdir().expect("a temporary folder");
        fs::create_dir(root.path().join("a")).expect("a folder");
        fs::create_dir(root.path().join("b")).expect("a folder");

        let unknown = parse(args(&["--frobnicate"]), root.path()).expect_err("refused");
        let two = parse(args(&["a", "b"]), root.path()).expect_err("refused");

        assert_eq!(unknown.exit_code, 2);
        assert!(unknown.message.contains("--frobnicate") && unknown.message.contains("--help"));
        assert_eq!(two.exit_code, 2);
    }

    #[test]
    fn after_two_dashes_a_name_that_starts_with_a_dash_is_a_folder() {
        let root = tempfile::tempdir().expect("a temporary folder");
        fs::create_dir(root.path().join("-odd")).expect("a folder");
        fs::create_dir(root.path().join("--help")).expect("a folder");

        let odd = parse(args(&["--", "-odd"]), root.path()).expect("a request");
        let help = parse(args(&["--", "--help"]), root.path()).expect("a request");

        assert!(matches!(odd, Request::OpenFolder(path) if path.ends_with("-odd")));
        assert!(matches!(help, Request::OpenFolder(path) if path.ends_with("--help")));
        assert_eq!(parse(args(&["--"]), root.path()), Ok(Request::OpenApp));
    }

    #[test]
    fn two_dashes_still_take_one_folder_only() {
        let root = tempfile::tempdir().expect("a temporary folder");
        fs::create_dir(root.path().join("a")).expect("a folder");
        fs::create_dir(root.path().join("b")).expect("a folder");

        for list in [
            &["--", "a", "b"][..],
            &["a", "--", "b"][..],
            &["--", "a", "--"][..],
        ] {
            let refused = parse(args(list), root.path()).expect_err("refused");
            assert_eq!(refused.exit_code, 2, "{list:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_be_reached_is_not_said_to_be_missing() {
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().expect("a temporary folder");
        let locked = root.path().join("locked");
        fs::create_dir_all(locked.join("project")).expect("a folder");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).expect("the mode");
        // The superuser reaches every folder.
        let reachable = locked.join("project").exists();

        let outcome = parse(args(&["locked/project"]), root.path());

        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).expect("the mode");
        if reachable {
            return;
        }
        let refused = outcome.expect_err("refused");
        assert_eq!(refused.exit_code, 1);
        assert!(
            !refused.message.contains("does not exist"),
            "{}",
            refused.message
        );
        assert!(
            refused.message.contains("cannot be opened"),
            "{}",
            refused.message
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_whose_name_is_not_text_is_refused() {
        use std::os::unix::ffi::OsStringExt;

        let root = tempfile::tempdir().expect("a temporary folder");
        let name = OsString::from_vec(b"folder-\xff".to_vec());
        if fs::create_dir(root.path().join(&name)).is_err() {
            // The file system takes only text names.
            return;
        }

        let refused = parse(vec![name], root.path()).expect_err("refused");

        assert_eq!(refused.exit_code, 1);
        assert!(
            refused.message.contains("not Unicode text"),
            "{}",
            refused.message
        );
    }

    #[test]
    fn a_relative_folder_is_refused_when_the_terminal_s_folder_cannot_be_read() {
        let root = tempfile::tempdir().expect("a temporary folder");
        let unreadable = Err(io::Error::from(io::ErrorKind::NotFound));

        let refused = parse_from(
            args(&["project"]),
            unreadable.as_ref().map(PathBuf::as_path),
        )
        .expect_err("refused");
        let absolute = parse_from(
            vec![root.path().as_os_str().to_owned()],
            Err(&io::Error::from(io::ErrorKind::NotFound)),
        );

        assert_eq!(refused.exit_code, 1);
        assert!(
            refused.message.contains("folder the terminal is in"),
            "{}",
            refused.message
        );
        assert!(matches!(absolute, Ok(Request::OpenFolder(_))));
    }

    #[cfg(not(windows))]
    #[test]
    fn the_command_on_its_own_never_starts_itself_on_linux() {
        let own = tempfile::NamedTempFile::new().expect("a file");
        let app = tempfile::NamedTempFile::new().expect("a file");

        assert!(standalone_app(own.path(), None).is_err(), "no app named");
        assert!(
            standalone_app(own.path(), Some(own.path().to_path_buf())).is_err(),
            "itself"
        );
        assert!(
            standalone_app(own.path(), Some(PathBuf::from("/nowhere/arden-code"))).is_err(),
            "nothing there"
        );
        assert_eq!(
            standalone_app(own.path(), Some(app.path().to_path_buf())).expect("the app"),
            app.path()
        );
    }

    #[test]
    fn a_name_that_starts_with_a_dash_is_an_option_not_a_folder() {
        let root = tempfile::tempdir().expect("a temporary folder");
        fs::create_dir(root.path().join("-odd")).expect("a folder");

        assert!(parse(args(&["-odd"]), root.path()).is_err());
    }

    #[test]
    fn the_app_is_asked_for_the_command_by_any_arguments_but_the_ones_the_command_gives_it() {
        assert!(!is_terminal_request(&args(&[])));
        assert!(!is_terminal_request(&args(&["--open", "/home/ada/app"])));
        assert!(is_terminal_request(&args(&["."])));
        assert!(is_terminal_request(&args(&["--version"])));
        assert!(is_terminal_request(&args(&["-h"])));
        assert!(is_terminal_request(&args(&["/home/ada/app", "--open"])));
    }

    #[cfg(unix)]
    #[test]
    fn the_command_starts_the_app_apart_from_the_terminal_with_the_folder_to_open() {
        use std::os::unix::fs::PermissionsExt;
        use std::time::{Duration, Instant};

        let root = tempfile::tempdir().expect("a temporary folder");
        let said = root.path().join("arguments");
        let app = root.path().join("app");
        fs::write(
            &app,
            format!("#!/bin/sh\necho \"$@\" > '{}'\n", said.display()),
        )
        .expect("a stand-in for the app");
        fs::set_permissions(&app, fs::Permissions::from_mode(0o755)).expect("runnable");

        launch(&app, Some(Path::new("/home/ada/project"))).expect("the app starts");

        // The stand-in writes its line in one go; the line is whole once it ends.
        let deadline = Instant::now() + Duration::from_secs(10);
        let given = loop {
            let text = fs::read_to_string(&said).unwrap_or_default();
            if text.ends_with('\n') {
                break text;
            }
            assert!(Instant::now() < deadline, "the app was started");
            std::thread::sleep(Duration::from_millis(20));
        };
        assert_eq!(given.trim(), "--open /home/ada/project");
    }

    #[test]
    fn help_and_version_say_what_the_command_is() {
        assert!(help().contains("arden-code <FOLDER>"));
        assert!(help().contains("--version"));
        assert_eq!(
            version(),
            format!("arden-code {}", env!("CARGO_PKG_VERSION"))
        );
    }

    #[test]
    fn asking_for_the_version_prints_it_and_ends_well() {
        let outcome = run(args(&["--version"]), Path::new("."));

        assert_eq!(outcome.exit_code, 0);
        assert_eq!(outcome.stdout, version());
        assert_eq!(outcome.stderr, "");
    }

    #[test]
    fn a_refusal_prints_to_the_error_stream() {
        let outcome = run(args(&["--what"]), Path::new("."));

        assert_eq!(outcome.exit_code, 2);
        assert_eq!(outcome.stdout, "");
        assert!(outcome.stderr.contains("unknown option"));
    }

    #[cfg(windows)]
    #[test]
    fn the_verbatim_prefix_is_taken_off_local_and_network_paths() {
        assert_eq!(
            plain_path(Path::new(r"\\?\C:\Users\Ada")),
            Path::new(r"C:\Users\Ada")
        );
        assert_eq!(
            plain_path(Path::new(r"\\?\UNC\server\share\dir")),
            Path::new(r"\\server\share\dir")
        );
        assert_eq!(
            plain_path(Path::new(r"C:\Users\Ada")),
            Path::new(r"C:\Users\Ada")
        );
    }
}
