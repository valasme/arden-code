//! The job: every program Arden Code starts is in it, and ends with the app.
//!
//! On Windows it is a Job Object. When the last handle to the job closes, which happens when Arden
//! Code ends, whether it closed normally, crashed, or was ended from Task Manager, Windows ends
//! every process in it. So no agent is left running with nobody watching it.
//!
//! Linux has nothing that does all of that (ADR 0058). Each program starts as the leader of a
//! process group of its own, so what it starts is in the group too, and the kernel kills it with
//! `SIGKILL` the moment the app ends, however it ends (`PR_SET_PDEATHSIG`). That signal follows the
//! thread that started the program, so every program is started from one thread that lives as
//! long as the job. When the job ends, normally or when the app is told to stop, the whole of each
//! group is killed. What a program started is killed with the app too, except when the app itself
//! is killed with `SIGKILL`, or when it left its group on purpose.

use std::io;
use std::process::{Child, Command};

/// A job whose processes end when it is dropped.
#[derive(Debug)]
pub struct Job {
    #[cfg(windows)]
    handle: windows::Win32::Foundation::HANDLE,
    #[cfg(target_os = "linux")]
    groups: linux::Groups,
}

/// The process tree of one program the job started: the program and everything it started, so that
/// all of it can be ended at once, as when the program takes too long. On Windows it is a Job
/// Object of its own, inside the job; on Linux, the process group the program leads.
#[derive(Debug)]
pub struct Tree {
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
    #[cfg(target_os = "linux")]
    group: linux::Group,
}

impl Tree {
    /// Ends the program and everything it started, now. On Linux, what left the program's group
    /// on purpose is not ended.
    pub fn end(&self) {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;

            use windows::Win32::Foundation::HANDLE;
            use windows::Win32::System::JobObjects::TerminateJobObject;

            // SAFETY: the handle is open until `self` is dropped.
            #[allow(unsafe_code)]
            unsafe {
                let _ = TerminateJobObject(HANDLE(self.job.as_raw_handle()), 1);
            }
        }
        #[cfg(target_os = "linux")]
        self.group.kill();
    }
}

// SAFETY: a job handle is a plain number that Windows accepts from any thread, and the job is only
// closed once, when this value is dropped.
#[cfg(windows)]
#[allow(unsafe_code)]
unsafe impl Send for Job {}
// SAFETY: as above; nothing here changes through a shared reference.
#[cfg(windows)]
#[allow(unsafe_code)]
unsafe impl Sync for Job {}

#[cfg(windows)]
use windows::Win32::Foundation::HANDLE;

#[cfg(windows)]
impl Job {
    /// Makes a job that ends its processes when it is closed.
    ///
    /// # Errors
    ///
    /// Returns an error when Windows refuses to make the job.
    pub fn new() -> io::Result<Self> {
        use std::os::windows::io::IntoRawHandle;

        let handle = windows::Win32::Foundation::HANDLE(new_job(true)?.into_raw_handle());
        Ok(Self { handle })
    }

    /// Starts a program and puts it in the job, with everything it starts, and in a job of its own
    /// inside it, its tree. The program is started suspended, with no console window of its own,
    /// and runs only once it is in both: nothing it starts can start outside the job. A program
    /// that cannot be put in the job is ended before it ever runs: it would outlive the app.
    ///
    /// # Errors
    ///
    /// Returns an error when the program cannot be started, put in the job, or let run.
    pub fn start(&self, mut command: Command) -> io::Result<(Child, Tree)> {
        use std::os::windows::io::AsRawHandle;
        use std::os::windows::process::CommandExt;

        command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        let mut child = command.spawn()?;
        let tree = assign(self.handle, &child).and_then(|()| {
            let job = new_job(false)?;
            assign(HANDLE(job.as_raw_handle()), &child)?;
            resume(child.id())?;
            Ok(Tree { job })
        });
        match tree {
            Ok(tree) => Ok((child, tree)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(io::Error::other(format!(
                    "the program could not be started in the job: {error}"
                )))
            }
        }
    }

