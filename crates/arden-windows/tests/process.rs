//! Waiting for a process and everything it started, through real processes.
//!
//! The processes waited for are stand-ins: this test program run again as [`stand_in`], which says
//! when it is ready and then runs until the test releases it. No test depends on how long a program
//! takes, except where giving up after a while is what it checks.
#![cfg(windows)]

use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::thread;
use std::time::{Duration, Instant};

use arden_windows::process::{self, Identity};

/// The variable that tells [`stand_in`] which folder to signal through.
const FOLDER_VARIABLE: &str = "ARDEN_STAND_IN_FOLDER";
/// The file a stand-in writes its number to once it runs.
const READY: &str = "ready";
/// The file whose existence ends a stand-in.
const RELEASE: &str = "release";

/// A folder through which a test and its stand-in signal each other. Dropping it releases the
/// stand-in, however the test ends.
struct Signals {
    folder: tempfile::TempDir,
}

impl Signals {
    fn new() -> Self {
        Self {
            folder: tempfile::tempdir().unwrap(),
        }
    }

    fn path(&self) -> &Path {
        self.folder.path()
    }

    /// This test program, run as a stand-in that signals through this folder.
    fn stand_in(&self) -> Command {
        let mut command = Command::new(this_program());
        command
            .args(["--exact", "stand_in", "--ignored", "--nocapture"])
            .env(FOLDER_VARIABLE, self.path());
        command
    }

    /// Waits until the stand-in says it runs, and returns its number.
    fn ready(&self) -> u32 {
        let file = self.path().join(READY);
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            if let Some(id) = fs::read_to_string(&file)
                .ok()
                .and_then(|text| text.trim().parse().ok())
            {
                return id;
            }
            assert!(Instant::now() < deadline, "the stand-in never ran");
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// Lets the stand-in end.
    fn release(&self) {
        let _ = fs::write(self.path().join(RELEASE), "");
    }
}

impl Drop for Signals {
    fn drop(&mut self) {
        self.release();
    }
}

fn this_program() -> PathBuf {
    std::env::current_exe().unwrap()
}

/// Waits for a child this test started, so it leaves nothing behind.
fn collect(mut child: Child) {
    let _ = child.wait();
}

#[test]
fn waiting_for_a_process_lasts_until_what_it_started_has_ended_too() {
    let signals = Signals::new();
    // `start /b` starts the stand-in without waiting for it, so the outer program ends at once while
    // the stand-in runs on: the shape of an app whose web engine outlives it.
    let mut outer = Command::new("cmd")
        .raw_arg(format!(
            r#"/c start "" /b "{}" --exact stand_in --ignored --nocapture"#,
            this_program().display()
        ))
        .env(FOLDER_VARIABLE, signals.path())
        .spawn()
        .unwrap();
    let outer_identity = Identity::of(&outer).unwrap();
    outer.wait().unwrap();
    signals.ready();

    assert!(
        !process::wait_for_trees(&[outer_identity], Duration::from_millis(200)).unwrap(),
        "the stand-in the outer program started still runs"
    );
    let waiter =
        thread::spawn(move || process::wait_for_trees(&[outer_identity], Duration::from_secs(60)));
    signals.release();

    assert!(waiter.join().unwrap().unwrap());
}

#[test]
fn an_identity_survives_the_trip_through_text() {
    let mut child = Command::new("cmd").raw_arg("/c exit 0").spawn().unwrap();
    let identity = Identity::of(&child).unwrap();
    child.wait().unwrap();

    assert_eq!(identity.to_string().parse::<Identity>().unwrap(), identity);
    assert!("not a process".parse::<Identity>().is_err());
}

#[test]
fn a_later_process_with_the_same_number_is_not_waited_for() {
    let signals = Signals::new();
    let later = signals.stand_in().spawn().unwrap();
    signals.ready();
    // The process that had this number before started long ago, and has ended.
    let earlier: Identity = format!("{}:1", later.id()).parse().unwrap();

    // Waiting for the later one would last until the time is up, and answer that it still runs.
    let ended = process::wait_for_trees(&[earlier], Duration::from_secs(60)).unwrap();

    drop(signals);
    collect(later);
    assert!(ended);
}

#[test]
fn waiting_gives_up_when_the_time_is_up() {
    let signals = Signals::new();
    let long = signals.stand_in().spawn().unwrap();
    let identity = Identity::of(&long).unwrap();
    signals.ready();
    let started = Instant::now();

    let ended = process::wait_for_trees(&[identity], Duration::from_millis(300)).unwrap();

    let waited = started.elapsed();
    drop(signals);
    collect(long);
    assert!(!ended);
    // Windows can end a wait up to a tick of its clock early.
    assert!(waited >= Duration::from_millis(250), "waited {waited:?}");
}

/// Stands in for a program to wait for: writes its number once it runs, then runs until the test
/// that started it releases it, or for two minutes at most.
#[test]
#[ignore = "run by the other tests"]
fn stand_in() {
    let Some(folder) = std::env::var_os(FOLDER_VARIABLE).map(PathBuf::from) else {
        return;
    };
    fs::write(folder.join(READY), std::process::id().to_string()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(120);
    while !folder.join(RELEASE).exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
}
