//! Putting the command's folder on the user's `PATH`, and taking it off again.
//!
//! The user's `PATH` is the value `Path` under `HKEY_CURRENT_USER\Environment`. It is usually of
//! the kind `REG_EXPAND_SZ`, which may hold variables such as `%USERPROFILE%`; those must stay as
//! they are written, so the value is read and written without expanding it, and keeps its kind.
//! Changing it needs no administrator.
//!
//! Only an entry Arden Code added is ever taken off: the entry, spelled as it was added, is recorded
//! when it is added, and an entry that was there already is the person's. A change is made under a
//! lock every Arden Code command shares, and the value is read again just before it is written, so
//! that a change someone else made meanwhile is not lost. A value that is not Unicode text is left
//! as it is, as its text could not be written back exactly.

use std::io;
use std::path::Path;

/// The key under `HKEY_CURRENT_USER` that holds the user's environment variables.
pub const ENVIRONMENT_KEY: &str = "Environment";
/// The variable.
pub const PATH_VALUE: &str = "Path";
/// The key under `HKEY_CURRENT_USER` that holds the entry the installer added: the one the installer
/// keeps its folder in (`Software\<publisher>\<product>`).
pub const RECORD_KEY: &str = r"Software\valasme\Arden Code";
/// The value that holds it.
pub const RECORD_VALUE: &str = "TerminalCommandPathEntry";

/// A list in a value under `HKEY_CURRENT_USER`, and where the entry Arden Code added to it is
/// recorded. A test uses keys of its own instead of the real `PATH`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place<'a> {
    pub key: &'a str,
    pub value: &'a str,
    pub record_key: &'a str,
    pub record_value: &'a str,
}

/// The user's `PATH`, and the record of the entry the installer added to it.
pub const USER_PATH: Place<'static> = Place {
    key: ENVIRONMENT_KEY,
    value: PATH_VALUE,
    record_key: RECORD_KEY,
    record_value: RECORD_VALUE,
};

/// Puts a folder on the user's `PATH`, when it is not there already, and records that Arden Code
/// added it.
///
/// # Errors
///
/// Returns an error when the registry cannot be read or written, the folder or the `PATH` is not
/// Unicode text, or another change to it does not end.
pub fn add_to_user_path(folder: &Path) -> io::Result<()> {
    if add(USER_PATH, unicode(folder)?)? {
        broadcast_environment_change();
    }
    Ok(())
}

/// Takes a folder off the user's `PATH`, when Arden Code put it there.
///
/// # Errors
///
/// Returns an error when the registry cannot be read or written, the folder or the `PATH` is not
/// Unicode text, or another change to it does not end.
pub fn remove_from_user_path(folder: &Path) -> io::Result<()> {
    if remove(USER_PATH, unicode(folder)?)? {
        broadcast_environment_change();
    }
    Ok(())
}

fn unicode(folder: &Path) -> io::Result<&str> {
    folder.to_str().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "the command's folder has a name that is not Unicode text",
        )
    })
}

/// Adds a folder at the end of the list, when it is not there in any spelling, and records the
/// entry. Says whether the list was changed.
///
/// # Errors
///
/// Returns an error when the registry cannot be read or written, the list is not Unicode text, or
/// another change to it does not end.
#[cfg(windows)]
pub fn add(place: Place, folder: &str) -> io::Result<bool> {
    windows_registry::add(place, folder)
}

/// Takes the entry recorded for this folder off the list, and forgets it. An entry in another
/// spelling, or one that was never recorded, stays. Says whether the list was changed.
///
/// # Errors
///
/// Returns an error when the registry cannot be read or written, the list is not Unicode text, or
/// another change to it does not end.
#[cfg(windows)]
pub fn remove(place: Place, folder: &str) -> io::Result<bool> {
    windows_registry::remove(place, folder)
}

/// Without Windows there is no registry: the installer options are refused before they get here.
///
/// # Errors
///
/// Always.
#[cfg(not(windows))]
pub fn add(_place: Place, _folder: &str) -> io::Result<bool> {
    let _ = crate::path_list::with_entry;
    Err(io::ErrorKind::Unsupported.into())
}

