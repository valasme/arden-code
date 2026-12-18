//! Resetting Arden Code: wiping its settings, logs, crash reports and caches.
//!
//! The logs are open while the app runs, and so is the web engine's cache, so a reset is done in two
//! steps. [`request`] leaves a marker file and the app restarts; on the next start, once the old one
//! and its web engine have ended and the new one holds the folders, [`apply_pending`] runs before
//! anything is opened and empties them (ADR 0031, ADR 0084).

use std::fmt;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use crate::APP_IDENTIFIER;
use crate::error::{AppError, ErrorCode};
use crate::paths::AppPaths;
use crate::profile::{LOCK_FILE, OWNER_FILE, ProfileLock, claim, is_owned};

/// The file whose presence asks for a reset at the next start. Once the reset has begun moving the
/// settings away, it names the folder they are moved to, so a start that stopped can be finished.
pub const MARKER_FILE: &str = "reset-requested";

/// How the marker begins once the settings are on their way out, followed by the folder's name.
const MOVING_SETTINGS: &str = "moving-settings ";

/// A reset that could not finish. The request stays, and the next start tries again.
#[derive(Debug)]
pub struct Unfinished {
    /// What stopped it.
    pub error: io::Error,
    /// Whether the settings are still all there. Once they have been moved away they are gone,
    /// even when what stopped the reset left some of their files on the disk.
    pub settings_kept: bool,
}

impl fmt::Display for Unfinished {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.error.fmt(formatter)
    }
}

impl std::error::Error for Unfinished {}

/// Asks for everything to be wiped when the app next starts.
///
/// # Errors
///
/// `ARD-APP-003` when one of the folders is not the app's, as when `ARDEN_CODE_DATA_DIR` points at
/// folders that held someone else's files, or when the marker cannot be written.
pub fn request(paths: &AppPaths) -> Result<(), AppError> {
    let failed = |details: String| {
        AppError::new(ErrorCode::ResetApp)
            .with_details(details)
            .with_paths([paths.config.as_path(), paths.local.as_path()])
    };
    if let Some(folder) = [&paths.config, &paths.local]
        .into_iter()
        .find(|folder| !is_owned(folder))
    {
        return Err(failed(not_the_apps(folder).to_string()));
    }
    fs::write(paths.local.join(MARKER_FILE), "").map_err(|error| failed(error.to_string()))
}

fn not_the_apps(folder: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        format!("{} is not one of Arden Code's folders", folder.display()),
    )
}

/// Empties the folders `lock` holds when a reset was asked for. Returns whether one was done.
///
/// Only the start that holds the folders can do this, so a second launch never empties the
/// folders of a start that is running. Nothing is removed unless both folders carry the app's mark;
/// the folders are resolved first, so a link cannot lead the reset elsewhere.
///
/// The logs, crash reports and caches go first: they are what another program may still have open,
/// and they are worth nothing once a reset was asked for. The settings go next, all at once: their
/// folder is moved aside, under a name of the app's own that the marker records, and then removed.
/// The request goes last. So a reset that cannot finish keeps the request, says whether it kept the
/// settings, and the next start finishes it. Something that another program has open is tried again,
/// for up to `patience` in all: programs such as virus scanners open new files for a moment.
///
/// When the settings and the local files share one folder, it is emptied in place, settings and all.
///
/// # Errors
///
/// Returns what stopped the reset, and whether the settings were kept.
pub fn apply_pending(lock: &ProfileLock, patience: Duration) -> Result<bool, Unfinished> {
    let deadline = Instant::now() + patience;
    let paths = lock.paths();
    let marker = paths.local.join(MARKER_FILE);
    let stopped = |settings_kept| {
        move |error| Unfinished {
            error,
            settings_kept,
        }
    };
    let phase = match fs::read_to_string(&marker) {
        Ok(phase) => phase,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(stopped(true)(error)),
    };
    // A start that moved the settings and stopped leaves no settings folder; this one makes it.
    claim(&paths.config).map_err(stopped(true))?;
    let config = fs::canonicalize(&paths.config).map_err(stopped(true))?;
    let local = fs::canonicalize(&paths.local).map_err(stopped(true))?;
    if let Some(folder) = [&config, &local]
        .into_iter()
        .find(|folder| !is_owned(folder))
    {
        return Err(stopped(true)(not_the_apps(folder)));
    }

    let mut settings_kept = true;
    if let Some(name) = phase.strip_prefix(MOVING_SETTINGS) {
        let staging = staging_folder(&config, name).ok_or_else(|| {
            stopped(true)(io::Error::new(
                io::ErrorKind::InvalidData,
                "the reset's marker names no folder of the app's",
            ))
        })?;
        if staging.exists() {
            if !is_owned(&staging) {
                return Err(stopped(true)(not_the_apps(&staging)));
            }
            settings_kept = false;
            remove_owned(&staging, deadline).map_err(stopped(false))?;
        }
    }

    let together = config == local;
    if together {
        settings_kept = false;
    }
    remove_contents(&local, &[MARKER_FILE, LOCK_FILE, OWNER_FILE], deadline)
        .map_err(stopped(settings_kept))?;
    if !together {
        // Removed file by file, the settings could be half gone when one of them is in use. Windows
        // does not move a folder while a file in it is open, so the folder is moved aside first.
        let name = new_staging_name(&config);
        write_marker(&marker, &format!("{MOVING_SETTINGS}{name}")).map_err(stopped(true))?;
        let staging = config.with_file_name(&name);
        retry_until(deadline, || fs::rename(&config, &staging)).map_err(stopped(true))?;
        remove_owned(&staging, deadline).map_err(stopped(false))?;
    }
    fs::remove_file(&marker).map_err(stopped(false))?;
    // Made again, marked, for the settings the new start writes.
    let _ = claim(&paths.config);
    Ok(true)
}

