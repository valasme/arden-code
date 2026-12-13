//! Claude's usage limits (ADR 0043): Claude Code's answer to `get_usage`, which the SDK marks
//! experimental. Only the 5-hour and weekly windows are read, and a field that is missing or of
//! another shape is skipped, so a change can only take figures away, never stop a reply.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::usage::{UsageLimits, UsageReport, UsageStatus, UsageWindow, UsageWindowKind};

/// The start of the id of every `get_usage` the driver sends, so that its answer is known.
pub const USAGE_REQUEST: &str = "arden-usage-";

/// The windows Arden Code shows, under the names Claude Code gives them.
const WINDOWS: [(&str, UsageWindowKind); 2] = [
    ("five_hour", UsageWindowKind::FiveHour),
    ("seven_day", UsageWindowKind::Weekly),
];

fn window(kind: UsageWindowKind, reported: &Value) -> Option<UsageWindow> {
    let utilization = reported["utilization"].as_f64()?;
    Some(UsageWindow {
        kind,
        percent: whole(utilization),
        resets_at: reported["resets_at"].as_str().map(str::to_owned),
        status: UsageStatus::Allowed,
    })
}

/// A percentage, rounded to a whole one, never below 0.
// The value is checked to be finite and at least 0, and rounded, before it is narrowed.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn whole(percent: f64) -> u32 {
    if percent.is_finite() {
        percent.max(0.0).round().min(f64::from(u32::MAX)) as u32
    } else {
        0
    }
}

/// Whether an error answering a request says Claude Code does not know the request at all.
fn unknown_request(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    (error.contains("unknown") || error.contains("unsupported")) && error.contains("subtype")
}

/// The usage limits in Claude Code's answer to `get_usage`, or in its error: unsupported when it
/// does not know the request, or answers without the limits Arden Code reads. Nothing for another
/// error, which may not happen again: it says nothing of the limits.
#[must_use]
pub fn limits_in(error: Option<&str>, answer: &Value) -> Option<UsageLimits> {
    let unsupported = UsageLimits {
        report: UsageReport::Unsupported,
        windows: Vec::new(),
    };
    if let Some(error) = error {
        return unknown_request(error).then_some(unsupported);
    }
    if answer["rate_limits_available"] == false {
        return Some(UsageLimits {
            report: UsageReport::NotForThisSignIn,
            windows: Vec::new(),
        });
    }
    let reported = &answer["rate_limits"];
    if !reported.is_object() {
        return Some(unsupported);
    }
    Some(UsageLimits {
        report: UsageReport::Reported,
        windows: WINDOWS
            .iter()
            .filter_map(|(name, kind)| window(*kind, &reported[*name]))
            .collect(),
    })
}

/// An answer's limits, with each warning or refusal heard for the same window, as long as it is
/// still the same window, until the same reset: `get_usage` says how much, not whether Claude Code
/// warns.
fn with_statuses_kept(mut answered: UsageLimits, before: &UsageLimits) -> UsageLimits {
    for window in &mut answered.windows {
        if let Some(heard) = before.windows.iter().find(|heard| {
            heard.kind == window.kind
                && heard.status != UsageStatus::Allowed
                && heard.resets_at.is_some()
                && heard.resets_at == window.resets_at
        }) {
            window.status = heard.status;
        }
    }
    answered
}