/// Without Windows there is no registry: the installer options are refused before they get here.
///
/// # Errors
///
/// Always.
#[cfg(not(windows))]
pub fn remove(_place: Place, _folder: &str) -> io::Result<bool> {
    let _ = crate::path_list::without_added;
    Err(io::ErrorKind::Unsupported.into())
}

/// Tells programs that are running that the environment changed, so a terminal opened from now on
/// sees the new `PATH` without signing out.
fn broadcast_environment_change() {
    #[cfg(windows)]
    windows_registry::broadcast();
}

#[cfg(windows)]
mod windows_registry {
    use std::io;

    use windows::Win32::Foundation::{
        CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS, HANDLE, LPARAM,
        WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT, WIN32_ERROR, WPARAM,
    };
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE,
        REG_SZ, REG_VALUE_TYPE, RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegQueryValueExW,
        RegSetValueExW,
    };
    use windows::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};
    use windows::Win32::UI::WindowsAndMessaging::{
        HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
    };
    use windows::core::PCWSTR;

    use super::Place;
    use crate::path_list;

    /// The lock every Arden Code command takes before it changes the `PATH`, in the person's own
    /// session.
    const LOCK_NAME: &str = r"Local\ArdenCode.UserPath";
    /// How long a change waits for another one to end.
    const LOCK_PATIENCE_MS: u32 = 30_000;
    /// How many times a change is tried again when the value changed under it, or grew while it
    /// was read.
    const ATTEMPTS: usize = 5;

    pub(super) fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn os_error(code: WIN32_ERROR) -> io::Error {
        io::Error::from_raw_os_error(i32::try_from(code.0).unwrap_or(i32::MAX))
    }

    /// The lock, held until it goes out of scope.
    struct Lock(HANDLE);

    impl Lock {
        #[allow(unsafe_code)]
        fn take() -> io::Result<Self> {
            let name = wide(LOCK_NAME);
            // SAFETY: `name` is a null-terminated string that lives for the call.
            let handle = unsafe { CreateMutexW(None, false, PCWSTR(name.as_ptr())) }
                .map_err(io::Error::other)?;
            // SAFETY: `handle` is the mutex just opened, closed only here or by `Drop`.
            let waited = unsafe { WaitForSingleObject(handle, LOCK_PATIENCE_MS) };
            // A lock left by a command that ended while holding it is ours now, and the value it
            // was changing is read again before it is written.
            if waited == WAIT_OBJECT_0 || waited == WAIT_ABANDONED {
                return Ok(Self(handle));
            }
            // SAFETY: the handle is ours, and not held.
            unsafe {
                let _ = CloseHandle(handle);
            }
            Err(if waited == WAIT_TIMEOUT {
                io::Error::new(
                    io::ErrorKind::TimedOut,
                    "another change to the PATH did not end",
                )
            } else {
                io::Error::last_os_error()
            })
        }
    }

    impl Drop for Lock {
        #[allow(unsafe_code)]
        fn drop(&mut self) {
            // SAFETY: this thread holds the mutex, opened by `take` and closed only here.
            unsafe {
                let _ = ReleaseMutex(self.0);
                let _ = CloseHandle(self.0);
            }
        }
    }

    /// Closes a registry key when it goes out of scope.
    struct Key(HKEY);

    impl Drop for Key {
        #[allow(unsafe_code)]
        fn drop(&mut self) {
            // SAFETY: the key was opened by `open` and is closed only here.
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    /// Opens (or makes) a key under `HKEY_CURRENT_USER` for reading and writing.
    #[allow(unsafe_code)]
    fn open(path: &str) -> io::Result<Key> {
        let path = wide(path);
        let mut key = HKEY::default();
        // SAFETY: `path` is a null-terminated string that lives for the call, and `key` is a
        // valid place for the answer.
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(path.as_ptr()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_READ | KEY_WRITE,
                None,
                &raw mut key,
                None,
            )
        };
        if status == ERROR_SUCCESS {
            Ok(Key(key))
        } else {
            Err(os_error(status))
        }
    }

    /// What a value holds, as UTF-16 without the end of text, and its kind; nothing when it does
    /// not exist. Variables are not expanded. A value that grows while it is read is read again.
    #[allow(unsafe_code)]
    fn read_units(key: &Key, name: &str) -> io::Result<Option<(Vec<u16>, REG_VALUE_TYPE)>> {
        let name = wide(name);
        for _ in 0..ATTEMPTS {
            let mut kind = REG_VALUE_TYPE::default();
            let mut size = 0_u32;
            // SAFETY: the first call only asks how large the value is; `name` lives for the call.
            let status = unsafe {
                RegQueryValueExW(
                    key.0,
                    PCWSTR(name.as_ptr()),
                    None,
                    Some(&raw mut kind),
                    None,
                    Some(&raw mut size),
                )
            };
            if status == ERROR_FILE_NOT_FOUND {
                return Ok(None);
            }
            if status != ERROR_SUCCESS {
                return Err(os_error(status));
            }
            if kind != REG_SZ && kind != REG_EXPAND_SZ {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the value is not text",
                ));
            }
            let mut buffer = vec![0_u8; size as usize];
            // SAFETY: `buffer` is `size` bytes long, and `size` says so.
            let status = unsafe {
                RegQueryValueExW(
                    key.0,
                    PCWSTR(name.as_ptr()),
                    None,
                    Some(&raw mut kind),
                    Some(buffer.as_mut_ptr()),
                    Some(&raw mut size),
                )
            };
            if status == ERROR_MORE_DATA {
                continue;
            }
            if status != ERROR_SUCCESS {
                return Err(os_error(status));
            }
            let units = buffer[..size as usize]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes(*pair))
                .take_while(|unit| *unit != 0)
                .collect();
            return Ok(Some((units, kind)));
        }
        Err(io::Error::other("the value kept growing while it was read"))
    }

    /// A value as text, with its kind; nothing when it does not exist. A value that is not Unicode
    /// text is refused, as it could not be written back as it was.
    fn read(key: &Key, name: &str) -> io::Result<Option<(String, REG_VALUE_TYPE)>> {
        read_units(key, name)?
            .map(|(units, kind)| {
                String::from_utf16(&units)
                    .map(|text| (text, kind))
                    .map_err(|_| {
                        io::Error::new(
                            io::ErrorKind::InvalidData,
                            "the value is not Unicode text, so it was left as it is",
                        )
                    })
            })
            .transpose()
    }

    #[allow(unsafe_code)]
    fn write_units(key: &Key, name: &str, units: &[u16], kind: REG_VALUE_TYPE) -> io::Result<()> {
        let name = wide(name);
        let bytes: Vec<u8> = units
            .iter()
            .copied()
            .chain(std::iter::once(0))
            .flat_map(u16::to_le_bytes)
            .collect();
        // SAFETY: `name` and `bytes` live for the call, and `bytes` holds the null-terminated
        // text the value's kind promises.
        let status =
            unsafe { RegSetValueExW(key.0, PCWSTR(name.as_ptr()), None, kind, Some(&bytes)) };
        if status == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(os_error(status))
        }
    }

    fn write(key: &Key, name: &str, text: &str, kind: REG_VALUE_TYPE) -> io::Result<()> {
        let units: Vec<u16> = text.encode_utf16().collect();
        write_units(key, name, &units, kind)
    }

    #[allow(unsafe_code)]
    fn forget(key: &Key, name: &str) -> io::Result<()> {
        let name = wide(name);
        // SAFETY: `name` is a null-terminated string that lives for the call.
        let status = unsafe { RegDeleteValueW(key.0, PCWSTR(name.as_ptr())) };
        if status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(os_error(status))
        }
    }

    /// Changes the list as `change` says, unless it says there is nothing to do. The value is read
    /// again just before it is written, and the change made again from what it holds then when it
    /// is not what it was. A list that does not exist is an empty one that expands variables.
    fn update(key: &Key, name: &str, change: impl Fn(&str) -> Option<String>) -> io::Result<bool> {
        for _ in 0..ATTEMPTS {
            let before = read(key, name)?;
            let (list, kind) = before
                .clone()
                .unwrap_or_else(|| (String::new(), REG_EXPAND_SZ));
            let Some(changed) = change(&list) else {
                return Ok(false);
            };
            if read(key, name)? != before {
                continue;
            }
            write(key, name, &changed, kind)?;
            return Ok(true);
        }
        Err(io::Error::other(
            "the PATH kept changing while it was being changed, so it was left as it is",
        ))
    }

    pub fn add(place: Place, folder: &str) -> io::Result<bool> {
        let _lock = Lock::take()?;
        let list = open(place.key)?;
        let current = read(&list, place.value)?.map(|(text, _)| text);
        if path_list::with_entry(current.as_deref().unwrap_or_default(), folder).is_none() {
            // On it already: the person's entry, or one a copy installed before added and
            // recorded, whose record stays.
            return Ok(false);
        }
        // Recorded first, so an entry Arden Code added is never one nobody knows it added.
        let record = open(place.record_key)?;
        write(&record, place.record_value, folder, REG_SZ)?;
        match update(&list, place.value, |list| {
            path_list::with_entry(list, folder)
        }) {
            Ok(true) => Ok(true),
            Ok(false) => {
                // Someone else put it there meanwhile: it is theirs.
                forget(&record, place.record_value)?;
                Ok(false)
            }
            Err(error) => {
                let _ = forget(&record, place.record_value);
                Err(error)
            }
        }
    }

    pub fn remove(place: Place, folder: &str) -> io::Result<bool> {
        let _lock = Lock::take()?;
        let record = open(place.record_key)?;
        let Some((added, _)) = read(&record, place.record_value)? else {
            return Ok(false);
        };
        if !path_list::same_folder(&added, folder) {
            // Added for a copy installed somewhere else.
            return Ok(false);
        }
        let list = open(place.key)?;
        let changed = update(&list, place.value, |list| {
            path_list::without_added(list, &added)
        })?;
        forget(&record, place.record_value)?;
        Ok(changed)
    }

    /// Puts text in a value that expands variables, for a test.
    #[cfg(test)]
    pub fn seed(key_path: &str, value: &str, text: &str) -> io::Result<()> {
        let key = open(key_path)?;
        write(&key, value, text, REG_EXPAND_SZ)
    }

    /// Puts UTF-16 that may not be Unicode text in a value that expands variables, for a test.
    #[cfg(test)]
    pub fn seed_units(key_path: &str, value: &str, units: &[u16]) -> io::Result<()> {
        let key = open(key_path)?;
        write_units(&key, value, units, REG_EXPAND_SZ)
    }

    /// The UTF-16 a value holds, for a test.
    #[cfg(test)]
    pub fn read_raw(key_path: &str, value: &str) -> io::Result<Option<Vec<u16>>> {
        let key = open(key_path)?;
        Ok(read_units(&key, value)?.map(|(units, _)| units))
    }

    /// The text of a value, for a test.
    #[cfg(test)]
    pub fn read_text(key_path: &str, value: &str) -> io::Result<Option<String>> {
        let key = open(key_path)?;
        Ok(read(&key, value)?.map(|(text, _)| text))
    }

    /// The kind of a value, for a test.
    #[cfg(test)]
    pub fn read_kind(key_path: &str, value: &str) -> io::Result<REG_VALUE_TYPE> {
        let key = open(key_path)?;
        Ok(read(&key, value)?.map(|(_, kind)| kind).unwrap_or_default())
    }

    #[allow(unsafe_code)]
    pub fn broadcast() {
        let setting = wide("Environment");
        // SAFETY: `setting` is a null-terminated string that lives for the call. A program that
        // does not answer within five seconds is skipped.
        unsafe {
            let _ = SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                WPARAM(0),
                LPARAM(setting.as_ptr() as isize),
                SMTO_ABORTIFHUNG,
                5000,
                None,
            );
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use std::io;

    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_EXPAND_SZ, RegDeleteTreeW};
    use windows::core::PCWSTR;

    use super::*;

    /// Keys of a test's own, removed at the end, so the real `PATH` is never touched.
    struct TestKey(String);

    impl TestKey {
        fn new(name: &str) -> Self {
            Self(format!(
                r"Software\ArdenCodeTests\{name}-{}",
                std::process::id()
            ))
        }

        fn place(&self) -> Place<'_> {
            self.place_recorded_as("Added")
        }

        fn place_recorded_as<'a>(&'a self, record_value: &'a str) -> Place<'a> {
            Place {
                key: &self.0,
                value: "Path",
                record_key: &self.0,
                record_value,
            }
        }

        fn text(&self) -> Option<String> {
            windows_registry::read_text(&self.0, "Path").expect("readable")
        }

        fn recorded(&self) -> Option<String> {
            windows_registry::read_text(&self.0, "Added").expect("readable")
        }
    }

    impl Drop for TestKey {
        #[allow(unsafe_code)]
        fn drop(&mut self) {
            let path = windows_registry::wide(&self.0);
            // SAFETY: the string is null-terminated and lives for the call.
            unsafe {
                let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(path.as_ptr()));
            }
        }
    }

    const BIN: &str = r"C:\Program Files\Arden Code\bin";

    #[test]
    fn adds_the_folder_once_records_it_and_takes_it_off_again() -> io::Result<()> {
        let key = TestKey::new("new");

        assert!(add(key.place(), BIN)?);
        assert_eq!(key.recorded().as_deref(), Some(BIN));
        assert_eq!(windows_registry::read_kind(&key.0, "Path")?, REG_EXPAND_SZ);
        assert!(
            !add(key.place(), BIN)?,
            "the second time there is nothing to do"
        );
        assert!(remove(key.place(), BIN)?);
        assert_eq!(key.recorded(), None, "the record is forgotten");
        assert!(!remove(key.place(), BIN)?);
        Ok(())
    }

    #[test]
    fn keeps_the_other_entries_and_their_variables_exactly_as_they_were() -> io::Result<()> {
        let key = TestKey::new("variables");
        let before = r"%USERPROFILE%\bin;C:\Tools";
        windows_registry::seed(&key.0, "Path", before)?;

        add(key.place(), BIN)?;

        assert_eq!(key.text(), Some(format!(r"{before};{BIN}")));
        assert_eq!(windows_registry::read_kind(&key.0, "Path")?, REG_EXPAND_SZ);
        remove(key.place(), BIN)?;
        assert_eq!(key.text().as_deref(), Some(before));
        Ok(())
    }

    #[test]
    fn a_very_long_list_is_not_cut_short() -> io::Result<()> {
        let key = TestKey::new("long");
        let list = (0..200)
            .map(|number| format!(r"C:\Some\Long\Folder\Name{number}"))
            .collect::<Vec<_>>()
            .join(";");
        assert!(list.len() > 4000);
        windows_registry::seed(&key.0, "Path", &list)?;

        add(key.place(), BIN)?;

        assert_eq!(key.text(), Some(format!("{list};{BIN}")));
        Ok(())
    }

    #[test]
    fn a_folder_the_person_had_on_the_path_already_is_left_there() -> io::Result<()> {
        let key = TestKey::new("theirs");
        let before = format!(r"C:\Tools;{BIN}");
        windows_registry::seed(&key.0, "Path", &before)?;

        assert!(!add(key.place(), BIN)?);
        assert_eq!(
            key.recorded(),
            None,
            "nothing was added, so nothing is recorded"
        );
        assert!(!remove(key.place(), BIN)?);

        assert_eq!(key.text(), Some(before));
        Ok(())
    }

    #[test]
    fn only_the_entry_it_added_goes_not_one_the_person_wrote_since() -> io::Result<()> {
        let key = TestKey::new("spelling");
        windows_registry::seed(&key.0, "Path", r"C:\Tools")?;
        add(key.place(), BIN)?;
        // The person adds the same folder again, in a spelling of their own.
        let theirs = BIN.to_uppercase();
        windows_registry::seed(&key.0, "Path", &format!(r"{theirs};C:\Tools;{BIN}"))?;

        assert!(remove(key.place(), BIN)?);

        assert_eq!(key.text(), Some(format!(r"{theirs};C:\Tools")));
        Ok(())
    }

    #[test]
    fn a_folder_recorded_for_a_copy_installed_elsewhere_is_not_taken_off() -> io::Result<()> {
        let key = TestKey::new("elsewhere");
        add(key.place(), BIN)?;

        assert!(!remove(key.place(), r"D:\Elsewhere\Arden Code\bin")?);

        assert_eq!(key.text().as_deref(), Some(BIN));
        assert_eq!(key.recorded().as_deref(), Some(BIN));
        Ok(())
    }

    #[test]
    fn a_path_in_any_script_comes_back_exactly_unit_for_unit() -> io::Result<()> {
        let key = TestKey::new("unicode");
        let before = "C:\\Users\\Zo\u{eb}\\bin;%LOCALAPPDATA%\\Programs\\\u{65e5}\u{672c}\\cmd;\
                      D:\\Tools With Spaces ; \\\\server\\share\\\u{1f600};";
        windows_registry::seed(&key.0, "Path", before)?;
        let units: Vec<u16> = before.encode_utf16().collect();

        add(key.place(), BIN)?;
        let added: Vec<u16> = format!(
            "C:\\Users\\Zo\u{eb}\\bin;%LOCALAPPDATA%\\Programs\\\u{65e5}\u{672c}\\cmd;\
                      D:\\Tools With Spaces ; \\\\server\\share\\\u{1f600};{BIN}"
        )
        .encode_utf16()
        .collect();
        assert_eq!(windows_registry::read_raw(&key.0, "Path")?, Some(added));
        remove(key.place(), BIN)?;

        assert_eq!(windows_registry::read_raw(&key.0, "Path")?, Some(units));
        assert_eq!(windows_registry::read_kind(&key.0, "Path")?, REG_EXPAND_SZ);
        Ok(())
    }

    #[test]
    fn a_path_that_is_not_unicode_text_is_left_exactly_as_it_was() -> io::Result<()> {
        let key = TestKey::new("not-unicode");
        // A lone half of a surrogate pair, which no Unicode text holds.
        let units: Vec<u16> = "C:\\Tools;C:\\Bad".encode_utf16().chain([0xD800]).collect();
        windows_registry::seed_units(&key.0, "Path", &units)?;

        let refused = add(key.place(), BIN).expect_err("refused");

        assert_eq!(refused.kind(), io::ErrorKind::InvalidData);
        assert_eq!(windows_registry::read_raw(&key.0, "Path")?, Some(units));
        assert_eq!(key.recorded(), None);
        Ok(())
    }

    #[test]
    fn commands_that_change_the_list_at_once_lose_none_of_each_others_changes() -> io::Result<()> {
        let key = TestKey::new("together");
        windows_registry::seed(&key.0, "Path", r"C:\Tools")?;
        let folders: Vec<String> = (0..8).map(|n| format!(r"C:\Arden {n}\bin")).collect();
        let records: Vec<String> = (0..8).map(|n| format!("Added {n}")).collect();

        std::thread::scope(|scope| {
            for (folder, record) in folders.iter().zip(&records) {
                let place = key.place_recorded_as(record);
                scope.spawn(move || add(place, folder).expect("added"));
            }
        });

        let list = key.text().unwrap_or_default();
        for folder in &folders {
            assert!(
                list.split(';').any(|entry| entry == folder),
                "{folder} in {list}"
            );
        }
        assert!(list.starts_with(r"C:\Tools;"));
        Ok(())
    }
}
