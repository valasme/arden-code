//! Which folders are Arden Code's own, and which start of the app is using them.
//!
//! A folder is the app's when it holds [`OWNER_FILE`]. The app marks a folder only when nothing of
//! anyone else's can be in it: when it is named after the app, or when the app makes it or finds it
//! empty. A reset removes only folders that carry the mark, so pointing `ARDEN_CODE_DATA_DIR` at a
//! folder of someone else's files can never make a reset delete them (ADR 0084).

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use crate::APP_IDENTIFIER;
use crate::paths::AppPaths;

/// The file that marks a folder as the app's. It holds the app's identifier.
pub const OWNER_FILE: &str = "arden-code.owner";

/// The file in the `local` folder that the start using the folders keeps locked while it runs.
pub const LOCK_FILE: &str = "arden-code.lock";

/// Whether `folder` carries the app's mark.
#[must_use]
pub fn is_owned(folder: &Path) -> bool {
    fs::read_to_string(folder.join(OWNER_FILE)).is_ok_and(|owner| owner == APP_IDENTIFIER)
}

/// Marks `folder` as the app's when it safely can be, making it when it does not exist. Returns
/// whether the folder is the app's.
///
/// # Errors
///
/// Returns the problem when the folder cannot be made, read or marked.
pub fn claim(folder: &Path) -> io::Result<bool> {
    if is_owned(folder) {
        return Ok(true);
    }
    let named_after_the_app = folder
        .file_name()
        .is_some_and(|name| name == APP_IDENTIFIER);
    fs::create_dir_all(folder)?;
    if !named_after_the_app && fs::read_dir(folder)?.next().is_some() {
        return Ok(false);
    }
    fs::write(folder.join(OWNER_FILE), APP_IDENTIFIER)?;
    Ok(true)
}

/// How often a start that waits for the folders tries to take hold of them.
const POLL: Duration = Duration::from_millis(50);

/// The app's folders, held by this start of the app: no other start can hold them until this one
/// lets go, or ends. Only the start that holds them may reset them.
#[derive(Debug)]
pub struct ProfileLock {
    paths: AppPaths,
    _file: File,
}

impl ProfileLock {
    /// Claims the folders and takes hold of them. Returns `None` when another start holds them.
    ///
    /// # Errors
    ///
    /// Returns the problem when the lock file cannot be made or locked.
    pub fn acquire(paths: AppPaths) -> io::Result<Option<Self>> {
        claim(&paths.config)?;
        claim(&paths.local)?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(paths.local.join(LOCK_FILE))?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Self { paths, _file: file })),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(error)) => Err(error),
        }
    }

    /// Takes hold of the folders as [`Self::acquire`] does, and tries again for as long as
    /// `patience` while another start holds them: one that is ending holds them until its process
    /// is gone. Returns `None` when the other start still holds them after that.
    ///
    /// # Errors
    ///
    /// Returns the problem when the lock file cannot be made or locked.
    pub fn acquire_within(paths: &AppPaths, patience: Duration) -> io::Result<Option<Self>> {
        let deadline = Instant::now() + patience;
        loop {
            let held = Self::acquire(paths.clone())?;
            if held.is_some() || Instant::now() >= deadline {
                return Ok(held);
            }
            thread::sleep(POLL);
        }
    }

    /// The folders this start holds.
    #[must_use]
    pub const fn paths(&self) -> &AppPaths {
        &self.paths
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::fs;

    #[test]
    fn a_new_folder_becomes_the_apps() {
        let data = tempfile::tempdir().unwrap();
        let folder = data.path().join("config");

        assert!(claim(&folder).unwrap());

        assert!(is_owned(&folder));
    }

    #[test]
    fn an_empty_folder_becomes_the_apps() {
        let data = tempfile::tempdir().unwrap();

        assert!(claim(data.path()).unwrap());

        assert!(is_owned(data.path()));
    }

    #[test]
    fn a_folder_named_after_the_app_is_the_apps_even_with_files_in_it() {
        let data = tempfile::tempdir().unwrap();
        let folder = data.path().join(APP_IDENTIFIER);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("settings.json"), "{}").unwrap();

        assert!(claim(&folder).unwrap());

        assert!(is_owned(&folder));
    }

    #[test]
    fn someone_elses_folder_with_files_in_it_never_becomes_the_apps() {
        let data = tempfile::tempdir().unwrap();
        let folder = data.path().join("config");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("init.vim"), "set number").unwrap();

        assert!(!claim(&folder).unwrap());

        assert!(!is_owned(&folder));
        assert_eq!(
            fs::read_dir(&folder).unwrap().count(),
            1,
            "nothing is added"
        );
    }

    #[test]
    fn a_file_that_only_looks_like_the_mark_does_not_make_a_folder_the_apps() {
        let data = tempfile::tempdir().unwrap();
        fs::write(data.path().join(OWNER_FILE), "someone else").unwrap();

        assert!(!is_owned(data.path()));
    }

    fn paths(data: &tempfile::TempDir) -> AppPaths {
        AppPaths::resolve(Some(data.path()), Path::new("."), Path::new("."))
    }

    #[test]
    fn only_one_start_at_a_time_holds_the_folders() {
        let data = tempfile::tempdir().unwrap();

        let first = ProfileLock::acquire(paths(&data)).unwrap();
        assert!(first.is_some());
        assert!(
            ProfileLock::acquire(paths(&data)).unwrap().is_none(),
            "another start is using them"
        );

        drop(first);
        assert!(ProfileLock::acquire(paths(&data)).unwrap().is_some());
    }

    #[test]
    fn a_start_waits_for_the_folders_of_one_that_is_ending() {
        let data = tempfile::tempdir().unwrap();
        let ending = ProfileLock::acquire(paths(&data)).unwrap().unwrap();

        let held = thread::scope(|scope| {
            let next =
                scope.spawn(|| ProfileLock::acquire_within(&paths(&data), Duration::from_secs(10)));
            thread::sleep(Duration::from_millis(150));
            assert!(!next.is_finished(), "the folders are still held");
            drop(ending);
            next.join().unwrap()
        });

        assert!(held.unwrap().is_some());
    }

    #[test]
    fn a_start_gives_up_on_folders_that_stay_held() {
        let data = tempfile::tempdir().unwrap();
        let _running = ProfileLock::acquire(paths(&data)).unwrap().unwrap();
        let asked = Instant::now();

        let held = ProfileLock::acquire_within(&paths(&data), Duration::from_millis(150)).unwrap();

        assert!(held.is_none());
        assert!(asked.elapsed() >= Duration::from_millis(150));
    }

    #[test]
    fn holding_the_folders_claims_them() {
        let data = tempfile::tempdir().unwrap();

        let lock = ProfileLock::acquire(paths(&data)).unwrap().unwrap();

        assert!(is_owned(&lock.paths().config));
        assert!(is_owned(&lock.paths().local));
    }
}