/// The beginning of the name of the folder the settings are moved to on their way out.
fn staging_prefix() -> String {
    format!(".{APP_IDENTIFIER}.reset-")
}

/// The folder next to `config` that a marker names, when the name is one the reset could have
/// given: nothing that leads elsewhere.
fn staging_folder(config: &Path, name: &str) -> Option<PathBuf> {
    let plain = Path::new(name)
        .file_name()
        .is_some_and(|plain| plain == name);
    (plain && name.starts_with(&staging_prefix())).then(|| config.with_file_name(name))
}

/// A name for the folder the settings are moved to that nothing next to them has: next to them, so
/// the move stays on its drive.
fn new_staging_name(config: &Path) -> String {
    let prefix = staging_prefix();
    let process = std::process::id();
    let mut attempt = 0_u64;
    loop {
        let name = format!("{prefix}{process}-{attempt}");
        if !config.with_file_name(&name).exists() {
            return name;
        }
        attempt += 1;
    }
}

/// Replaces the marker in one step, so a start that stops while writing it leaves the old one.
fn write_marker(marker: &Path, phase: &str) -> io::Result<()> {
    crate::files::replace(marker, |file| file.write_all(phase.as_bytes()))
}

/// Removes everything in `folder` but the entries named in `keep`.
fn remove_contents(folder: &Path, keep: &[&str], deadline: Instant) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if keep.iter().any(|name| entry.file_name() == *name) {
            continue;
        }
        let path = entry.path();
        retry_until(deadline, || remove(&path))?;
    }
    Ok(())
}

