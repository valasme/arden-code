//! Signed automatic updates (plan section 6.7, ADR 0018).
//!
//! The app looks for a new version ten seconds after it starts and then every six hours, unless the
//! person turned automatic checks off. An update is downloaded in the background and checked against
//! the update signing key that is part of the app; one that is not signed by that key is thrown
//! away. When one is ready the status bar and About say so, and the person decides when to restart.
//!
//! A downloaded update waits on disk, in the app's own folder, not in memory: what is kept is where
//! it is, its size and its SHA-256, which installing checks before it uses it.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use arden_core::error::{AppError, ErrorCode};
use arden_settings::service::SettingsService;
use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tauri_specta::Event;

/// How long after the start the first check waits, so it never slows the start down.
pub const FIRST_CHECK_DELAY: Duration = Duration::from_secs(10);
/// How long between two checks.
pub const CHECK_INTERVAL: Duration = Duration::from_hours(6);
/// How long asking whether there is a new version may take before it counts as unavailable.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// How long downloading a new version may take before it counts as unavailable.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_mins(15);
/// The largest update that is kept. An installer is a few tens of megabytes; past this, something
/// is wrong with the release.
const MAX_UPDATE_BYTES: u64 = 512 * 1024 * 1024;

/// Where an update is in its way to being installed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum UpdateStatus {
    /// Nothing is happening, and there is nothing to install.
    Idle,
    /// Looking for a new version.
    Checking,
    /// A new version is being downloaded.
    #[serde(rename_all = "camelCase")]
    Downloading { version: String },
    /// A new version is downloaded and checked. Restarting installs it.
    #[serde(rename_all = "camelCase")]
    Ready { version: String },
    /// The downloaded version is being installed. When that fails, it is Ready again.
    #[serde(rename_all = "camelCase")]
    Installing { version: String },
}

/// What a check found, for the person who asked for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CheckResult {
    /// This is the newest version.
    UpToDate,
    /// A new version is downloaded and waits for a restart.
    Ready,
    /// A check or a download is already going on.
    Busy,
    /// The check could not be done: no release exists yet, or the internet is not reachable.
    Unavailable,
    /// A release exists, but its signature is not valid, so it was not used.
    Rejected,
}

/// Tells the UI when the status changes.
#[derive(Debug, Clone, Serialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatusChanged {
    pub status: UpdateStatus,
}

/// A downloaded update that waits for a restart: the release, and where its checked bytes wait.
pub struct Pending {
    update: Update,
    staged: Staged,
}

/// Bytes put aside on disk: where, how many, and their SHA-256, to know them again.
#[derive(Debug)]
struct Staged {
    path: PathBuf,
    len: u64,
    digest: [u8; 32],
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    sha2::Sha256::digest(bytes).into()
}

fn too_large(len: u64) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("the update is {len} bytes, more than the {MAX_UPDATE_BYTES} kept"),
    )
}

/// Puts the checked bytes of an update aside in `folder`, replacing any put aside before.
fn stage(folder: &Path, bytes: &[u8]) -> io::Result<Staged> {
    let len = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    if len > MAX_UPDATE_BYTES {
        return Err(too_large(len));
    }
    std::fs::create_dir_all(folder)?;
    let path = folder.join("update.bin");
    std::fs::write(&path, bytes)?;
    Ok(Staged {
        path,
        len,
        digest: sha256(bytes),
    })
}

/// The bytes put aside, once they are known to be the ones that were checked.
fn unstage(staged: &Staged) -> io::Result<Vec<u8>> {
    let len = std::fs::metadata(&staged.path)?.len();
    if len > MAX_UPDATE_BYTES {
        return Err(too_large(len));
    }
    let bytes = std::fs::read(&staged.path)?;
    if u64::try_from(bytes.len()).ok() != Some(staged.len) || sha256(&bytes) != staged.digest {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the update put aside changed since it was checked",
        ));
    }
    Ok(bytes)
}

