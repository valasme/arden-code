//! Watching registry keys for changes without a timer: the watching thread sleeps until Windows
//! signals that a key changed, or until it is told to stop.

// Registry notifications and events are Win32 calls, and every one is unsafe. Each block says why it
// is sound.
#![allow(unsafe_code)]

use std::ffi::c_void;
use std::sync::{Mutex, PoisonError, mpsc};
use std::thread::{self, JoinHandle};

use windows::Win32::Foundation::{CloseHandle, E_FAIL, HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME,
    RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW,
};
use windows::Win32::System::Threading::{CreateEventW, INFINITE, SetEvent, WaitForMultipleObjects};
use windows::core::{HSTRING, PCWSTR};

/// Calls a function whenever one of the watched keys, or one of their values, changes. The thread
/// ends when this is dropped.
pub struct KeyWatcher {
    /// The event that tells the thread to stop, as a number so the watcher can move between threads.
    stop: isize,
    thread: Option<JoinHandle<()>>,
    /// How each key was being watched when watching started.
    readiness: Vec<(String, Readiness)>,
}

/// How a key is watched.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Readiness {
    /// The key itself.
    Watching,
    /// The key does not exist yet: the nearest key above it is watched, and the key itself once it
    /// is made.
    FromAbove,
    /// Neither the key nor any key above it could be watched.
    NotWatched,
}

impl KeyWatcher {
    /// Starts watching `keys`, paths under `HKEY_CURRENT_USER`. A key that does not exist is watched
    /// from the nearest key above it until it is made, and so is one that is deleted. It returns
    /// once Windows is watching, so a change made right after is not missed.
    ///
    /// # Errors
    ///
    /// Returns an error when Windows cannot make the stop event or the thread, when the thread
    /// ends before it is watching, or when none of the keys can be watched.
    pub fn start(
        keys: &[&str],
        on_change: impl Fn() + Send + 'static,
    ) -> windows::core::Result<Self> {
        // SAFETY: an unnamed manual-reset event that starts unsignaled; `Drop` closes it.
        let stop = unsafe { CreateEventW(None, true, false, PCWSTR::null())? }.0 as isize;
        let paths: Vec<String> = keys.iter().map(|&key| key.to_owned()).collect();
        let (ready, started) = mpsc::channel();
        let spawned = thread::Builder::new()
            .name("registry watcher".to_owned())
            .spawn(move || watch(&paths, handle(stop), &ready, &on_change));
        let thread = match spawned {
            Ok(thread) => thread,
            Err(error) => {
                // SAFETY: the event was made above, and nothing else has it.
                let _ = unsafe { CloseHandle(handle(stop)) };
                return Err(windows::core::Error::new(E_FAIL, error.to_string()));
            }
        };
        // From here the watcher owns the event: dropping it ends the thread and closes the event.
        let mut watcher = Self {
            stop,
            thread: Some(thread),
            readiness: Vec::new(),
        };
        let Ok(readiness) = started.recv() else {
            drop(watcher);
            return Err(windows::core::Error::new(
                E_FAIL,
                "the registry watcher ended before it was watching",
            ));
        };
        for (key, ready) in &readiness {
            match ready {
                Readiness::Watching => {}
                Readiness::FromAbove => {
                    tracing::info!(%key, "a registry key is not there yet; watching the key above it");
                }
                Readiness::NotWatched => {
                    tracing::warn!(%key, "a registry key cannot be watched");
                }
            }
        }
        if !keys.is_empty()
            && readiness
                .iter()
                .all(|(_, ready)| *ready == Readiness::NotWatched)
        {
            drop(watcher);
            return Err(windows::core::Error::new(
                E_FAIL,
                "none of the registry keys could be watched",
            ));
        }
        watcher.readiness = readiness;
        Ok(watcher)
    }

    /// How each key was being watched when watching started.
    #[must_use]
    pub fn readiness(&self) -> &[(String, Readiness)] {
        &self.readiness
    }

    /// Starts watching `keys`, and after each change reads what they hold with `read`. `on_change`
    /// is called only when that differs from what was read last (`first` at the start): Windows
    /// writes several values for one change of a setting, and most leave the reading as it was.
    ///
    /// # Errors
    ///
    /// As [`KeyWatcher::start`].
    pub fn start_reading<T: PartialEq + Send + 'static>(
        keys: &[&str],
        read: impl Fn() -> T + Send + 'static,
        first: T,
        on_change: impl Fn(&T) + Send + 'static,
    ) -> windows::core::Result<Self> {
        let last = Mutex::new(first);
        Self::start(keys, move || {
            let now = read();
            let mut last = last.lock().unwrap_or_else(PoisonError::into_inner);
            if *last != now {
                on_change(&now);
                *last = now;
            }
        })
    }
}

