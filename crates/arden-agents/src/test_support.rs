//! What the crate's tests share: waiting for something another thread does, for a bounded time.

use std::fmt::Debug;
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

#[cfg(test)]
mod tests {
    use super::*;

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