struct Inner<P> {
    status: UpdateStatus,
    pending: Option<P>,
}

/// The state of updates, shared by the scheduler, the commands and the status bar. `P` is what a
/// downloaded update keeps.
pub struct Updates<P = Pending> {
    inner: Mutex<Inner<P>>,
}

impl<P> Default for Updates<P> {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner {
                status: UpdateStatus::Idle,
                pending: None,
            }),
        }
    }
}

impl<P> Updates<P> {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner<P>> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Where an update is now.
    pub fn status(&self) -> UpdateStatus {
        self.lock().status.clone()
    }

    /// Takes the status from Idle to Checking, unless something is already going on (or an update
    /// already waits): then it says no.
    fn begin_check(&self) -> bool {
        let mut inner = self.lock();
        if inner.status == UpdateStatus::Idle {
            inner.status = UpdateStatus::Checking;
            true
        } else {
            false
        }
    }

    fn set(&self, status: UpdateStatus) {
        self.lock().status = status;
    }

    fn keep(&self, version: String, pending: P) {
        let mut inner = self.lock();
        inner.status = UpdateStatus::Ready { version };
        inner.pending = Some(pending);
    }

    /// Takes the downloaded update to install it, and says it is Installing; none when there is
    /// none, or one is being installed already.
    fn begin_install(&self) -> Option<P> {
        let mut inner = self.lock();
        let UpdateStatus::Ready { version } = inner.status.clone() else {
            return None;
        };
        let pending = inner.pending.take()?;
        inner.status = UpdateStatus::Installing { version };
        Some(pending)
    }

    /// Puts back an update that could not be installed, Ready to be tried again.
    fn restore(&self, pending: P) {
        let mut inner = self.lock();
        if let UpdateStatus::Installing { version } = inner.status.clone() {
            inner.status = UpdateStatus::Ready { version };
        }
        inner.pending = Some(pending);
    }
}

/// What the person is told about an error from the updater. Errors about the release itself (it
/// cannot be read, or its signature does not match) mean the update is refused; everything else
/// (no release yet, no internet) means there is nothing to say.
#[must_use]
pub fn classify(error: &Error) -> CheckResult {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::Serialization(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion
        | Error::InvalidUpdaterFormat => CheckResult::Rejected,
        _ => CheckResult::Unavailable,
    }
}

/// The variable that gives a debug build another address to look for updates. Tests use it to
/// point the app at a server of their own.
#[cfg(debug_assertions)]
const URL_VARIABLE: &str = "ARDEN_CODE_UPDATE_URL";
/// The variable that gives a debug build another signing key to trust, for the same tests.
#[cfg(debug_assertions)]
const PUBLIC_KEY_VARIABLE: &str = "ARDEN_CODE_UPDATE_PUBLIC_KEY";
/// The variables that shorten the waits of a debug build, in milliseconds.
#[cfg(debug_assertions)]
const FIRST_DELAY_VARIABLE: &str = "ARDEN_CODE_UPDATE_FIRST_DELAY_MS";
#[cfg(debug_assertions)]
const INTERVAL_VARIABLE: &str = "ARDEN_CODE_UPDATE_INTERVAL_MS";

/// How long the scheduler waits before the first check and between checks.
#[must_use]
pub fn schedule() -> (Duration, Duration) {
    #[cfg(debug_assertions)]
    {
        let read = |name: &str, fallback: Duration| {
            std::env::var(name)
                .ok()
                .and_then(|text| text.parse::<u64>().ok())
                .map_or(fallback, Duration::from_millis)
        };
        (
            read(FIRST_DELAY_VARIABLE, FIRST_CHECK_DELAY),
            read(INTERVAL_VARIABLE, CHECK_INTERVAL),
        )
    }
    #[cfg(not(debug_assertions))]
    {
        (FIRST_CHECK_DELAY, CHECK_INTERVAL)
    }
}