impl Drop for KeyWatcher {
    fn drop(&mut self) {
        // SAFETY: the stop event stays open until it is closed below, after the thread has ended.
        let _ = unsafe { SetEvent(handle(self.stop)) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        // SAFETY: as above; nothing uses the event any more.
        let _ = unsafe { CloseHandle(handle(self.stop)) };
    }
}

fn handle(value: isize) -> HANDLE {
    HANDLE(value as *mut c_void)
}

/// A key being watched, and the event Windows signals when it changes.
struct Watched {
    /// The key asked for.
    path: String,
    /// Whether `key` is the key asked for, or the nearest key above it while it does not exist.
    found: bool,
    key: HKEY,
    event: HANDLE,
}

/// Opens a key under `HKEY_CURRENT_USER` to be watched.
fn open_key(path: &str) -> Option<HKEY> {
    let mut key = HKEY::default();
    // SAFETY: the path is a valid string and `key` is a place for the answer.
    let opened = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(path),
            None,
            KEY_NOTIFY,
            &raw mut key,
        )
    };
    opened.is_ok().then_some(key)
}

impl Watched {
    /// Opens `path`, or while it does not exist the nearest key above it that does, and asks
    /// Windows to signal a change. Notifications come once, so this is asked again after each one.
    fn open(path: &str) -> Option<Self> {
        let mut at = path;
        let key = loop {
            if let Some(key) = open_key(at) {
                break key;
            }
            if at.is_empty() {
                return None;
            }
            at = at.rsplit_once('\\').map_or("", |(above, _)| above);
        };
        let found = at == path;
        // SAFETY: an unnamed auto-reset event that starts unsignaled; `close` closes it.
        let Ok(event) = (unsafe { CreateEventW(None, false, false, PCWSTR::null()) }) else {
            // SAFETY: the key was opened above and nothing else has it.
            let _ = unsafe { RegCloseKey(key) };
            return None;
        };
        let watched = Self {
            path: path.to_owned(),
            found,
            key,
            event,
        };
        if watched.arm().is_ok() {
            Some(watched)
        } else {
            watched.close();
            None
        }
    }

    /// Asks Windows to signal the event at the next change to the key's values or subkeys.
    fn arm(&self) -> windows::core::Result<()> {
        // SAFETY: the key and the event are open, and this thread stays alive while it waits, as an
        // asynchronous notification needs.
        unsafe {
            RegNotifyChangeKeyValue(
                self.key,
                false,
                REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
                Some(self.event),
                true,
            )
        }
        .ok()
    }

    fn close(self) {
        // SAFETY: both were opened by `open` and are closed once, here.
        unsafe {
            let _ = RegCloseKey(self.key);
            let _ = CloseHandle(self.event);
        }
    }
}

/// The watching thread: it sleeps until a key changes or `stop` is signaled.
fn watch(
    paths: &[String],
    stop: HANDLE,
    ready: &mpsc::Sender<Vec<(String, Readiness)>>,
    on_change: &dyn Fn(),
) {
    let mut readiness = Vec::with_capacity(paths.len());
    let mut watched: Vec<Watched> = Vec::with_capacity(paths.len());
    for path in paths {
        match Watched::open(path) {
            Some(opened) => {
                let ready = if opened.found {
                    Readiness::Watching
                } else {
                    Readiness::FromAbove
                };
                readiness.push((path.clone(), ready));
                watched.push(opened);
            }
            None => readiness.push((path.clone(), Readiness::NotWatched)),
        }
    }
    let _ = ready.send(readiness);

    loop {
        let events: Vec<HANDLE> = std::iter::once(stop)
            .chain(watched.iter().map(|watched| watched.event))
            .collect();
        // SAFETY: every handle is an open event, and none is closed while this waits.
        let signaled = unsafe { WaitForMultipleObjects(&events, false, INFINITE) };
        let index = signaled.0.wrapping_sub(WAIT_OBJECT_0.0) as usize;
        // The stop event, or a failure to wait: either way the watching is over.
        let Some(changed) = index.checked_sub(1).filter(|index| *index < watched.len()) else {
            break;
        };
        // Asked again before reading, so a change made while the value is read is not missed. A
        // key watched from above may be there now, and one that was deleted is watched from above.
        let rearmed = watched[changed].found && watched[changed].arm().is_ok();
        if !rearmed {
            let path = watched[changed].path.clone();
            if let Some(again) = Watched::open(&path) {
                std::mem::replace(&mut watched[changed], again).close();
            } else {
                tracing::warn!(key = %path, "stopped watching a registry key");
                watched.remove(changed).close();
            }
        }
        on_change();
    }
    for watched in watched {
        watched.close();
    }
}