/// The usage limits, with what a `rate_limit_event` says about the window it names: its percentage
/// when it has one, its reset time, and whether Claude Code warns or refuses. A refused window is at
/// its limit. Per-model and overage windows, and a frame that names no window, change nothing.
fn with_rate_limit(mut limits: UsageLimits, info: &Value) -> UsageLimits {
    let Some(kind) = WINDOWS
        .iter()
        .find(|(name, _)| info["rateLimitType"] == *name)
        .map(|(_, kind)| *kind)
    else {
        return limits;
    };
    let status = match info["status"].as_str() {
        Some("allowed_warning") => UsageStatus::Warning,
        Some("rejected") => UsageStatus::Rejected,
        _ => UsageStatus::Allowed,
    };
    let known = limits.windows.iter().position(|window| window.kind == kind);
    let percent = info["utilization"]
        .as_f64()
        .map(|fraction| whole(fraction * 100.0))
        .or_else(|| known.map(|at| limits.windows[at].percent))
        .map(|percent| {
            if status == UsageStatus::Rejected {
                percent.max(100)
            } else {
                percent
            }
        })
        .or((status == UsageStatus::Rejected).then_some(100));
    let Some(percent) = percent else {
        return limits;
    };
    let resets_at = info["resetsAt"]
        .as_i64()
        .and_then(|seconds| OffsetDateTime::from_unix_timestamp(seconds).ok())
        .and_then(|moment| moment.format(&Rfc3339).ok())
        .or_else(|| known.and_then(|at| limits.windows[at].resets_at.clone()));
    let window = UsageWindow {
        kind,
        percent,
        resets_at,
        status,
    };
    if let Some(at) = known {
        limits.windows[at] = window;
    } else {
        limits.windows.push(window);
        limits
            .windows
            .sort_by_key(|window| window.kind != UsageWindowKind::FiveHour);
    }
    limits.report = UsageReport::Reported;
    limits
}

/// Hears new usage limits.
pub type Listener = Arc<dyn Fn(&UsageLimits) + Send + Sync>;