fn updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, Error> {
    #[allow(unused_mut)]
    let mut builder = app.updater_builder().timeout(CHECK_TIMEOUT);
    #[cfg(debug_assertions)]
    {
        if let Ok(url) = std::env::var(URL_VARIABLE) {
            builder = builder.endpoints(vec![url.parse()?])?;
        }
        if let Ok(key) = std::env::var(PUBLIC_KEY_VARIABLE) {
            builder = builder.pubkey(key);
        }
    }
    builder.build()
}

fn announce<P>(app: &AppHandle, updates: &Updates<P>) {
    let _ = UpdateStatusChanged {
        status: updates.status(),
    }
    .emit(app);
}

/// Looks for a new version, and downloads it when there is one. Nothing is installed.
pub async fn check(app: &AppHandle, updates: &Updates) -> CheckResult {
    if !updates.begin_check() {
        return if matches!(updates.status(), UpdateStatus::Ready { .. }) {
            CheckResult::Ready
        } else {
            CheckResult::Busy
        };
    }
    announce(app, updates);
    let result = look(app, updates).await;
    if result != CheckResult::Ready {
        updates.set(UpdateStatus::Idle);
    }
    announce(app, updates);
    result
}

async fn look(app: &AppHandle, updates: &Updates) -> CheckResult {
    let found = match updater(app) {
        Ok(checker) => checker.check().await,
        Err(error) => Err(error),
    };
    let mut update = match found {
        Ok(Some(update)) => update,
        Ok(None) => {
            tracing::info!("no update: this is the newest version");
            return CheckResult::UpToDate;
        }
        Err(error) => {
            // Until the first release exists, and whenever the internet is away, this is normal.
            tracing::info!(%error, "could not check for updates");
            return classify(&error);
        }
    };
    tracing::info!(version = %update.version, "an update is available, downloading it");
    updates.set(UpdateStatus::Downloading {
        version: update.version.clone(),
    });
    announce(app, updates);
    // Downloading takes longer than asking.
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => bytes,
        Err(error) => {
            tracing::warn!(%error, "the update was not used");
            return classify(&error);
        }
    };
    tracing::info!(version = %update.version, "the update is downloaded and its signature is valid");
    let folder = app
        .state::<arden_core::paths::AppPaths>()
        .local
        .join("updates");
    match stage(&folder, &bytes) {
        Ok(staged) => {
            updates.keep(update.version.clone(), Pending { update, staged });
            CheckResult::Ready
        }
        Err(error) => {
            tracing::warn!(%error, "the update could not be put aside");
            CheckResult::Unavailable
        }
    }
}

/// Starts the checks: the first after ten seconds, then every six hours, each only when automatic
/// checks are on at that moment.
pub fn start(app: AppHandle) {
    let (first, interval) = schedule();
    std::thread::spawn(move || {
        run_checks(
            first,
            interval,
            |pause| {
                std::thread::sleep(pause);
                true
            },
            || {
                app.state::<SettingsService>()
                    .get()
                    .general
                    .check_for_updates
            },
            || {
                let updates = app.state::<Updates>();
                tauri::async_runtime::block_on(check(&app, &updates));
            },
        );
    });
}

/// The automatic checks, with what they need from outside handed in: `wait` pauses and says
/// whether to go on, `automatic` reads the setting, and `ask` is the one request the app makes by
/// itself (plan section 6.7), so a test can see when it would reach the network.
fn run_checks(
    first: Duration,
    interval: Duration,
    mut wait: impl FnMut(Duration) -> bool,
    automatic: impl Fn() -> bool,
    mut ask: impl FnMut(),
) {
    if !wait(first) {
        return;
    }
    loop {
        if automatic() {
            ask();
        }
        if !wait(interval) {
            return;
        }
    }
}

/// Where an update is now.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Tauri hands commands their state by value; every command returns a `Result` (ADR 0008).
#[tauri::command]
#[specta::specta]
#[allow(clippy::needless_pass_by_value, clippy::unnecessary_wraps)]
pub fn get_update_status(updates: State<'_, Updates>) -> Result<UpdateStatus, AppError> {
    Ok(updates.status())
}

