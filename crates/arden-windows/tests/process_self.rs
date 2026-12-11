//! A process that waits for a tree it belongs to does not wait for itself, as an app that was
//! started again waits for the one that started it. This is a test binary of its own: the tests in
//! one binary share a process, and the processes other tests start would be part of its tree.
#![cfg(windows)]

use std::time::Duration;

use arden_windows::process::{self, Identity};

#[test]
fn the_process_that_waits_is_never_waited_for() {
    let me = Identity::current().unwrap();

    // Waiting for itself would last until the time is up, and answer that it still runs.
    let ended = process::wait_for_trees(&[me], Duration::from_secs(60)).unwrap();

    assert!(ended);
}
