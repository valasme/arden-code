//! Processes: telling one apart from a later one that gets the same number, and waiting for one and
//! everything it started to end.

// Every call into Windows here is unsafe. Each block says why it is sound.
#![allow(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::Child;
use std::str::FromStr;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{
    CloseHandle, FILETIME, HANDLE, WAIT_EVENT, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE, WaitForSingleObject,
};

/// A process: its number, and when it started. Windows gives a number to a new process once the
/// old one with it has ended, so the number alone can mean another process later.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Identity {
    /// The process id.
    pub id: u32,
    /// When it started, in Windows' 100-nanosecond steps since 1601.
    started: u64,
}

impl Identity {
    /// The identity of this process.
    ///
    /// # Errors
    ///
    /// Returns an error when Windows does not say when it started.
    pub fn current() -> io::Result<Self> {
        // SAFETY: the pseudo handle of this process is always valid, and needs no closing.
        let started = started(unsafe { GetCurrentProcess() })?;
        Ok(Self {
            id: std::process::id(),
            started,
        })
    }

    /// The identity of a process this one started.
    ///
    /// # Errors
    ///
    /// Returns an error when Windows does not say when it started.
    pub fn of(child: &Child) -> io::Result<Self> {
        let started = started(HANDLE(child.as_raw_handle()))?;
        Ok(Self {
            id: child.id(),
            started,
        })
    }
}

/// The identity as text, `<id>:<started>`, to hand to another process.
impl fmt::Display for Identity {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}:{}", self.id, self.started)
    }
}

/// Text that is not `<id>:<started>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotAnIdentity;

impl fmt::Display for NotAnIdentity {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("not a process identity")
    }
}

impl std::error::Error for NotAnIdentity {}

impl FromStr for Identity {
    type Err = NotAnIdentity;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        let (id, started) = text.split_once(':').ok_or(NotAnIdentity)?;
        Ok(Self {
            id: id.parse().map_err(|_| NotAnIdentity)?,
            started: started.parse().map_err(|_| NotAnIdentity)?,
        })
    }
}

/// When the process behind `process` started.
fn started(process: HANDLE) -> io::Result<u64> {
    let mut created = FILETIME::default();
    let mut exited = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    // SAFETY: the handle is open for the length of the call, and each pointer is to a FILETIME
    // that lives on this stack.
    unsafe {
        GetProcessTimes(
            process,
            &raw mut created,
            &raw mut exited,
            &raw mut kernel,
            &raw mut user,
        )
    }
    .map_err(io::Error::from)?;
    Ok(u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
}

/// A process, opened so it can be waited for. It may have ended already: Windows keeps an ended
/// process while anything still has a handle to it.
struct Opened {
    handle: OwnedHandle,
    started: u64,
}

impl Opened {
    /// Opens the process with this id, if there is one and it lets itself be waited for.
    fn open(id: u32) -> Option<Self> {
        // SAFETY: a plain request for a handle; on success it is owned by `OwnedHandle` below, which
        // closes it once.
        let raw = unsafe {
            OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                false,
                id,
            )
        }
        .ok()?;
        // SAFETY: `raw` was just opened, is valid, and nothing else owns it.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw.0) };
        let started = started(HANDLE(handle.as_raw_handle())).ok()?;
        Some(Self { handle, started })
    }

    /// Waits for the process to end, for at most `timeout`. Returns whether it ended.
    ///
    /// # Errors
    ///
    /// Returns an error when Windows cannot say, as when the wait itself fails.
    fn wait(&self, timeout: Duration) -> io::Result<bool> {
        let milliseconds = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX - 1);
        // SAFETY: the handle is open until `self` is dropped, and it allows waiting.
        let waited =
            unsafe { WaitForSingleObject(HANDLE(self.handle.as_raw_handle()), milliseconds) };
        ended(waited, io::Error::last_os_error)
    }

    /// Whether the process has ended. When Windows cannot say, it is taken to run still, so that
    /// waiting for it says why.
    fn has_ended(&self) -> bool {
        self.wait(Duration::ZERO).unwrap_or(false)
    }
}