/// Removes an entry of a folder. A link goes, never what it leads to.
fn remove(path: &Path) -> io::Result<()> {
    let kind = fs::symlink_metadata(path)?.file_type();
    if kind.is_dir() || kind.is_symlink() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// Removes a folder of the app's, its mark last, so a removal that stops leaves a folder that is
/// still known to be the app's.
fn remove_owned(folder: &Path, deadline: Instant) -> io::Result<()> {
    remove_contents(folder, &[OWNER_FILE], deadline)?;
    retry_until(deadline, || fs::remove_file(folder.join(OWNER_FILE)))?;
    retry_until(deadline, || fs::remove_dir(folder))
}

/// How long to wait before trying again to change something that is in use.
const RETRY_AFTER: Duration = Duration::from_millis(50);

/// Runs `attempt` until it works, or until `deadline` while it fails. What is not there counts as
/// done: it is what removing and moving are for.
fn retry_until(deadline: Instant, mut attempt: impl FnMut() -> io::Result<()>) -> io::Result<()> {
    loop {
        match attempt() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) if Instant::now() < deadline => thread::sleep(RETRY_AFTER),
            done => return done,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::profile::{LOCK_FILE, OWNER_FILE};

    /// The folders of a person who has used the app for a while, held by this start.
    fn used_app() -> (tempfile::TempDir, ProfileLock) {
        let data = tempfile::tempdir().unwrap();
        let paths = AppPaths::resolve(Some(data.path()), Path::new("."), Path::new("."));
        let lock = ProfileLock::acquire(paths.clone()).unwrap().unwrap();
        fs::create_dir_all(paths.logs_dir()).unwrap();
        fs::create_dir_all(paths.crashes_dir()).unwrap();
        fs::create_dir_all(paths.local.join("EBWebView")).unwrap();
        fs::write(paths.config.join("settings.json"), "{}").unwrap();
        fs::write(paths.logs_dir().join("arden.jsonl"), "line").unwrap();
        fs::write(paths.local.join("EBWebView").join("cache"), "x").unwrap();
        (data, lock)
    }

    /// What is in `folder`, by name.
    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// The folders hold nothing but the app's marks once a reset is done.
    fn assert_wiped(lock: &ProfileLock) {
        let paths = lock.paths();
        assert_eq!(names(&paths.config), [OWNER_FILE]);
        assert_eq!(names(&paths.local), [LOCK_FILE, OWNER_FILE]);
    }

    #[test]
    fn nothing_is_removed_until_a_reset_is_asked_for() {
        let (_data, lock) = used_app();

        assert!(!apply_pending(&lock, Duration::ZERO).unwrap());

        assert!(lock.paths().config.join("settings.json").exists());
        assert!(lock.paths().logs_dir().join("arden.jsonl").exists());
    }

    #[test]
    fn a_refused_reset_names_the_folders_as_they_are_on_this_computer() {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir_all(home.path().join("config")).unwrap();
        fs::write(home.path().join("config").join("init.vim"), "precious").unwrap();
        let paths = AppPaths::resolve(Some(home.path()), Path::new("."), Path::new("."));

        let refused = request(&paths).unwrap_err();

        assert_eq!(refused.code, ErrorCode::ResetApp);
        assert_eq!(
            refused.paths,
            [
                paths.config.display().to_string(),
                paths.local.display().to_string()
            ],
            "the action names the folders to clear by hand, not Windows' (F-192)"
        );
    }

    #[test]
    fn asking_for_a_reset_only_leaves_a_marker() {
        let (_data, lock) = used_app();

        request(lock.paths()).unwrap();

        assert!(lock.paths().local.join(MARKER_FILE).exists());
        assert!(
            lock.paths().config.join("settings.json").exists(),
            "nothing is deleted yet"
        );
    }

    #[test]
    fn a_pending_reset_removes_settings_logs_crash_reports_and_caches() {
        let (data, lock) = used_app();
        request(lock.paths()).unwrap();

        assert!(apply_pending(&lock, Duration::ZERO).unwrap());

        assert_wiped(&lock);
        assert_eq!(
            names(data.path()),
            ["config", "local"],
            "nothing is left beside them"
        );
    }

    #[test]
    fn a_reset_is_done_once() {
        let (_data, lock) = used_app();
        request(lock.paths()).unwrap();
        apply_pending(&lock, Duration::ZERO).unwrap();
        fs::write(lock.paths().config.join("settings.json"), "{}").unwrap();

        assert!(!apply_pending(&lock, Duration::ZERO).unwrap());

        assert!(lock.paths().config.join("settings.json").exists());
    }

    #[test]
    fn a_reset_that_stopped_after_moving_the_settings_away_is_finished() {
        let (data, lock) = used_app();
        request(lock.paths()).unwrap();
        // Left by a start that moved the settings away and stopped before removing them.
        let staging = data.path().join(".io.github.valasme.arden.reset-1-2");
        fs::rename(&lock.paths().config, &staging).unwrap();
        fs::write(
            lock.paths().local.join(MARKER_FILE),
            format!("{MOVING_SETTINGS}.io.github.valasme.arden.reset-1-2"),
        )
        .unwrap();

        assert!(apply_pending(&lock, Duration::ZERO).unwrap());

        assert!(!staging.exists());
        assert_eq!(names(data.path()), ["config", "local"]);
        assert_wiped(&lock);
    }

    #[test]
    fn folders_of_someone_elses_files_under_the_data_folder_are_never_removed() {
        // ARDEN_CODE_DATA_DIR pointed at a home folder that already has `config` and `local`.
        let home = tempfile::tempdir().unwrap();
        for (folder, file) in [("config", "init.vim"), ("local", "notes.txt")] {
            fs::create_dir_all(home.path().join(folder)).unwrap();
            fs::write(home.path().join(folder).join(file), "precious").unwrap();
        }
        fs::create_dir_all(home.path().join("config.removing")).unwrap();
        fs::write(
            home.path().join("config.removing").join("keep.txt"),
            "precious",
        )
        .unwrap();
        let paths = AppPaths::resolve(Some(home.path()), Path::new("."), Path::new("."));
        let lock = ProfileLock::acquire(paths.clone()).unwrap().unwrap();

        assert!(
            request(&paths).is_err(),
            "a reset is refused when asked for"
        );
        fs::write(paths.local.join(MARKER_FILE), "").unwrap();
        let result = apply_pending(&lock, Duration::ZERO);

        assert!(result.unwrap_err().settings_kept);
        assert!(home.path().join("config").join("init.vim").exists());
        assert!(home.path().join("local").join("notes.txt").exists());
        assert!(
            home.path()
                .join("config.removing")
                .join("keep.txt")
                .exists()
        );
    }

    #[test]
    fn a_folder_that_only_looks_like_the_staging_of_a_reset_is_not_removed() {
        let (data, lock) = used_app();
        request(lock.paths()).unwrap();
        let theirs = data.path().join(".io.github.valasme.arden.reset-1-2");
        fs::create_dir_all(&theirs).unwrap();
        fs::write(theirs.join("keep.txt"), "precious").unwrap();
        fs::write(
            lock.paths().local.join(MARKER_FILE),
            format!("{MOVING_SETTINGS}.io.github.valasme.arden.reset-1-2"),
        )
        .unwrap();

        assert!(apply_pending(&lock, Duration::ZERO).is_err());

        assert!(theirs.join("keep.txt").exists());
    }

    #[test]
    fn a_marker_that_names_a_folder_elsewhere_removes_nothing() {
        let (data, lock) = used_app();
        request(lock.paths()).unwrap();
        fs::write(
            lock.paths().local.join(MARKER_FILE),
            format!("{MOVING_SETTINGS}../elsewhere"),
        )
        .unwrap();

        assert!(apply_pending(&lock, Duration::ZERO).is_err());

        assert!(lock.paths().config.join("settings.json").exists());
        assert_eq!(names(data.path()), ["config", "local"]);
    }

    #[test]
    fn a_reset_works_when_the_settings_and_local_folders_are_the_same_folder() {
        // As on Linux when XDG_CONFIG_HOME and XDG_DATA_HOME are the same folder.
        let data = tempfile::tempdir().unwrap();
        let folder = data.path().join(crate::APP_IDENTIFIER);
        let paths = AppPaths {
            config: folder.clone(),
            local: folder.clone(),
        };
        let lock = ProfileLock::acquire(paths.clone()).unwrap().unwrap();
        fs::write(folder.join("settings.json"), "{}").unwrap();
        fs::create_dir_all(paths.logs_dir()).unwrap();
        request(&paths).unwrap();

        assert!(apply_pending(&lock, Duration::ZERO).unwrap());

        assert_eq!(names(&folder), [LOCK_FILE, OWNER_FILE]);
        assert_eq!(names(data.path()), [crate::APP_IDENTIFIER]);
    }

    /// Makes `folder` one whose contents cannot be removed, until the returned guard is dropped.
    #[cfg(unix)]
    fn stuck(folder: &Path) -> impl Drop + use<> {
        use std::os::unix::fs::PermissionsExt;

        struct Unstick(PathBuf);
        impl Drop for Unstick {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755));
            }
        }
        fs::create_dir_all(folder).unwrap();
        fs::write(folder.join("stuck.txt"), "x").unwrap();
        fs::set_permissions(folder, fs::Permissions::from_mode(0o555)).unwrap();
        Unstick(folder.to_path_buf())
    }

    #[cfg(unix)]
    #[test]
    fn a_reset_that_stops_before_the_settings_says_they_were_kept() {
        let (_data, lock) = used_app();
        request(lock.paths()).unwrap();
        let guard = stuck(&lock.paths().logs_dir().join("old"));

        let unfinished = apply_pending(&lock, Duration::ZERO).unwrap_err();

        assert!(unfinished.settings_kept);
        assert!(lock.paths().config.join("settings.json").exists());
        assert!(
            lock.paths().local.join(MARKER_FILE).exists(),
            "the request stays"
        );
        drop(guard);
        assert!(apply_pending(&lock, Duration::ZERO).unwrap());
        assert_wiped(&lock);
    }

    #[cfg(unix)]
    #[test]
    fn a_reset_that_stops_after_moving_the_settings_says_they_are_gone() {
        let (data, lock) = used_app();
        request(lock.paths()).unwrap();
        let guard = stuck(&lock.paths().config.join("old"));

        let unfinished = apply_pending(&lock, Duration::ZERO).unwrap_err();

        assert!(!unfinished.settings_kept);
        assert!(
            lock.paths().local.join(MARKER_FILE).exists(),
            "the request stays"
        );
        drop(guard);
        // The guard put back the permissions of a folder that moved with the settings.
        for staging in fs::read_dir(data.path()).unwrap() {
            let stuck = staging.unwrap().path().join("old");
            if stuck.exists() {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&stuck, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        assert!(apply_pending(&lock, Duration::ZERO).unwrap());
        assert_eq!(names(data.path()), ["config", "local"]);
        assert_wiped(&lock);
    }

    /// Opens `file` the way the web engine opens its own files: no other program may delete it while
    /// it is open. It stays open until the returned sender is dropped or sent to.
    #[cfg(windows)]
    fn hold(file: &Path) -> std::sync::mpsc::Sender<()> {
        use std::os::windows::fs::OpenOptionsExt;

        let (opened_tx, opened) = std::sync::mpsc::channel();
        let (release, released) = std::sync::mpsc::channel::<()>();
        let file = file.to_path_buf();
        std::thread::spawn(move || {
            let open = fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&file)
                .unwrap();
            opened_tx.send(()).unwrap();
            let _ = released.recv();
            drop(open);
        });
        opened.recv().unwrap();
        release
    }

    #[cfg(windows)]
    #[test]
    fn a_reset_that_cannot_finish_keeps_the_settings_and_finishes_at_the_next_start() {
        let (_data, lock) = used_app();
        request(lock.paths()).unwrap();
        let engine_file = lock.paths().local.join("EBWebView").join("cache");
        let in_use = hold(&engine_file);

        let unfinished = apply_pending(&lock, Duration::from_millis(200)).unwrap_err();
        assert!(unfinished.settings_kept);
        assert!(
            lock.paths().config.join("settings.json").exists(),
            "the settings stay"
        );
        assert!(
            lock.paths().local.join(MARKER_FILE).exists(),
            "the request stays"
        );

        drop(in_use);
        assert!(apply_pending(&lock, Duration::from_millis(200)).unwrap());
        assert_wiped(&lock);
    }

    #[cfg(windows)]
    #[test]
    fn settings_that_cannot_all_go_all_stay() {
        let (_data, lock) = used_app();
        request(lock.paths()).unwrap();
        // Removed one by one, the settings file would go before this one is found in use.
        let schema = lock.paths().config.join("settings.schema.json");
        fs::write(&schema, "{}").unwrap();
        let in_use = hold(&schema);

        let unfinished = apply_pending(&lock, Duration::from_millis(200)).unwrap_err();
        assert!(unfinished.settings_kept);
        assert!(
            lock.paths().config.join("settings.json").exists(),
            "the settings stay"
        );
        assert!(
            lock.paths().local.join(MARKER_FILE).exists(),
            "the request stays"
        );

        drop(in_use);
        assert!(apply_pending(&lock, Duration::from_millis(200)).unwrap());
        assert_wiped(&lock);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_is_in_use_for_a_moment_does_not_stop_the_reset() {
        let (_data, lock) = used_app();
        request(lock.paths()).unwrap();
        let in_use = hold(&lock.paths().local.join("EBWebView").join("cache"));
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop(in_use);
        });

        assert!(apply_pending(&lock, Duration::from_secs(5)).unwrap());
        assert_wiped(&lock);
    }

    #[test]
    fn it_works_when_the_folders_hold_nothing_yet() {
        let data = tempfile::tempdir().unwrap();
        let paths = AppPaths::resolve(Some(data.path()), Path::new("."), Path::new("."));
        let lock = ProfileLock::acquire(paths.clone()).unwrap().unwrap();
        request(&paths).unwrap();

        assert!(apply_pending(&lock, Duration::ZERO).unwrap());
        assert_wiped(&lock);
    }
}
