//! The running settings: the current values, changes, and watching the file for hand edits.

use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;
use std::time::Duration;

use arden_core::error::{AppError, ErrorCode};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::settings::{SettingChange, SettingKey, Settings, ShortcutRefused};
use crate::store;

/// How long the file must stay quiet before a hand edit is read.
const QUIET_PERIOD: Duration = Duration::from_millis(200);

/// How long to wait for an editor that has emptied the file and not yet filled it.
const EDITOR_GRACE: Duration = Duration::from_millis(300);

type Listener = Arc<dyn Fn(&Settings, Option<&AppError>) + Send + Sync>;

struct State {
    settings: Settings,
    /// The problem found at startup, handed over once.
    startup_notice: Option<AppError>,
    /// Why nothing may be saved to the file, while it must be left as it is (`ARD-SET-006`,
    /// `ARD-SET-007`). Fixing the file by hand lifts it.
    read_only: Option<AppError>,
}

/// What a change is refused with while the file must be left as it is.
fn refusal(loaded: &store::Loaded) -> Option<AppError> {
    loaded.read_only.then(|| {
        let reason = loaded
            .notice
            .as_ref()
            .and_then(|notice| notice.details.clone())
            .unwrap_or_default();
        AppError::new(ErrorCode::SettingsReadOnly).with_details(reason)
    })
}

/// The error for a refused change to the shortcuts.
#[allow(clippy::needless_pass_by_value)] // Used as `map_err(refused)`.
fn refused(refusal: ShortcutRefused) -> AppError {
    AppError::new(ErrorCode::ShortcutRefused).with_details(refusal.describe())
}

struct Inner {
    dir: PathBuf,
    /// Held by whoever changes the settings, from reading them to announcing them: a change through
    /// the app, or reading the file again after it changed. So one never works from what the other
    /// is replacing, and the announcements come in the order of the changes.
    writer: Mutex<()>,
    state: Mutex<State>,
    listeners: Mutex<Vec<Listener>>,
    /// How many times the file was read again after it changed, announced or not. Tests wait on
    /// it to know the watcher has seen and handled a change, instead of sleeping.
    reloads: Mutex<u64>,
    reloaded: Condvar,
}

impl Inner {
    /// Tells every listener, each on its own: the list is not held while they run, so a listener may
    /// add another, and one that fails stops neither the others nor the change.
    fn announce(&self, settings: &Settings, notice: Option<&AppError>) {
        let listeners: Vec<Listener> = match self.listeners.lock() {
            Ok(listeners) => listeners.clone(),
            Err(_) => return,
        };
        for listener in listeners {
            let told = panic::catch_unwind(AssertUnwindSafe(|| listener(settings, notice)));
            if told.is_err() {
                tracing::warn!("a settings listener failed; the others were still told");
            }
        }
    }

    fn write(&self) -> MutexGuard<'_, ()> {
        // Nothing that holds it can leave the settings half changed, so a poisoned lock is still good.
        self.writer.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Reads the file again after it changed, and announces what is different.
    fn reload(&self) {
        // An editor may leave the file empty, or delete it, for a moment while it saves. Look again
        // before deciding that the file is broken or gone.
        if !store::is_usable(&self.dir) || !self.dir.join(store::FILE).exists() {
            thread::sleep(EDITOR_GRACE);
        }
        // A file that is gone while the app runs is not a first launch: the settings stay as they
        // are, and the next change writes them back. Nothing puts the defaults in its place.
        if self.dir.join(store::FILE).exists() {
            self.read_with(|| store::load(&self.dir));
        }
        if let Ok(mut reloads) = self.reloads.lock() {
            *reloads += 1;
        }
        self.reloaded.notify_all();
    }

