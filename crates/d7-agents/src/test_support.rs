//! What the crate's tests share: waiting for something another thread does, for a bounded time.
//! Each wait names what it waits for, so a test that times out says which step never came.

use std::fmt::Debug;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Asks `ready` until it gives its value, for at most `within`. Each `Err` says what it saw
/// instead: when the time is up, the test fails naming `what` it waited for and the last of those.
pub fn until<T, Seen: Debug>(
    what: &str,
    within: Duration,
    mut ready: impl FnMut() -> Result<T, Seen>,
) -> T {
    let deadline = Instant::now() + within;
    loop {
        match ready() {
            Ok(value) => return value,
            Err(seen) => {
                assert!(
                    Instant::now() < deadline,
                    "timed out waiting for {what}; last saw: {seen:?}"
                );
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Asks `found` until it gives something, for at most `within`, and fails naming `what` when the
/// time is up.
pub fn until_some<T>(what: &str, within: Duration, mut found: impl FnMut() -> Option<T>) -> T {
    until(what, within, || found().ok_or("nothing yet"))
}

/// Waits at most `within` for `worker` to end and gives what it returned. A worker that is still
/// running when the time is up fails the test naming `what`; one that failed fails the test with
/// its own failure.
pub fn joined<T>(what: &str, worker: JoinHandle<T>, within: Duration) -> T {
    until(what, within, || {
        if worker.is_finished() {
            Ok(())
        } else {
            Err("still running")
        }
    });
    worker
        .join()
        .unwrap_or_else(|failure| std::panic::resume_unwind(failure))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_for_something_gives_it_once_it_is_there() {
        let mut tries = 0;
        let found = until_some("the second try", Duration::from_secs(5), || {
            tries += 1;
            (tries == 2).then_some("found")
        });

        assert_eq!(found, "found");
    }

    #[test]
    #[should_panic(expected = "timed out waiting for the plan")]
    fn waiting_for_something_that_never_comes_fails() {
        until_some("the plan", Duration::from_millis(50), || None::<()>);
    }

    #[test]
    fn joining_gives_what_the_worker_returned() {
        let worker = std::thread::spawn(|| 7);

        assert_eq!(joined("the worker", worker, Duration::from_secs(5)), 7);
    }

    #[test]
    #[should_panic(expected = "timed out waiting for the reply to end")]
    fn joining_a_worker_that_never_ends_fails() {
        let (_keep, wait) = std::sync::mpsc::channel::<()>();
        let worker = std::thread::spawn(move || {
            let _ = wait.recv();
        });

        joined("the reply to end", worker, Duration::from_millis(50));
    }

    #[test]
    #[should_panic(expected = "the worker's own failure")]
    fn joining_a_worker_that_failed_fails_with_its_failure() {
        let worker = std::thread::spawn(|| panic!("the worker's own failure"));

        joined("the worker", worker, Duration::from_secs(5));
    }

    #[test]
    fn waiting_gives_what_is_ready() {
        let mut tries = 0;
        let found = until("the third try", Duration::from_secs(5), || {
            tries += 1;
            if tries == 3 { Ok(tries) } else { Err(tries) }
        });

        assert_eq!(found, 3);
    }

    #[test]
    #[should_panic(expected = "timed out waiting for the answer; last saw: \"still asking\"")]
    fn waiting_too_long_fails_with_what_it_last_saw() {
        until("the answer", Duration::from_millis(50), || {
            Err::<(), _>("still asking")
        });
    }
}