    /// Ends every program in the job now. Windows does it when the app's process ends, however it
    /// ends, so there is nothing to do before.
    #[allow(clippy::unused_self)]
    pub fn end(&self) {}
}

/// The flag that stops Windows from opening a console window for a program with no window of its
/// own.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// The flag that starts a program with its first thread stopped, until [`resume`] lets it run.
#[cfg(windows)]
const CREATE_SUSPENDED: u32 = 0x0000_0004;

/// Lets the first thread of a process that was started suspended run. Such a process has that one
/// thread only.
///
/// # Errors
///
/// Returns an error when the thread cannot be found or let run.
#[cfg(windows)]
#[allow(unsafe_code)]
fn resume(process: u32) -> io::Result<()> {
    use std::mem::size_of;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
    };
    use windows::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

    // SAFETY: a plain request for a list of the threads; `OwnedHandle` closes it once.
    let snapshot = unsafe {
        OwnedHandle::from_raw_handle(
            CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
                .map_err(io::Error::from)?
                .0,
        )
    };
    let snapshot = HANDLE(snapshot.as_raw_handle());
    let mut entry = THREADENTRY32 {
        dwSize: u32::try_from(size_of::<THREADENTRY32>()).unwrap_or(u32::MAX),
        ..THREADENTRY32::default()
    };
    // SAFETY: the snapshot is open, and `entry` is a THREADENTRY32 whose size field is set, as
    // these calls need.
    let mut more = unsafe { Thread32First(snapshot, &raw mut entry) }.is_ok();
    while more {
        if entry.th32OwnerProcessID == process {
            // SAFETY: a plain request for a handle, owned by `OwnedHandle`, which closes it once;
            // the handle is open for the call that lets the thread run.
            unsafe {
                let thread = OwnedHandle::from_raw_handle(
                    OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID)
                        .map_err(io::Error::from)?
                        .0,
                );
                if ResumeThread(HANDLE(thread.as_raw_handle())) == u32::MAX {
                    return Err(io::Error::last_os_error());
                }
            }
            return Ok(());
        }
        // SAFETY: as above.
        more = unsafe { Thread32Next(snapshot, &raw mut entry) }.is_ok();
    }
    Err(io::Error::other("the program's thread was not found"))
}

/// Puts a process in a job, from now on and with everything it starts. A process already in a job
/// that is put in an empty one puts that one inside the first.
///
/// # Errors
///
/// Returns an error when Windows refuses, for instance when the process already ended.
#[cfg(windows)]
#[allow(unsafe_code)]
fn assign(job: windows::Win32::Foundation::HANDLE, child: &Child) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;

    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::AssignProcessToJobObject;

    // SAFETY: the caller keeps the job handle open for the call, and the process handle stays open
    // for as long as `child` exists, which outlives this call.
    unsafe { AssignProcessToJobObject(job, HANDLE(child.as_raw_handle())).map_err(io::Error::from) }
}

/// Makes a Job Object, which ends its processes when its last handle closes if `kill_on_close`.
///
/// # Errors
///
/// Returns an error when Windows refuses to make the job.
#[cfg(windows)]
#[allow(unsafe_code)]
fn new_job(kill_on_close: bool) -> io::Result<std::os::windows::io::OwnedHandle> {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::io::{FromRawHandle, OwnedHandle};

    use windows::Win32::System::JobObjects::{
        CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };

    // SAFETY: plain Win32 calls. The arguments are valid for the length of each call, and the
    // handle is owned by `OwnedHandle` from the moment it is made, which closes it once.
    unsafe {
        let handle = CreateJobObjectW(None, None).map_err(io::Error::from)?;
        let job = OwnedHandle::from_raw_handle(handle.0);
        if kill_on_close {
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast::<c_void>(),
                u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
                    .map_err(|_| io::Error::other("the limits are too large"))?,
            )
            .map_err(io::Error::from)?;
        }
        Ok(job)
    }
}