    /// Takes in the settings `read` finds in the file, and announces them when they are different.
    fn read_with(&self, read: impl FnOnce() -> store::Loaded) {
        let _writing = self.write();
        let loaded = read();
        let changed = match self.state.lock() {
            Ok(mut state) => {
                state.read_only = refusal(&loaded);
                let changed = state.settings != loaded.settings || loaded.notice.is_some();
                if changed {
                    state.settings = loaded.settings.clone();
                }
                changed
            }
            Err(_) => false,
        };
        if changed {
            self.announce(&loaded.settings, loaded.notice.as_ref());
        }
    }

    /// Makes a change to the settings, saves it and announces it. A change that changes nothing is not
    /// saved.
    fn modify(&self, change: impl FnOnce(&mut Settings)) -> Result<Settings, AppError> {
        self.commit(
            |current| {
                let mut next = current.clone();
                change(&mut next);
                (next != *current).then_some(next)
            },
            store::save,
        )
    }

    /// Makes a change that may be refused. A refused change saves and announces nothing.
    fn try_modify(
        &self,
        change: impl FnOnce(&mut Settings) -> Result<(), AppError>,
    ) -> Result<Settings, AppError> {
        let mut refusal = None;
        let result = self.commit(
            |current| {
                let mut next = current.clone();
                match change(&mut next) {
                    Ok(()) => (next != *current).then_some(next),
                    Err(error) => {
                        refusal = Some(error);
                        None
                    }
                }
            },
            store::save,
        );
        refusal.map_or(result, Err)
    }

    /// Takes the settings of a backup, saved with what a person added to it even when no setting
    /// changes, and announces them.
    fn import(&self, imported: &store::Imported) -> Result<Settings, AppError> {
        self.commit(
            |_| Some(imported.settings.clone()),
            |dir, _| store::save_imported(dir, imported),
        )
    }

    /// Works out the next settings from the current ones with `next`, saves them with `save` and only
    /// then takes them in, announcing them when they differ. `next` returning nothing leaves
    /// everything as it is.
    fn commit(
        &self,
        next: impl FnOnce(&Settings) -> Option<Settings>,
        save: impl FnOnce(&Path, &Settings) -> Result<(), AppError>,
    ) -> Result<Settings, AppError> {
        let _writing = self.write();
        let current = {
            let state = self.state.lock().expect("settings lock");
            if let Some(refused) = &state.read_only {
                return Err(refused.clone());
            }
            state.settings.clone()
        };
        let Some(next) = next(&current) else {
            return Ok(current);
        };
        // Saved before anyone sees it: a change that cannot be saved leaves the settings as they were.
        save(&self.dir, &next)?;
        self.state.lock().expect("settings lock").settings = next.clone();
        if next != current {
            self.announce(&next, None);
        }
        Ok(next)
    }
}

