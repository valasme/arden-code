//! The queue that carries frames from the reader of a Claude Code to the turn that shows them. A
//! turn takes its frames as they come, so only one that has stopped taking them lets them pile
//! up: past a ceiling the queue refuses the next frame, and the reader ends that Claude Code with
//! the reason, rather than hold the rest of the conversation in memory. What is not a frame (the
//! end, or what the person does) is never refused, so a Stop always reaches the turn.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, SendError, Sender};
use std::time::Duration;

pub(super) use std::sync::mpsc::RecvTimeoutError;

/// A queue that takes at most `ceiling` frames no one has taken yet.
pub(super) fn queue<T>(ceiling: usize) -> (Sending<T>, Taking<T>) {
    let (sender, receiver) = mpsc::channel();
    let waiting = Arc::new(AtomicUsize::new(0));
    (
        Sending {
            sender,
            waiting: Arc::clone(&waiting),
            ceiling,
        },
        Taking { receiver, waiting },
    )
}

/// Why a frame did not go in, with the frame.
#[derive(Debug)]
pub(super) enum Refused<T> {
    /// As many frames as the ceiling wait already.
    Behind(T),
    /// No one takes from the queue any more.
    Gone(T),
}

/// The end that puts things in the queue. Its copies share the ceiling.
pub(super) struct Sending<T> {
    /// Each item says whether it is a frame, which counts toward the ceiling.
    sender: Sender<(T, bool)>,
    waiting: Arc<AtomicUsize>,
    ceiling: usize,
}

impl<T> Clone for Sending<T> {
    fn clone(&self) -> Self {
        Self {
            sender: self.sender.clone(),
            waiting: Arc::clone(&self.waiting),
            ceiling: self.ceiling,
        }
    }
}

impl<T> Sending<T> {
    /// Puts in a frame, unless as many as the ceiling wait already.
    pub(super) fn frame(&self, frame: T) -> Result<(), Refused<T>> {
        let counted = self
            .waiting
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |waiting| {
                (waiting < self.ceiling).then_some(waiting + 1)
            });
        if counted.is_err() {
            return Err(Refused::Behind(frame));
        }
        self.sender
            .send((frame, true))
            .map_err(|SendError((frame, _))| {
                self.waiting.fetch_sub(1, Ordering::AcqRel);
                Refused::Gone(frame)
            })
    }

    /// Puts in what is not a frame, however many frames wait.
    pub(super) fn send(&self, item: T) -> Result<(), SendError<T>> {
        self.sender
            .send((item, false))
            .map_err(|SendError((item, _))| SendError(item))
    }
}

/// The end that takes things out of the queue, in the order they went in.
pub(super) struct Taking<T> {
    receiver: Receiver<(T, bool)>,
    waiting: Arc<AtomicUsize>,
}

impl<T> Taking<T> {
    /// Takes the next thing, waiting at most `within` for it.
    pub(super) fn recv_timeout(&self, within: Duration) -> Result<T, RecvTimeoutError> {
        let (item, frame) = self.receiver.recv_timeout(within)?;
        if frame {
            self.waiting.fetch_sub(1, Ordering::AcqRel);
        }
        Ok(item)
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn frames_come_out_in_the_order_they_went_in() {
        let (sending, taking) = queue(4);

        sending.frame(1).expect("queued");
        sending.send(2).expect("queued");
        sending.frame(3).expect("queued");

        let taken: Vec<_> = (0..3)
            .map(|_| taking.recv_timeout(Duration::from_secs(1)).expect("taken"))
            .collect();
        assert_eq!(taken, [1, 2, 3]);
    }

    #[test]
    fn a_frame_past_the_ceiling_is_refused_while_the_others_wait() {
        let (sending, _taking) = queue(2);

        sending.frame(1).expect("queued");
        sending.frame(2).expect("queued");

        assert!(matches!(sending.frame(3), Err(Refused::Behind(3))));
    }

    #[test]
    fn taking_a_frame_makes_room_for_another() {
        let (sending, taking) = queue(1);
        sending.frame(1).expect("queued");

        taking.recv_timeout(Duration::from_secs(1)).expect("taken");

        sending.frame(2).expect("queued once there is room");
    }

    #[test]
    fn what_is_not_a_frame_goes_in_whatever_waits() {
        let (sending, taking) = queue(1);
        sending.frame(1).expect("queued");

        sending.send(2).expect("never refused");

        assert_eq!(taking.recv_timeout(Duration::from_secs(1)), Ok(1));
        assert_eq!(taking.recv_timeout(Duration::from_secs(1)), Ok(2));
        sending.frame(3).expect("what was not a frame took no room");
    }

    #[test]
    fn a_frame_no_one_takes_any_more_is_refused_as_gone() {
        let (sending, taking) = queue(4);
        drop(taking);

        assert!(matches!(sending.frame(1), Err(Refused::Gone(1))));
        assert!(sending.send(2).is_err());
    }

    #[test]
    fn a_copy_shares_the_ceiling() {
        let (sending, _taking) = queue(1);
        let copy = sending.clone();

        sending.frame(1).expect("queued");

        assert!(matches!(copy.frame(2), Err(Refused::Behind(2))));
    }

    #[test]
    fn taking_from_a_queue_no_one_sends_to_any_more_says_so() {
        let (sending, taking) = queue::<u8>(1);
        drop(sending);

        assert_eq!(
            taking.recv_timeout(Duration::from_secs(1)),
            Err(RecvTimeoutError::Disconnected)
        );
    }
}