#[cfg(windows)]
impl Drop for Job {
    #[allow(unsafe_code)]
    fn drop(&mut self) {
        use windows::Win32::Foundation::CloseHandle;

        // SAFETY: the handle was made by `new` and is closed only here. Closing it is what ends
        // the processes in the job.
        unsafe {
            let _ = CloseHandle(self.handle);
        }
    }
}

#[cfg(target_os = "linux")]
impl Job {
    /// Makes a job, with the thread that starts its programs.
    ///
    /// # Errors
    ///
    /// Returns an error when the thread cannot be started.
    pub fn new() -> io::Result<Self> {
        Ok(Self {
            groups: linux::Groups::new()?,
        })
    }

    /// Starts a program as the leader of a process group of its own, its tree, which the kernel
    /// kills when the app ends, from the job's own thread.
    ///
    /// # Errors
    ///
    /// Returns an error when the program cannot be started.
    pub fn start(&self, command: Command) -> io::Result<(Child, Tree)> {
        let (child, group) = self.groups.start(command)?;
        Ok((child, Tree { group }))
    }

    /// Kills every program in the job now, with everything each one started that stayed in its
    /// group.
    pub fn end(&self) {
        self.groups.end();
    }
}

#[cfg(target_os = "linux")]
impl Drop for Job {
    fn drop(&mut self) {
        self.groups.end();
    }
}

/// Neither Windows nor Linux: the job only starts programs, and nothing ends them with the app.
#[cfg(not(any(windows, target_os = "linux")))]
impl Job {
    /// Makes a job that only starts programs.
    ///
    /// # Errors
    ///
    /// Never.
    #[allow(clippy::unnecessary_wraps)]
    pub fn new() -> io::Result<Self> {
        Ok(Self {})
    }

    /// Starts a program. Its tree ends nothing.
    ///
    /// # Errors
    ///
    /// Returns an error when the program cannot be started.
    #[allow(clippy::unused_self)]
    pub fn start(&self, mut command: Command) -> io::Result<(Child, Tree)> {
        Ok((command.spawn()?, Tree {}))
    }

    /// Does nothing.
    #[allow(clippy::unused_self)]
    pub fn end(&self) {}
}