/// Watches the settings folder and reloads when `settings.json` changes. The thread ends when the
/// service is dropped.
fn watch(inner: &Arc<Inner>) -> Option<RecommendedWatcher> {
    let (notify_change, changes) = mpsc::channel::<()>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event
            && !matches!(event.kind, EventKind::Access(_))
            && event
                .paths
                .iter()
                .any(|path| path.file_name().is_some_and(|name| name == store::FILE))
        {
            let _ = notify_change.send(());
        }
    })
    .ok()?;
    watcher
        .watch(&inner.dir, RecursiveMode::NonRecursive)
        .ok()?;

    let inner: Weak<Inner> = Arc::downgrade(inner);
    thread::spawn(move || {
        while changes.recv().is_ok() {
            loop {
                match changes.recv_timeout(QUIET_PERIOD) {
                    Ok(()) => {}
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            let Some(inner) = inner.upgrade() else { return };
            inner.reload();
        }
    });
    Some(watcher)
}

/// The settings while the app runs.
pub struct SettingsService {
    inner: Arc<Inner>,
    /// Kept alive so that the folder stays watched. `None` when watching is not possible, in which
    /// case hand edits are only noticed after a restart.
    _watcher: Option<RecommendedWatcher>,
}

impl SettingsService {
    /// Loads the settings from `dir` (creating the files on a first launch) and starts watching
    /// them. It never fails: a file that cannot be used becomes a notice and the defaults.
    #[must_use]
    pub fn start(dir: &Path) -> Self {
        let loaded = store::load(dir);
        let inner = Arc::new(Inner {
            dir: dir.to_path_buf(),
            writer: Mutex::new(()),
            state: Mutex::new(State {
                read_only: refusal(&loaded),
                settings: loaded.settings,
                startup_notice: loaded.notice,
            }),
            listeners: Mutex::new(Vec::new()),
            reloads: Mutex::new(0),
            reloaded: Condvar::new(),
        });
        let watcher = watch(&inner);
        if watcher.is_none() {
            tracing::warn!("the settings folder cannot be watched; hand edits need a restart");
        }
        Self {
            inner,
            _watcher: watcher,
        }
    }

    /// The settings now.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    #[must_use]
    pub fn get(&self) -> Settings {
        self.inner
            .state
            .lock()
            .expect("settings lock")
            .settings
            .clone()
    }

    /// The problem found when the app started, if any. It is handed over once, so the person is only
    /// told once.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    #[must_use]
    pub fn take_notice(&self) -> Option<AppError> {
        self.inner
            .state
            .lock()
            .expect("settings lock")
            .startup_notice
            .take()
    }

    /// Calls `listener` whenever the settings change, whether through [`Self::update`] or by a
    /// hand edit of the file, in the order of the changes. The notice is set when the file was
    /// unusable and the defaults took over. A listener must not change the settings itself: the
    /// change it is told of has not finished until every listener has been told.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the listeners, which nothing does.
    pub fn subscribe(
        &self,
        listener: impl Fn(&Settings, Option<&AppError>) + Send + Sync + 'static,
    ) {
        self.inner
            .listeners
            .lock()
            .expect("listeners lock")
            .push(Arc::new(listener));
    }

    /// Changes one setting, saves it, and announces it.
    ///
    /// # Errors
    ///
    /// `ARD-SET-001` when the file cannot be written. The setting then stays as it was.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    pub fn update(&self, change: SettingChange) -> Result<Settings, AppError> {
        self.inner.modify(|settings| settings.apply(change))
    }

    /// Puts one setting back to its default, saves it and announces it.
    ///
    /// # Errors
    ///
    /// `ARD-SET-001` when the file cannot be written. The setting then stays as it was.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    pub fn reset(&self, key: SettingKey) -> Result<Settings, AppError> {
        self.inner.modify(|settings| settings.reset(key))
    }

    /// Gives a command a shortcut, in place of `replacing` or after its others, and with `take`
    /// takes it from the command that has it: one change, saved once and announced once (ADR 0102).
    ///
    /// # Errors
    ///
    /// `ARD-SET-008` when the shortcut is refused, such as when another command has it and `take`
    /// is not set; `ARD-SET-001` when the file cannot be written. Nothing changes then.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    pub fn assign_shortcut(
        &self,
        command: &str,
        replacing: Option<&str>,
        shortcut: &str,
        take: bool,
    ) -> Result<Settings, AppError> {
        self.inner.try_modify(|settings| {
            settings
                .assign_shortcut(command, replacing, shortcut, take)
                .map_err(refused)
        })
    }

    /// Takes one shortcut away from a command, saves it and announces it.
    ///
    /// # Errors
    ///
    /// `ARD-SET-008` when the command does not have the shortcut, `ARD-SET-001` when the file cannot
    /// be written. Nothing changes then.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    pub fn remove_shortcut(&self, command: &str, shortcut: &str) -> Result<Settings, AppError> {
        self.inner
            .try_modify(|settings| settings.remove_shortcut(command, shortcut).map_err(refused))
    }

    /// Gives one command (or, with `None`, every command) its default shortcuts again. A default
    /// another command has now is taken from it with `take`; without, the reset is refused.
    ///
    /// # Errors
    ///
    /// `ARD-SET-008` when the reset is refused, `ARD-SET-001` when the file cannot be written.
    /// Nothing changes then.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    pub fn reset_shortcuts(&self, command: Option<&str>, take: bool) -> Result<Settings, AppError> {
        self.inner
            .try_modify(|settings| settings.reset_shortcuts(command, take).map_err(refused))
    }

    /// Replaces the settings with the ones in a file, saves them and announces them. The file is
    /// checked first: when it is not valid the settings stay as they are.
    ///
    /// # Errors
    ///
    /// `ARD-SET-003` when the file is not valid settings, `ARD-SET-001` when saving fails.
    ///
    /// # Panics
    ///
    /// Panics only if another thread panicked while holding the settings, which nothing does.
    pub fn import_from(&self, path: &Path) -> Result<Settings, AppError> {
        self.inner.import(&store::import_from(path)?)
    }

    /// Writes a backup of the settings to a file of the person's choosing, with what a person added
    /// to `settings.json`.
    ///
    /// # Errors
    ///
    /// `ARD-SET-004` when the file cannot be written.
    pub fn export_to(&self, path: &Path) -> Result<(), AppError> {
        store::export_to(path, &self.inner.dir, &self.get())
    }

    /// Puts every setting back to its default, saves and announces them.
    ///
    /// # Errors
    ///
    /// `ARD-SET-001` when the file cannot be written. The settings then stay as they were.
    pub fn reset_all(&self) -> Result<Settings, AppError> {
        self.inner
            .modify(|settings| *settings = Settings::default())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use arden_core::error::ErrorCode;

    use super::*;
    use crate::settings::{SettingChange, SettingKey, Settings, Theme};
    use crate::store;

    type Announcements = Arc<Mutex<Vec<(Settings, Option<ErrorCode>)>>>;

    fn listen(service: &SettingsService) -> Announcements {
        let seen: Announcements = Arc::default();
        let sink = Arc::clone(&seen);
        service.subscribe(move |settings, notice| {
            sink.lock()
                .unwrap()
                .push((settings.clone(), notice.map(|notice| notice.code)));
        });
        seen
    }

    /// Waits, five seconds at most, until the watcher has read the file again after a change
    /// `count` times in all, and says whether it did. A test that waits on this has seen the
    /// change handled; one that slept could pass with no change seen at all.
    fn reloaded(service: &SettingsService, count: u64) -> bool {
        let inner = &service.inner;
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut reloads = inner.reloads.lock().unwrap();
        while *reloads < count {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            reloads = inner.reloaded.wait_timeout(reloads, left).unwrap().0;
        }
        true
    }

    /// Waits for something that happens on another thread, up to five seconds.
    fn eventually(mut condition: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if condition() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    fn write_settings(folder: &Path, text: &str) {
        fs::write(folder.join("settings.json"), text).unwrap();
    }

    #[test]
    fn starts_with_the_defaults_and_no_notice_on_a_first_launch() {
        let folder = tempfile::tempdir().unwrap();

        let service = SettingsService::start(folder.path());

        assert_eq!(service.get(), Settings::default());
        assert!(service.take_notice().is_none());
    }

    #[test]
    fn a_broken_file_at_startup_becomes_a_notice_that_is_handed_over_once() {
        let folder = tempfile::tempdir().unwrap();
        write_settings(folder.path(), "{ broken");

        let service = SettingsService::start(folder.path());

        assert_eq!(service.get(), Settings::default());
        assert_eq!(
            service.take_notice().map(|notice| notice.code),
            Some(ErrorCode::SettingsInvalid)
        );
        assert!(service.take_notice().is_none(), "the person is told once");
    }

    #[test]
    fn a_change_is_saved_and_announced_once() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        let updated = service
            .update(SettingChange::AppearanceTheme(Theme::Dark))
            .unwrap();

        assert_eq!(updated.appearance.theme, Theme::Dark);
        assert_eq!(service.get().appearance.theme, Theme::Dark);
        assert_eq!(
            store::load(folder.path()).settings.appearance.theme,
            Theme::Dark
        );
        // The file watcher sees the service's own save too. It must not be announced again.
        assert!(reloaded(&service, 1), "the watcher never saw the save");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1, "{seen:?}");
        assert_eq!(seen[0].0.appearance.theme, Theme::Dark);
    }

    #[test]
    fn a_setting_can_be_reset_and_the_reset_is_saved_and_announced() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service.update(SettingChange::AppearanceZoom(150)).unwrap();
        let seen = listen(&service);

        let reset = service.reset(SettingKey::AppearanceZoom).unwrap();

        assert_eq!(reset.appearance.zoom, 100);
        assert_eq!(store::load(folder.path()).settings.appearance.zoom, 100);
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn resetting_a_setting_that_is_already_the_default_announces_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        service.reset(SettingKey::AppearanceZoom).unwrap();

        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_shortcut_is_saved_written_one_way_announced_and_survives_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        let changed = service
            .assign_shortcut("palette.open", Some("Ctrl+K"), "shift+ctrl+o", false)
            .unwrap();

        assert_eq!(
            changed.keyboard.shortcuts["palette.open"],
            ["Ctrl+Shift+O", "Ctrl+Shift+P"]
        );
        assert_eq!(seen.lock().unwrap().len(), 1);
        drop(service);
        let restarted = SettingsService::start(folder.path());
        assert_eq!(
            restarted.get().keyboard.shortcuts["palette.open"],
            ["Ctrl+Shift+O", "Ctrl+Shift+P"]
        );
    }

    #[test]
    fn a_shortcut_taken_from_another_command_is_one_save_and_one_announcement() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        let changed = service
            .assign_shortcut("palette.open", Some("Ctrl+K"), "Ctrl+B", true)
            .unwrap();

        assert_eq!(
            changed.shortcuts_of("palette.open"),
            ["Ctrl+B", "Ctrl+Shift+P"]
        );
        assert_eq!(changed.shortcuts_of("sidebar.toggle"), Vec::<String>::new());
        assert_eq!(seen.lock().unwrap().len(), 1);
        assert_eq!(store::load(folder.path()).settings, changed);
    }

    #[test]
    fn a_refused_shortcut_says_why_and_saves_and_announces_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        let error = service
            .assign_shortcut("palette.open", Some("Ctrl+K"), "Ctrl+B", false)
            .unwrap_err();

        assert_eq!(error.code, ErrorCode::ShortcutRefused);
        assert_eq!(
            error.details.as_deref(),
            Some("sidebar.toggle has the shortcut")
        );
        assert!(seen.lock().unwrap().is_empty());
        assert_eq!(service.get(), Settings::default());
    }

    #[test]
    fn shortcuts_can_be_removed_and_reset_one_at_a_time_or_all_at_once() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service
            .assign_shortcut("palette.open", Some("Ctrl+K"), "Ctrl+Shift+O", false)
            .unwrap();
        service.remove_shortcut("sidebar.toggle", "Ctrl+B").unwrap();

        let one = service
            .reset_shortcuts(Some("palette.open"), false)
            .unwrap();
        assert_eq!(
            one.keyboard.shortcuts.keys().collect::<Vec<_>>(),
            ["sidebar.toggle"]
        );

        let all = service.reset_shortcuts(None, false).unwrap();
        assert!(all.keyboard.shortcuts.is_empty());
        assert!(
            store::load(folder.path())
                .settings
                .keyboard
                .shortcuts
                .is_empty()
        );
    }

    #[test]
    fn everything_can_be_reset_at_once() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service.update(SettingChange::AppearanceZoom(150)).unwrap();
        service
            .assign_shortcut("palette.open", Some("Ctrl+K"), "Ctrl+Shift+O", false)
            .unwrap();
        let seen = listen(&service);

        let reset = service.reset_all().unwrap();

        assert_eq!(reset, Settings::default());
        assert_eq!(store::load(folder.path()).settings, Settings::default());
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn settings_from_a_file_replace_the_current_ones_and_are_announced() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let mut wanted = Settings::default();
        wanted.apply(SettingChange::AppearanceTheme(Theme::Light));
        let file = folder.path().join("wanted.json");
        store::export_to(&file, folder.path(), &wanted).unwrap();
        let seen = listen(&service);

        let imported = service.import_from(&file).unwrap();

        assert_eq!(imported.appearance.theme, Theme::Light);
        assert_eq!(service.get(), wanted);
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_file_that_is_not_settings_changes_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service.update(SettingChange::AppearanceZoom(150)).unwrap();
        let file = folder.path().join("bad.json");
        fs::write(&file, "not json").unwrap();
        let seen = listen(&service);

        let error = service.import_from(&file).unwrap_err();

        assert_eq!(error.code, ErrorCode::SettingsImport);
        assert_eq!(service.get().appearance.zoom, 150);
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn the_settings_can_be_exported() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service.update(SettingChange::AppearanceZoom(150)).unwrap();
        let file = folder.path().join("out.json");

        service.export_to(&file).unwrap();

        assert_eq!(
            store::import_from(&file).unwrap().settings.appearance.zoom,
            150
        );
    }

    #[test]
    fn a_hand_edit_is_picked_up_and_announced() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        write_settings(
            folder.path(),
            r#"{"version":1,"appearance":{"theme":"light"}}"#,
        );

        assert!(eventually(|| service.get().appearance.theme == Theme::Light));
        assert!(eventually(|| !seen.lock().unwrap().is_empty()));
        assert_eq!(seen.lock().unwrap()[0].0.appearance.theme, Theme::Light);
    }

    #[test]
    fn a_hand_edit_that_changes_nothing_is_not_announced() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        // Same settings, different layout and an added key of the person's own.
        write_settings(
            folder.path(),
            r#"{ "version": 1, "note": "mine", "appearance": { "theme": "system" } }"#,
        );

        assert!(reloaded(&service, 1), "the watcher never saw the edit");
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_broken_hand_edit_falls_back_to_the_defaults_and_says_so() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service
            .update(SettingChange::AppearanceTheme(Theme::Dark))
            .unwrap();
        let seen = listen(&service);

        write_settings(folder.path(), r#"{"appearance":{"theme":"purple"}}"#);

        assert!(eventually(|| !seen.lock().unwrap().is_empty()));
        let (settings, notice) = seen.lock().unwrap()[0].clone();
        assert_eq!(settings, Settings::default());
        assert_eq!(notice, Some(ErrorCode::SettingsInvalid));
        assert!(fs::read_dir(folder.path()).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("settings.invalid-")
        }));
    }

    #[test]
    fn a_file_that_is_being_written_is_not_mistaken_for_a_broken_one() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);

        // Some editors empty the file first and fill it a moment later.
        write_settings(folder.path(), "");
        std::thread::sleep(Duration::from_millis(80));
        write_settings(
            folder.path(),
            r#"{"version":1,"appearance":{"theme":"dark"}}"#,
        );

        assert!(eventually(|| service.get().appearance.theme == Theme::Dark));
        // The read that found it dark has finished, and announced what it found.
        assert!(reloaded(&service, 1));
        assert!(
            seen.lock()
                .unwrap()
                .iter()
                .all(|(_, notice)| notice.is_none())
        );
        assert!(!fs::read_dir(folder.path()).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("settings.invalid-")
        }));
    }

    #[test]
    fn a_file_that_goes_missing_while_the_app_runs_keeps_the_settings_and_is_not_made_again() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service
            .update(SettingChange::AppearanceTheme(Theme::Dark))
            .unwrap();
        let seen = listen(&service);

        fs::remove_file(folder.path().join("settings.json")).unwrap();

        assert!(reloaded(&service, 1));
        assert_eq!(service.get().appearance.theme, Theme::Dark);
        assert!(seen.lock().unwrap().is_empty(), "nothing changed");
        assert!(
            !folder.path().join("settings.json").exists(),
            "the defaults are not written in its place"
        );
        // The next change brings the file back, with the settings as they are.
        service.update(SettingChange::AppearanceZoom(110)).unwrap();
        let saved = store::peek(folder.path()).expect("the file is back");
        assert_eq!(saved.appearance.theme, Theme::Dark);
    }

    #[test]
    fn settings_from_a_newer_arden_code_are_never_written_over_until_the_file_is_fixed() {
        let folder = tempfile::tempdir().unwrap();
        let newer = r#"{ "version": 99, "appearance": { "theme": "dark" } }"#;
        write_settings(folder.path(), newer);
        let service = SettingsService::start(folder.path());

        let refused = service.update(SettingChange::AppearanceTheme(Theme::Light));

        assert_eq!(
            refused.map_err(|error| error.code),
            Err(ErrorCode::SettingsReadOnly)
        );
        assert_eq!(
            fs::read_to_string(folder.path().join("settings.json")).unwrap(),
            newer
        );
        // Fixing the file by hand is the way out.
        write_settings(folder.path(), r#"{ "version": 1 }"#);
        assert!(eventually(|| service
            .update(SettingChange::AppearanceTheme(Theme::Light))
            .is_ok()));
    }

    #[test]
    fn a_change_made_while_the_file_is_read_again_is_kept_and_announced_last() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let seen = listen(&service);
        let inner = &service.inner;

        std::thread::scope(|scope| {
            let mut change = None;
            inner.read_with(|| {
                // The file as it was before the change below.
                let before = store::load(folder.path());
                change = Some(scope.spawn(|| {
                    inner.modify(|settings| {
                        settings.apply(SettingChange::AppearanceZoom(150));
                    })
                }));
                // Time for the change to finish first, if nothing makes it wait.
                std::thread::sleep(Duration::from_millis(300));
                before
            });
            change.unwrap().join().unwrap().unwrap();
        });

        assert_eq!(service.get().appearance.zoom, 150);
        assert_eq!(store::load(folder.path()).settings.appearance.zoom, 150);
        let seen = seen.lock().unwrap();
        assert_eq!(
            seen.last().map(|(settings, _)| settings.appearance.zoom),
            Some(150)
        );
    }

    #[test]
    fn a_listener_may_listen_for_more_while_it_is_told() {
        let folder = tempfile::tempdir().unwrap();
        let service = Arc::new(SettingsService::start(folder.path()));
        let inner = Arc::downgrade(&service.inner);
        service.subscribe(move |_, _| {
            if let Some(inner) = inner.upgrade() {
                inner
                    .listeners
                    .lock()
                    .unwrap()
                    .push(Arc::new(|_: &Settings, _: Option<&AppError>| {}));
            }
        });

        let (done, finished) = std::sync::mpsc::channel();
        let changing = Arc::clone(&service);
        std::thread::spawn(move || {
            let _ = done.send(changing.update(SettingChange::AppearanceZoom(150)).is_ok());
        });

        assert_eq!(finished.recv_timeout(Duration::from_secs(5)), Ok(true));
    }

    #[test]
    fn a_listener_that_fails_stops_neither_the_change_nor_the_others() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        service.subscribe(|_, _| panic!("a listener that fails"));
        let seen = listen(&service);

        let changed = service.update(SettingChange::AppearanceZoom(150));

        assert_eq!(changed.map(|settings| settings.appearance.zoom), Ok(150));
        assert_eq!(seen.lock().unwrap().len(), 1);
        assert_eq!(
            service
                .update(SettingChange::AppearanceZoom(160))
                .map(|s| s.appearance.zoom),
            Ok(160)
        );
    }

    #[test]
    fn imported_settings_bring_back_what_a_person_added() {
        let folder = tempfile::tempdir().unwrap();
        let service = SettingsService::start(folder.path());
        let file = folder.path().join("backup.json");
        fs::write(
            &file,
            r#"{"version":1,"note":"mine","appearance":{"theme":"dark"}}"#,
        )
        .unwrap();

        service.import_from(&file).unwrap();

        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(folder.path().join("settings.json")).unwrap())
                .unwrap();
        assert_eq!(saved["note"], "mine");
        assert_eq!(service.get().appearance.theme, Theme::Dark);
    }
}