/// What the answer of a wait for a process means: it ended, or the time was up. Anything else is a
/// failure to wait, with the error `error` reads, and says nothing about the process.
fn ended(waited: WAIT_EVENT, error: impl FnOnce() -> io::Error) -> io::Result<bool> {
    match waited {
        WAIT_OBJECT_0 => Ok(true),
        WAIT_TIMEOUT => Ok(false),
        WAIT_FAILED => Err(error()),
        other => Err(io::Error::other(format!(
            "waiting for a process answered {:#x}",
            other.0
        ))),
    }
}

/// Every running process, by the id of the process that started it.
fn children_by_parent() -> HashMap<u32, Vec<u32>> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    // SAFETY: a plain request for a list of the processes; the handle is closed below.
    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return children;
    };
    let mut entry = PROCESSENTRY32W {
        dwSize: u32::try_from(size_of::<PROCESSENTRY32W>()).unwrap_or(u32::MAX),
        ..PROCESSENTRY32W::default()
    };
    // SAFETY: the snapshot is open, and `entry` is a PROCESSENTRY32W whose size field is set, as
    // these calls need.
    let mut more = unsafe { Process32FirstW(snapshot, &raw mut entry) }.is_ok();
    while more {
        children
            .entry(entry.th32ParentProcessID)
            .or_default()
            .push(entry.th32ProcessID);
        // SAFETY: as above.
        more = unsafe { Process32NextW(snapshot, &raw mut entry) }.is_ok();
    }
    // SAFETY: the snapshot was opened above and is closed once, here.
    let _ = unsafe { CloseHandle(snapshot) };
    children
}

/// What Windows says about the process that has a number now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Record {
    started: u64,
    ended: bool,
}

impl Record {
    /// What Windows says about the process with this number, if there is one that lets itself be
    /// looked at.
    fn of(id: u32) -> Option<Self> {
        let process = Opened::open(id)?;
        Some(Self {
            started: process.started,
            ended: process.has_ended(),
        })
    }
}

/// The members of a tree that run now: those in `known`, the first being its root, what they
/// started, what those started, and so on. `children` lists the numbers of the processes each
/// number started, and `record` says what Windows says about the process that has a number now.
/// `known` holds every member found so far, and gains the new ones: a member that has ended is
/// still looked through, because Windows keeps the number of the process that started each one,
/// even after that one has ended, and what it started is linked to the root in no other way.
///
/// A process's record of who started it is only a number, so a process counts as started by a
/// member only if it started after that member, and, when a later process has the member's number
/// now, before that later one: what the later one started is not part of the tree. Members are
/// told apart by their identity, not their number. `me`, the process that asks, is never part of
/// the tree.
fn running_tree(
    known: &mut Vec<Identity>,
    children: &HashMap<u32, Vec<u32>>,
    record: impl Fn(u32) -> Option<Record>,
    me: u32,
) -> Vec<Identity> {
    let mut found: HashSet<Identity> = known.iter().copied().collect();
    let mut parents: Vec<Identity> = known
        .iter()
        .copied()
        .filter(|member| member.id != me)
        .collect();
    while let Some(parent) = parents.pop() {
        let Some(ids) = children.get(&parent.id) else {
            continue;
        };
        // When a later process has the parent's number now, what started after it may be its own.
        let later = record(parent.id)
            .map(|now| now.started)
            .filter(|&started| started != parent.started);
        for &id in ids {
            if id == me {
                continue;
            }
            let Some(child) = record(id) else {
                continue;
            };
            if child.started < parent.started || later.is_some_and(|later| child.started >= later) {
                continue;
            }
            let member = Identity {
                id,
                started: child.started,
            };
            if found.insert(member) {
                known.push(member);
                parents.push(member);
            }
        }
    }
    known
        .iter()
        .copied()
        .filter(|member| member.id != me)
        .filter(|member| {
            record(member.id).is_some_and(|now| now.started == member.started && !now.ended)
        })
        .collect()
}

/// What this process started that runs now, and what those started, and so on: to hand to a
/// process that waits for them once this one has ended.
#[must_use]
pub fn descendants() -> Vec<Identity> {
    let Ok(me) = Identity::current() else {
        return Vec::new();
    };
    // No process has the number 0 here, so nothing is left out but this process itself.
    running_tree(&mut vec![me], &children_by_parent(), Record::of, 0)
        .into_iter()
        .filter(|&member| member != me)
        .collect()
}