#[cfg(target_os = "linux")]
mod linux {
    use std::fmt;
    use std::io;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};
    use std::sync::mpsc::{self, Sender};
    use std::sync::{Arc, Mutex, PoisonError};
    use std::thread::{self, JoinHandle};

    /// A program to start, and where to send it once it has started.
    type Request = (Command, Sender<io::Result<(Child, Group)>>);

    /// The process group a program leads, and when that program started. A group's id is the id
    /// of the program that leads it, and Linux gives that number to a later process once the group
    /// has no process left: the start time tells the group apart from a later one with its number.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Group {
        id: i32,
        started: u64,
    }

    impl Group {
        /// A group with this number whose leader started at `started`.
        #[cfg(test)]
        pub fn for_test(id: i32, started: u64) -> Self {
            Self { id, started }
        }

        /// Kills every process in the group, unless the group has ended and a later process has
        /// its number now.
        pub fn kill(self) {
            if may_signal(self, started_of(self.id)) {
                signal_group(self.id, libc::SIGKILL);
            }
        }

        /// Whether the group may still have a process in it. It has none once a later process has
        /// its number.
        fn exists(self) -> bool {
            may_signal(self, started_of(self.id)) && signal_group(self.id, 0)
        }
    }

    /// Whether a group may be signalled, given when the process that has its number now started,
    /// if any does. Linux gives a group's number to no process while the group has one in it, so a
    /// later process with the number means the group ended, and what is in the group now is that
    /// process's. While the leader has not been collected it keeps the number, and with no process
    /// at the number the group can only hold what the leader started.
    pub(super) fn may_signal(group: Group, now: Option<u64>) -> bool {
        group.id > 1 && now.is_none_or(|started| started == group.started)
    }

    /// When the process with this number started, in clock ticks since the computer started, as
    /// `/proc/<id>/stat` says; or nothing when no process has the number.
    fn started_of(id: i32) -> Option<u64> {
        let text = std::fs::read_to_string(format!("/proc/{id}/stat")).ok()?;
        // The program's name comes second, in parentheses, and may hold both itself: the start
        // time is the 20th field after it.
        let (_, rest) = text.rsplit_once(')')?;
        rest.split_whitespace().nth(19)?.parse().ok()
    }

    /// The process groups of the programs the job started, and the thread that starts them.
    pub struct Groups {
        /// The way to the thread that starts the programs. It ends when this is dropped.
        starter: Mutex<Option<Sender<Request>>>,
        /// The thread, to wait for once nothing can send to it.
        thread: Mutex<Option<JoinHandle<()>>>,
        /// Every group the job started that may still have a process in it. The thread adds each
        /// one before it hands the program back, so a group is never started without being here.
        started: Arc<Mutex<Vec<Group>>>,
    }

    impl fmt::Debug for Groups {
        fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter
                .debug_struct("Groups")
                .field("started", &self.started)
                .finish_non_exhaustive()
        }
    }

    impl Groups {
        /// Starts the thread that starts the programs.
        pub fn new() -> io::Result<Self> {
            let (send, receive) = mpsc::channel::<Request>();
            let started = Arc::new(Mutex::new(Vec::<Group>::new()));
            let registry = Arc::clone(&started);
            let thread = thread::Builder::new()
                .name("arden-job".to_owned())
                .spawn(move || {
                    // The kernel kills each program when this thread ends, which is when the job
                    // ends or the app does.
                    for (mut command, reply) in receive {
                        let result = spawn(&mut command).and_then(|child| {
                            let group = group_of(&child)?;
                            let mut groups =
                                registry.lock().unwrap_or_else(PoisonError::into_inner);
                            groups.retain(|&known| known.exists());
                            groups.push(group);
                            Ok((child, group))
                        });
                        let _ = reply.send(result);
                    }
                })?;
            Ok(Self {
                starter: Mutex::new(Some(send)),
                thread: Mutex::new(Some(thread)),
                started,
            })
        }

        /// Starts a program in a group of its own, from the job's thread.
        pub fn start(&self, mut command: Command) -> io::Result<(Child, Group)> {
            let parent = std::process::id();
            command.process_group(0);
            // SAFETY: the function runs in the new process between `fork` and `exec`, where only
            // calls that are safe in a signal handler may be made: `prctl` and `getppid` are such
            // calls, and the function allocates nothing and touches no memory but its own copy of
            // `parent`.
            #[allow(unsafe_code)]
            unsafe {
                command.pre_exec(move || die_with_parent(parent));
            }
            let (reply, answer) = mpsc::channel();
            let sent = self
                .starter
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .as_ref()
                .is_some_and(|starter| starter.send((command, reply)).is_ok());
            if !sent {
                return Err(io::Error::other("the job has ended"));
            }
            answer
                .recv()
                .map_err(|_| io::Error::other("the job has ended"))?
        }

        /// Starts no more programs, waits for the thread to finish starting the ones it was asked
        /// for, then kills every group.
        pub fn end(&self) {
            // The thread ends once nothing can send to it, after the requests already sent.
            self.starter
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            if let Some(thread) = self
                .thread
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take()
            {
                let _ = thread.join();
            }
            let groups =
                std::mem::take(&mut *self.started.lock().unwrap_or_else(PoisonError::into_inner));
            for group in groups {
                group.kill();
            }
        }
    }

    /// The group a program that was just started leads.
    fn group_of(child: &Child) -> io::Result<Group> {
        let id = i32::try_from(child.id()).map_err(|_| io::Error::other("no such process"))?;
        let started =
            started_of(id).ok_or_else(|| io::Error::other("the program has no record"))?;
        Ok(Group { id, started })
    }

    /// How many times a program whose file is still open for writing is tried again.
    const BUSY_TRIES: u32 = 10;

    /// Starts a program. Linux refuses to run a file that some process still has open for writing
    /// ("text file busy"), which happens for a moment after a program was copied or updated, when
    /// another program was being started at the same time and held the file open until its own
    /// start. So such a refusal is tried again, a little later.
    fn spawn(command: &mut Command) -> io::Result<Child> {
        let mut tries = 1;
        loop {
            match command.spawn() {
                Err(error) if error.raw_os_error() == Some(libc::ETXTBSY) && tries < BUSY_TRIES => {
                    tries += 1;
                    thread::sleep(std::time::Duration::from_millis(20));
                }
                result => return result,
            }
        }
    }

    /// Asks the kernel to kill this process when the thread that started it ends, and ends it now
    /// if the app ended already, before the request was made. It runs between `fork` and `exec`,
    /// so it allocates nothing, not even for an error: both errors are plain error numbers.
    fn die_with_parent(parent: u32) -> io::Result<()> {
        // SAFETY: plain system calls, safe between `fork` and `exec`. `prctl` reads no memory.
        #[allow(unsafe_code)]
        unsafe {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) != 0 {
                return Err(io::Error::last_os_error());
            }
            if u32::try_from(libc::getppid()).ok() != Some(parent) {
                return Err(io::Error::from_raw_os_error(libc::ESRCH));
            }
        }
        Ok(())
    }

    /// Sends `signal` to every process in a group; signal 0 only checks that the group exists.
    /// Returns whether the group exists.
    fn signal_group(id: i32, signal: i32) -> bool {
        if id <= 1 {
            return false;
        }
        // SAFETY: a plain system call with plain numbers.
        #[allow(unsafe_code)]
        let result = unsafe { libc::kill(-id, signal) };
        result == 0 || io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use std::fs;
    use std::path::Path;
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};

    use super::*;

    /// The variable that makes [`helper_that_starts_a_program_and_waits`] do its work.
    const HELPER_FILE: &str = "ARDEN_JOB_HELPER_FILE";

    /// Whether a process runs: it exists and has not ended. An ended one may wait as a zombie for
    /// whoever has to collect it.
    fn runs(pid: u32) -> bool {
        fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| {
            stat.rsplit_once(')')
                .and_then(|(_, rest)| rest.split_whitespace().next())
                .is_some_and(|state| state != "Z" && state != "X")
        })
    }

    /// Waits for a process to end, for at most a few seconds. Returns whether it did.
    fn ends(pid: u32) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if !runs(pid) {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// Waits for a file to hold a number, and returns it.
    fn number_in(file: &Path) -> u32 {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(number) = fs::read_to_string(file)
                .ok()
                .and_then(|text| text.trim().parse().ok())
            {
                return number;
            }
            assert!(
                Instant::now() < deadline,
                "nothing was written to {}",
                file.display()
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// A shell that starts a `sleep` of its own, writes that one's number to `file`, and waits.
    fn shell_with_a_program_of_its_own(file: &Path) -> Command {
        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg(format!("sleep 60 & echo $! > '{}'; wait", file.display()))
            .stdin(Stdio::null());
        command
    }

    #[test]
    fn a_program_and_what_it_started_end_when_the_job_does() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("pid");
        let job = Job::new().expect("a job");
        let (mut shell, _tree) = job
            .start(shell_with_a_program_of_its_own(&file))
            .expect("the shell starts");
        let started = number_in(&file);
        assert!(runs(started));

        drop(job);

        assert!(ends(started), "what the program started ended with it");
        let deadline = Instant::now() + Duration::from_secs(5);
        while shell.try_wait().expect("the state").is_none() {
            assert!(Instant::now() < deadline, "the program ended");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn ending_the_job_ends_its_programs_and_the_job_starts_no_more_of_them_afterwards() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("pid");
        let job = Job::new().expect("a job");
        let (mut shell, _tree) = job
            .start(shell_with_a_program_of_its_own(&file))
            .expect("the shell starts");
        let started = number_in(&file);

        job.end();

        assert!(ends(started));
        let _ = shell.wait();
        assert!(
            job.start(Command::new("true")).is_err(),
            "nothing starts after the end"
        );
    }

    #[test]
    fn a_program_started_while_the_job_ends_is_ended_with_it() {
        for _ in 0..20 {
            let job = std::sync::Arc::new(Job::new().expect("a job"));
            let starters: Vec<_> = (0..8)
                .map(|_| {
                    let job = std::sync::Arc::clone(&job);
                    thread::spawn(move || {
                        let mut command = Command::new("sleep");
                        command.arg("60");
                        job.start(command).ok()
                    })
                })
                .collect();

            job.end();

            for starter in starters {
                if let Some((mut sleep, _tree)) = starter.join().expect("the thread ends") {
                    assert!(
                        ends(sleep.id()),
                        "a program the job started outlived its end"
                    );
                    let _ = sleep.wait();
                }
            }
        }
    }

    #[test]
    fn a_tree_ends_its_program_and_what_that_started() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("pid");
        let job = Job::new().expect("a job");
        let (mut shell, tree) = job
            .start(shell_with_a_program_of_its_own(&file))
            .expect("the shell starts");
        let started = number_in(&file);

        tree.end();

        assert!(ends(started));
        let _ = shell.wait();
    }

    #[test]
    fn a_group_whose_number_a_later_process_has_is_not_signalled() {
        let group = |id, started| linux::Group::for_test(id, started);

        assert!(linux::may_signal(group(4242, 100), Some(100)), "its leader");
        assert!(
            linux::may_signal(group(4242, 100), None),
            "what its leader left"
        );
        assert!(
            !linux::may_signal(group(4242, 100), Some(900)),
            "a later group"
        );
        assert!(!linux::may_signal(group(1, 100), None), "the first process");
    }

    #[test]
    fn a_program_lives_on_when_the_thread_that_asked_for_it_ends() {
        let job = std::sync::Arc::new(Job::new().expect("a job"));
        let starter = std::sync::Arc::clone(&job);
        let (mut sleep, _tree) = thread::spawn(move || {
            let mut command = Command::new("sleep");
            command.arg("60");
            starter.start(command).expect("sleep starts")
        })
        .join()
        .expect("the thread ends");
        thread::sleep(Duration::from_millis(300));

        assert!(
            sleep.try_wait().expect("the state").is_none(),
            "the kernel signals when the thread that started a program ends, and the job's own \
             thread started this one"
        );
        let _ = sleep.kill();
        let _ = sleep.wait();
    }

    #[test]
    fn a_program_ends_when_the_app_is_killed() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("pid");
        let mut app = Command::new(std::env::current_exe().expect("this test program"))
            .args([
                "--exact",
                "job::linux_tests::helper_that_starts_a_program_and_waits",
                "--ignored",
                "--nocapture",
            ])
            .env(HELPER_FILE, &file)
            .stdout(Stdio::null())
            .spawn()
            .expect("the stand-in for the app starts");
        let started = number_in(&file);
        assert!(runs(started));

        // SIGKILL: nothing in the app runs, no destructor and no handler.
        app.kill().expect("the stand-in is killed");
        let _ = app.wait();

        assert!(ends(started), "the kernel killed the program with the app");
    }

    /// Stands in for the app in [`a_program_ends_when_the_app_is_killed`]: starts a program in a
    /// job, says which one, and waits to be killed.
    #[test]
    #[ignore = "run by a_program_ends_when_the_app_is_killed"]
    fn helper_that_starts_a_program_and_waits() {
        let Some(file) = std::env::var_os(HELPER_FILE) else {
            return;
        };
        let job = Job::new().expect("a job");
        let mut command = Command::new("sleep");
        command.arg("60");
        let (mut sleep, _tree) = job.start(command).expect("sleep starts");
        fs::write(file, sleep.id().to_string()).expect("the number is written");
        // Killed long before this ends.
        let _ = sleep.wait();
    }
}