/// Looks for a new version now, for the person who asked, and downloads it when there is one. What
/// it found is the answer; a check that could not be done is not an error.
#[tauri::command]
#[specta::specta]
pub async fn check_for_updates(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<CheckResult, AppError> {
    Ok(check(&app, &updates).await)
}

/// Installs the update that is ready and restarts into the new version. One that cannot be installed
/// is Ready again, to try again.
///
/// # Errors
///
/// Returns `ARD-UPD-001` when there is no update or it cannot be installed.
#[tauri::command]
#[specta::specta]
#[allow(clippy::needless_pass_by_value)]
pub fn restart_to_update(app: AppHandle, updates: State<'_, Updates>) -> Result<(), AppError> {
    install(&app, &updates)
        .map_err(|error| AppError::new(ErrorCode::UpdateInstall).with_details(error))
}

/// Installs the downloaded update and restarts into it. While it installs, the status says so; when
/// it fails, the update is Ready again, and the UI is told both times.
///
/// # Errors
///
/// Returns the reason as text when there is no update, or it cannot be installed.
pub fn install(app: &AppHandle, updates: &Updates) -> Result<(), String> {
    let pending = updates
        .begin_install()
        .ok_or_else(|| "there is no update to install".to_owned())?;
    announce(app, updates);
    tracing::info!(version = %pending.update.version, "installing the update");
    let installed = unstage(&pending.staged)
        .map_err(|error| error.to_string())
        .and_then(|bytes| {
            pending
                .update
                .install(&bytes)
                .map_err(|error| error.to_string())
        });
    if let Err(error) = installed {
        tracing::error!(%error, "the update could not be installed");
        updates.restore(pending);
        announce(app, updates);
        return Err(error);
    }
    // The installer starts the new version. This one ends.
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Updates whose downloaded update is only a name, as these tests need no release.
    type Named = Updates<&'static str>;

    #[test]
    fn an_update_that_could_not_be_installed_is_ready_to_try_again() {
        let updates = Named::default();
        updates.keep("2.0.0".into(), "the download");

        assert_eq!(updates.begin_install(), Some("the download"));
        assert_eq!(
            updates.status(),
            UpdateStatus::Installing {
                version: "2.0.0".into()
            }
        );
        assert_eq!(
            updates.begin_install(),
            None,
            "it is installed once at a time"
        );

        updates.restore("the download");
        assert_eq!(
            updates.status(),
            UpdateStatus::Ready {
                version: "2.0.0".into()
            }
        );
        assert_eq!(updates.begin_install(), Some("the download"));
    }

    #[test]
    fn an_update_put_aside_is_read_back_only_as_it_was_checked() {
        let folder = tempfile::tempdir().expect("a folder");
        let staged = stage(folder.path(), b"signed installer").expect("put aside");

        assert_eq!(unstage(&staged).expect("read back"), b"signed installer");

        std::fs::write(&staged.path, b"something else!!").expect("changed");
        assert!(unstage(&staged).is_err(), "changed bytes are refused");
    }

    #[test]
    fn a_new_check_may_start_only_when_nothing_is_going_on() {
        let updates = Named::default();

        assert!(updates.begin_check());
        assert_eq!(updates.status(), UpdateStatus::Checking);
        assert!(!updates.begin_check(), "a second check waits for the first");

        updates.set(UpdateStatus::Idle);
        assert!(updates.begin_check());
    }

    #[test]
    fn no_new_check_starts_while_a_download_or_a_ready_update_is_there() {
        let updates = Named::default();
        updates.set(UpdateStatus::Downloading {
            version: "2.0.0".into(),
        });
        assert!(!updates.begin_check());

        updates.set(UpdateStatus::Ready {
            version: "2.0.0".into(),
        });
        assert!(!updates.begin_check());
    }

    #[test]
    fn nothing_is_installed_when_there_is_no_update() {
        let updates = Named::default();

        assert!(updates.begin_install().is_none());
        assert_eq!(updates.status(), UpdateStatus::Idle);
    }

    #[test]
    fn a_release_that_cannot_be_trusted_is_refused_and_a_missing_one_is_not_news() {
        let signature = Error::SignatureUtf8("not a signature".into());
        let unreadable =
            Error::Serialization(serde_json::from_str::<u8>("{").expect_err("not a number"));
        let wrong_version = Error::SignedVersionMismatch {
            signed: "1.0.0".into(),
            announced: "9.9.9".into(),
        };

        for error in [
            signature,
            unreadable,
            wrong_version,
            Error::MissingSignedVersion,
        ] {
            assert_eq!(classify(&error), CheckResult::Rejected, "{error}");
        }
        for error in [
            Error::ReleaseNotFound,
            Error::Network("offline".into()),
            Error::EmptyEndpoints,
        ] {
            assert_eq!(classify(&error), CheckResult::Unavailable, "{error}");
        }
    }

    #[test]
    fn checks_start_ten_seconds_after_launch_and_repeat_every_six_hours() {
        assert_eq!(FIRST_CHECK_DELAY, Duration::from_secs(10));
        assert_eq!(CHECK_INTERVAL, Duration::from_secs(21_600));
    }

    /// What the scheduler did, in order: waited, or asked the network for a release.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Step {
        Wait(Duration),
        Ask,
    }

    /// Runs the scheduler for `waits` waits, with automatic checks on or off as `automatic` says
    /// at each one, and a transport that only writes down that it was asked.
    fn steps(waits: usize, automatic: impl Fn(usize) -> bool) -> Vec<Step> {
        let first = Duration::from_secs(1);
        let interval = Duration::from_secs(2);
        let taken = std::cell::RefCell::new(Vec::new());
        let waited = std::cell::Cell::new(0);
        run_checks(
            first,
            interval,
            |pause| {
                taken.borrow_mut().push(Step::Wait(pause));
                waited.set(waited.get() + 1);
                waited.get() <= waits
            },
            || automatic(waited.get()),
            || taken.borrow_mut().push(Step::Ask),
        );
        taken.into_inner()
    }

    #[test]
    fn with_automatic_checks_off_the_app_never_reaches_the_network() {
        let taken = steps(5, |_| false);

        assert!(!taken.contains(&Step::Ask), "{taken:?}");
        assert_eq!(
            taken.len(),
            6,
            "it keeps waiting, to look when they are on again"
        );
    }

    #[test]
    fn with_automatic_checks_on_the_app_asks_once_after_the_first_wait_and_once_each_interval() {
        let first = Step::Wait(Duration::from_secs(1));
        let interval = Step::Wait(Duration::from_secs(2));

        assert_eq!(
            steps(3, |_| true),
            [
                first,
                Step::Ask,
                interval,
                Step::Ask,
                interval,
                Step::Ask,
                interval
            ]
        );
    }

    #[test]
    fn each_check_follows_the_setting_as_it_is_then() {
        // Off for the first check, on for the second, off again for the third.
        let taken = steps(3, |waited| waited == 2);

        let asked: Vec<_> = taken
            .iter()
            .enumerate()
            .filter(|(_, step)| **step == Step::Ask)
            .map(|(at, _)| at)
            .collect();
        assert_eq!(asked, [2], "{taken:?}");
    }

    #[test]
    fn the_one_address_the_app_asks_by_itself_is_its_releases_on_github() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("the app's config");
        let linux: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.linux.conf.json"))
                .expect("the Linux config");

        assert_eq!(
            config["plugins"]["updater"]["endpoints"],
            serde_json::json!([
                "https://github.com/valasme/arden-code/releases/latest/download/latest.json"
            ])
        );
        assert!(
            linux["plugins"]["updater"].get("endpoints").is_none(),
            "Linux asks the same address"
        );
    }
}