/// Waits until every process in `roots` and everything each one started have ended, or until
/// `timeout` has passed. Returns whether they all ended. The process that waits is never waited
/// for, nor what it started.
///
/// # Errors
///
/// Returns an error when Windows cannot say whether a process has ended.
pub fn wait_for_trees(roots: &[Identity], timeout: Duration) -> io::Result<bool> {
    let deadline = Instant::now() + timeout;
    let me = std::process::id();
    let mut known = roots.to_vec();
    loop {
        let running = running_tree(&mut known, &children_by_parent(), Record::of, me);
        if running.is_empty() {
            return Ok(true);
        }
        for member in running {
            let Some(process) =
                Opened::open(member.id).filter(|process| process.started == member.started)
            else {
                continue;
            };
            if !process.wait(deadline.saturating_duration_since(Instant::now()))? {
                return Ok(false);
            }
        }
        // All of those ended. Look again, for anything they started meanwhile.
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(id: u32, started: u64) -> Identity {
        Identity { id, started }
    }

    /// What Windows would say about each number, from a list.
    fn records(list: &[(u32, u64, bool)]) -> impl Fn(u32) -> Option<Record> + '_ {
        move |id| {
            list.iter()
                .find(|(number, ..)| *number == id)
                .map(|&(_, started, ended)| Record { started, ended })
        }
    }

    #[test]
    fn the_tree_is_the_root_and_what_it_started_and_what_those_started() {
        let children = HashMap::from([(10, vec![11]), (11, vec![12]), (1, vec![10, 20])]);
        let list = [
            (10, 100, false),
            (11, 110, false),
            (12, 120, false),
            (20, 105, false),
        ];
        let mut known = vec![identity(10, 100)];

        let mut running = running_tree(&mut known, &children, records(&list), 99);
        running.sort_unstable_by_key(|member| member.id);

        assert_eq!(
            running,
            [identity(10, 100), identity(11, 110), identity(12, 120)]
        );
    }

    #[test]
    fn what_an_ended_member_started_is_still_part_of_the_tree() {
        // The root ended; Windows still says it started 11.
        let children = HashMap::from([(10, vec![11])]);
        let list = [(11, 110, false)];

        let running = running_tree(&mut vec![identity(10, 100)], &children, records(&list), 99);

        assert_eq!(running, [identity(11, 110)]);
    }

    #[test]
    fn what_a_later_process_with_an_ended_members_number_started_is_not_part_of_the_tree() {
        // The root ended, and a later process got its number and started a program of its own.
        let children = HashMap::from([(10, vec![11])]);
        let list = [(10, 500, false), (11, 510, false)];

        assert!(
            running_tree(&mut vec![identity(10, 100)], &children, records(&list), 99).is_empty()
        );
    }

    #[test]
    fn what_a_member_started_before_a_later_process_got_its_number_is_part_of_the_tree() {
        let children = HashMap::from([(10, vec![11])]);
        let list = [(10, 500, false), (11, 110, false)];

        let running = running_tree(&mut vec![identity(10, 100)], &children, records(&list), 99);

        assert_eq!(running, [identity(11, 110)]);
    }

    #[test]
    fn a_new_member_with_the_number_of_an_ended_one_is_part_of_the_tree() {
        let children = HashMap::from([(10, vec![11])]);
        let list = [(10, 100, false), (11, 700, false)];
        let mut known = vec![identity(10, 100), identity(11, 110)];

        let mut running = running_tree(&mut known, &children, records(&list), 99);
        running.sort_unstable_by_key(|member| member.started);

        assert_eq!(running, [identity(10, 100), identity(11, 700)]);
    }

    #[test]
    fn a_wait_that_fails_says_nothing_about_the_process() {
        let failure = || io::Error::from_raw_os_error(6);

        assert!(ended(WAIT_OBJECT_0, failure).expect("an answer"));
        assert!(!ended(WAIT_TIMEOUT, failure).expect("an answer"));
        assert_eq!(
            ended(WAIT_FAILED, failure)
                .expect_err("no answer")
                .raw_os_error(),
            Some(6)
        );
        assert!(
            ended(WAIT_EVENT(0x80), failure).is_err(),
            "an abandoned wait"
        );
    }

    #[test]
    fn the_process_that_waits_is_never_part_of_the_tree() {
        let children = HashMap::from([(10, vec![99])]);
        let list = [(10, 100, false), (99, 150, false)];

        let running = running_tree(&mut vec![identity(10, 100)], &children, records(&list), 99);

        assert_eq!(running, [identity(10, 100)]);
    }
}