/// The usage limits Claude Code last reported, and when they were asked for.
#[derive(Default)]
pub struct Usage {
    limits: Mutex<UsageLimits>,
    /// Whether Arden Code asks at all: Show usage limits.
    asking: Mutex<bool>,
    asked: Mutex<Option<Instant>>,
    answered: Mutex<Option<Instant>>,
    listener: Mutex<Option<Listener>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Usage {
    pub fn limits(&self) -> UsageLimits {
        lock(&self.limits).clone()
    }

    pub fn ask(&self, asking: bool) {
        *lock(&self.asking) = asking;
    }

    pub fn listen(&self, listener: Listener) {
        *lock(&self.listener) = Some(listener);
    }

    /// Whether to ask now, which counts as asking: Arden Code is to ask, has not asked within
    /// `floor`, and has no answer younger than `older_than`.
    pub fn may_ask(&self, floor: Duration, older_than: Duration) -> bool {
        if !*lock(&self.asking)
            || lock(&self.answered).is_some_and(|answered| answered.elapsed() < older_than)
        {
            return false;
        }
        let mut asked = lock(&self.asked);
        if asked.is_some_and(|asked| asked.elapsed() < floor) {
            return false;
        }
        *asked = Some(Instant::now());
        true
    }

    /// Keeps the usage limits Claude Code answered with. A Claude Code that cannot answer takes
    /// nothing away from what its `rate_limit_event`s said, and a warning they said stays until its
    /// window resets.
    pub fn answer(&self, limits: UsageLimits) {
        *lock(&self.answered) = Some(Instant::now());
        self.change(|kept| {
            if limits.report == UsageReport::Unsupported && kept.report == UsageReport::Reported {
                kept.clone()
            } else {
                with_statuses_kept(limits, kept)
            }
        });
    }

    /// Keeps what a `rate_limit_event` says about the window it names.
    pub fn hear_rate_limit(&self, info: &Value) {
        self.change(|kept| with_rate_limit(kept.clone(), info));
    }

    /// Keeps new usage limits, and tells the listener when they changed.
    pub fn keep(&self, limits: UsageLimits) {
        self.change(|_| limits);
    }

    /// Changes the usage limits under one lock, so that two changes at once both count, and tells
    /// the listener what this change made of them, once the lock is let go.
    fn change(&self, change: impl FnOnce(&UsageLimits) -> UsageLimits) {
        let changed = {
            let mut kept = lock(&self.limits);
            let limits = change(&kept);
            if *kept == limits {
                None
            } else {
                *kept = limits.clone();
                Some(limits)
            }
        };
        let listener = lock(&self.listener).clone();
        if let (Some(limits), Some(listener)) = (changed, listener) {
            listener(&limits);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn event(window: &str, status: &str, utilization: f64) -> Value {
        json!({ "rateLimitType": window, "status": status, "utilization": utilization, "resetsAt": 1_798_000_000 })
    }

    #[test]
    fn rate_limit_events_heard_at_once_for_two_windows_both_stay() {
        for _ in 0..200 {
            let usage = Arc::new(Usage::default());
            let start = Arc::new(std::sync::Barrier::new(2));
            let hear = |window: &'static str| {
                let (usage, start) = (Arc::clone(&usage), Arc::clone(&start));
                std::thread::spawn(move || {
                    start.wait();
                    usage.hear_rate_limit(&event(window, "allowed", 0.4));
                })
            };
            let (five_hour, weekly) = (hear("five_hour"), hear("seven_day"));
            five_hour.join().expect("heard");
            weekly.join().expect("heard");

            assert_eq!(usage.limits().windows.len(), 2, "{:?}", usage.limits());
        }
    }

    #[test]
    fn the_listener_hears_the_limits_its_own_change_made() {
        let usage = Usage::default();
        let heard = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&heard);
        usage.listen(Arc::new(move |limits: &UsageLimits| {
            lock(&kept).push(limits.windows.len());
        }));

        usage.hear_rate_limit(&event("five_hour", "allowed", 0.4));
        usage.hear_rate_limit(&event("seven_day", "allowed", 0.2));

        assert_eq!(*lock(&heard), [1, 2]);
    }

    #[test]
    fn a_warning_heard_stays_when_an_answer_for_the_same_window_comes_after_it() {
        let usage = Usage::default();
        usage.hear_rate_limit(&event("five_hour", "allowed_warning", 0.82));
        let resets_at = usage.limits().windows[0].resets_at.clone();

        let answer = json!({
            "rate_limits": { "five_hour": { "utilization": 83.0, "resets_at": resets_at } }
        });
        usage.answer(limits_in(None, &answer).expect("an answer"));

        let five_hour = &usage.limits().windows[0];
        assert_eq!(five_hour.percent, 83);
        assert_eq!(five_hour.status, UsageStatus::Warning);
    }

    #[test]
    fn an_answer_for_a_new_window_after_the_reset_brings_no_old_warning() {
        let usage = Usage::default();
        usage.hear_rate_limit(&event("five_hour", "allowed_warning", 0.82));

        let answer = json!({
            "rate_limits": { "five_hour": { "utilization": 3.0, "resets_at": "2027-01-01T00:00:00Z" } }
        });
        usage.answer(limits_in(None, &answer).expect("an answer"));

        assert_eq!(usage.limits().windows[0].status, UsageStatus::Allowed);
    }

    #[test]
    fn only_a_request_claude_code_does_not_know_is_unsupported() {
        assert_eq!(
            limits_in(Some("Unknown subtype: get_usage"), &json!({})).map(|limits| limits.report),
            Some(UsageReport::Unsupported)
        );
        assert_eq!(
            limits_in(
                Some("Unsupported control request subtype: get_usage"),
                &json!({})
            )
            .map(|limits| limits.report),
            Some(UsageReport::Unsupported)
        );
        // Anything else may go another time: nothing is said of the limits.
        assert_eq!(limits_in(Some("The request timed out"), &json!({})), None);
    }

    #[test]
    fn an_answer_without_the_limits_arden_code_reads_is_not_reported_as_none() {
        assert_eq!(
            limits_in(None, &json!({ "something_new": true })).map(|limits| limits.report),
            Some(UsageReport::Unsupported)
        );
    }
}
