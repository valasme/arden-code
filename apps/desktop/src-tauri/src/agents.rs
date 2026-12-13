//! The commands for the agent programs: finding out which are installed.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use arden_agents::claude::driver::ClaudeDriver;
use arden_agents::claude::launch::{Connection, LaunchError, Launcher, ProgramLauncher, Start};
use arden_agents::detect::{self, AgentCli, Detection};
use arden_agents::usage::UsageLimits;
use arden_core::error::{AppError, ErrorCode};
use arden_process::supervisor::Supervisor;
use arden_settings::service::SettingsService;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

/// The supervisor that starts programs for the app, when Windows let it be made.
pub struct Programs(pub Option<Arc<Supervisor>>);

impl Programs {
    pub fn supervisor(&self) -> Result<Arc<Supervisor>, AppError> {
        self.0
            .clone()
            .ok_or_else(|| AppError::new(ErrorCode::ProcessSupervisor))
    }
}

/// The Claude driver (ADR 0038), shared by every reply, so that each session keeps its Claude
/// Code between turns.
pub struct Claude(pub Arc<ClaudeDriver>);

impl Claude {
    /// The driver that starts the person's own `claude` under the supervisor, or one that says why
    /// it cannot, when Windows did not let the supervisor be made.
    pub fn with(supervisor: Option<&Arc<Supervisor>>) -> Self {
        let launcher: Arc<dyn Launcher> = match supervisor {
            Some(supervisor) => Arc::new(ProgramLauncher::new(Arc::clone(supervisor))),
            None => Arc::new(Unsupervised),
        };
        Self(Arc::new(ClaudeDriver::new(launcher)))
    }

    /// Tells the page each time the person's usage limits change, and asks for them while Show
    /// usage limits is on, asking again at once when it is turned back on (ADR 0043).
    pub fn report_usage_to(&self, app: &AppHandle, settings: &SettingsService) {
        let page = app.clone();
        self.0
            .on_usage_limits(Arc::new(move |limits: &UsageLimits| {
                let _ = UsageLimitsChanged {
                    limits: limits.clone(),
                }
                .emit(&page);
            }));
        let shown = settings.get().agents.show_usage_limits;
        self.0.ask_for_usage(shown);
        let driver = Arc::clone(&self.0);
        let app = app.clone();
        let was_shown = AtomicBool::new(shown);
        settings.subscribe(move |settings, _| {
            let shown = settings.agents.show_usage_limits;
            driver.ask_for_usage(shown);
            if shown && !was_shown.swap(shown, Ordering::AcqRel) {
                refresh_usage(&app, Duration::ZERO);
            } else {
                was_shown.store(shown, Ordering::Release);
            }
        });
    }
}

/// Tells the page that Claude Code reported new usage limits (ADR 0043).
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct UsageLimitsChanged {
    pub limits: UsageLimits,
}

/// How old the usage limits may be when the window comes back into focus before Claude Code is
/// asked again (ADR 0043).
const FOCUS_REFRESH: Duration = Duration::from_mins(5);

/// Asks Claude Code for the person's usage limits on a thread of its own, from the Playground,
/// unless it was asked within the last minute or answered within `older_than`. The page hears the
/// answer through [`UsageLimitsChanged`].
fn refresh_usage(app: &AppHandle, older_than: Duration) {
    let driver = Arc::clone(&app.state::<Claude>().0);
    let Some(folder) =
        crate::sessions::playground_folder(&app.state::<crate::sessions::Sessions>())
    else {
        return;
    };
    std::thread::spawn(move || {
        driver.refresh_usage(&folder, older_than);
    });
}

/// Starts nothing: programs cannot be supervised on this computer (`ARD-PROC-001`).
struct Unsupervised;

impl Launcher for Unsupervised {
    fn launch(&self, _start: &Start) -> Result<Connection, LaunchError> {
        Err(LaunchError::Failed(
            "Arden Code cannot start programs on this computer (ARD-PROC-001)".into(),
        ))
    }
}

/// What was found about the agent programs, once they were looked for: kept, so that Settings →
/// Agents and the agent of a new session need not look again (ADR 0039).
#[derive(Default)]
pub struct Detections(Mutex<Detected>, Condvar);

/// Something to do once the first look for the agent programs has settled, told whether Claude Code
/// was found.
type WhenSettled = Box<dyn FnOnce(bool) + Send>;

#[derive(Default)]
struct Detected {
    found: Option<Vec<Detection>>,
    /// Whether the first look has settled: found something, or could not look.
    settled: bool,
    waiting: Vec<WhenSettled>,
    /// How many looks have begun: only the latest one's finding is kept.
    looks: u64,
    /// Whether the latest look is under way, for a request that can wait for it.
    looking: bool,
    /// Why the latest look could not run, for the requests that waited for it.
    failed: Option<AppError>,
}

/// Whether Claude Code is among what was found.
fn has_claude(found: Option<&Vec<Detection>>) -> bool {
    found
        .into_iter()
        .flatten()
        .any(|found| found.cli == AgentCli::Claude && found.installed)
}

/// Marks the first look as settled and does what waited for it, outside the lock, so that what
/// it does may ask again.
fn settle_with(mut detected: std::sync::MutexGuard<'_, Detected>) {
    detected.settled = true;
    let claude_installed = has_claude(detected.found.as_ref());
    let waiting = std::mem::take(&mut detected.waiting);
    drop(detected);
    for then in waiting {
        then(claude_installed);
    }
}

impl Detections {
    fn lock(&self) -> std::sync::MutexGuard<'_, Detected> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Marks the first look as settled though nothing was found, as when it could not run, and does
    /// what waited for it.
    fn settle(&self) {
        settle_with(self.lock());
    }

    /// Does `then` once the first look for the agent programs has settled, at once when it has,
    /// telling it whether Claude Code was found: what a new session's agent depends on.
    pub fn when_settled(&self, then: impl FnOnce(bool) + Send + 'static) {
        let mut detected = self.lock();
        if detected.settled {
            let claude_installed = has_claude(detected.found.as_ref());
            drop(detected);
            then(claude_installed);
        } else {
            detected.waiting.push(Box::new(then));
        }
    }

    /// Looks for the agent programs with `look`, or answers what was found (ADR 0039): what is
    /// kept, unless `fresh`; else the finding of a look under way, waited for, unless `fresh`; else
    /// a new look's. Only the latest look's finding is kept, so one that ends after a fresher one
    /// began is answered but not kept. With the finding, whether it was kept. Blocks while it looks
    /// or waits.
    fn look_with(
        &self,
        fresh: bool,
        look: impl FnOnce() -> Result<Vec<Detection>, AppError>,
    ) -> Result<(Vec<Detection>, bool), AppError> {
        let mut detected = self.lock();
        if !fresh {
            if let Some(kept) = &detected.found
                && !detected.looking
            {
                return Ok((kept.clone(), true));
            }
            if detected.looking {
                let awaited = detected.looks;
                while detected.looking && detected.looks == awaited {
                    detected = self
                        .1
                        .wait(detected)
                        .unwrap_or_else(PoisonError::into_inner);
                }
                if let Some(failed) = &detected.failed {
                    return Err(failed.clone());
                }
                if let Some(kept) = &detected.found {
                    return Ok((kept.clone(), true));
                }
            }
        }
        detected.looks += 1;
        let this = detected.looks;
        detected.looking = true;
        detected.failed = None;
        drop(detected);

        let found = look();

        let mut detected = self.lock();
        let latest = detected.looks == this;
        if latest {
            detected.looking = false;
            match &found {
                Ok(found) => detected.found = Some(found.clone()),
                Err(error) => detected.failed = Some(error.clone()),
            }
            self.1.notify_all();
            settle_with(detected);
        }
        found.map(|found| (found, latest))
    }

    /// Whether Claude Code was found, the last time the agent programs were looked for.
    pub fn claude_installed(&self) -> bool {
        has_claude(self.lock().found.as_ref())
    }
}

/// Tells the page what was found about the agent programs, when they were looked for on their own.
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AgentsDetected {
    pub detections: Vec<Detection>,
}

/// Looks for the agent programs as [`Detections::look_with`] does. Asking each for its version can
/// take a moment, so it runs off the thread of the window.
async fn look(
    app: &AppHandle,
    supervisor: Arc<Supervisor>,
    fresh: bool,
) -> Result<(Vec<Detection>, bool), AppError> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Detections>()
            .look_with(fresh, || Ok(detect::detect_all(&supervisor)))
    })
    .await
    .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))?
}

/// Looks for the agent programs once, in the background after start, keeps what was found, and
/// tells the page (ADR 0039). A Look again that began meanwhile has the last word.
pub fn detect_after_start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(supervisor) = app.state::<Programs>().0.clone() else {
            app.state::<Detections>().settle();
            return;
        };
        match look(&app, supervisor, false).await {
            Ok((found, kept)) => {
                if !kept {
                    return;
                }
                let claude_installed = app.state::<Detections>().claude_installed();
                let _ = AgentsDetected { detections: found }.emit(&app);
                if claude_installed {
                    refresh_usage(&app, Duration::ZERO);
                }
            }
            Err(error) => {
                tracing::warn!(
                    code = error.code.as_str(),
                    details = error.details.as_deref().unwrap_or_default(),
                    "the agent programs could not be looked for"
                );
                app.state::<Detections>().settle();
            }
        }
    });
}

/// What was found about the Claude Code and Codex programs: where they are, which version, and
/// whether Claude Code is signed in. It changes nothing. What was found is kept, and a look under
/// way is waited for; `fresh` looks again, as Look again does.
///
/// # Errors
///
/// Returns `ARD-PROC-001` when programs cannot be supervised on this computer, and an unexpected
/// error when the search itself could not run.
#[tauri::command]
#[specta::specta]
pub async fn detect_agents(
    fresh: bool,
    app: AppHandle,
    programs: State<'_, Programs>,
) -> Result<Vec<Detection>, AppError> {
    let (found, _) = look(&app, programs.supervisor()?, fresh).await?;
    Ok(found)
}

/// The person's usage limits, as Claude Code last reported them (ADR 0043): unknown until it has
/// been asked.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps, clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn usage_limits(claude: State<'_, Claude>) -> Result<UsageLimits, AppError> {
    Ok(claude.0.usage_limits())
}

/// Asks Claude Code for the person's usage limits again (ADR 0043): on Look again, or, with
/// `on_focus`, when the window comes back into focus and they are more than 5 minutes old. Never
/// more than once a minute. The answer comes as [`UsageLimitsChanged`].
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008).
#[allow(clippy::unnecessary_wraps, clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn refresh_usage_limits(on_focus: bool, app: AppHandle) -> Result<(), AppError> {
    refresh_usage(
        &app,
        if on_focus {
            FOCUS_REFRESH
        } else {
            Duration::ZERO
        },
    );
    Ok(())
}

/// Starts a program that runs for a minute, in the job, and returns its process number. Tests use it
/// to see that a program ends when the app does. Debug builds only.
///
/// # Errors
///
/// Returns an error when the program cannot be started.
#[cfg(debug_assertions)]
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn debug_spawn_sleeper(programs: State<'_, Programs>) -> Result<u32, AppError> {
    use arden_process::command::Arg;
    use arden_process::resolve::resolve_from_environment;

    let supervisor = programs.supervisor()?;
    let ping = resolve_from_environment("ping")
        .ok_or_else(|| AppError::new(ErrorCode::Unexpected).with_details("ping was not found"))?;
    let started = supervisor
        .spawn(
            "sleeper",
            &ping,
            &[
                Arg::Literal("-n"),
                Arg::Literal("120"),
                Arg::Literal("127.0.0.1"),
            ],
        )
        .map_err(|error| {
            AppError::new(ErrorCode::ProcessSupervisor).with_details(error.to_string())
        })?;
    Ok(started.child.id())
}

#[cfg(test)]
mod detections_tests {
    use super::*;

    fn claude(installed: bool) -> Detection {
        Detection {
            cli: AgentCli::Claude,
            installed,
            path: None,
            version: None,
            minimum_version: None,
            too_old: false,
            signed_in: None,
            install_url: String::new(),
        }
    }

    fn told(detections: &Detections) -> Arc<Mutex<Vec<bool>>> {
        let told = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&told);
        detections.when_settled(move |claude_installed| {
            kept.lock().unwrap().push(claude_installed);
        });
        told
    }

    #[test]
    fn a_look_asked_for_while_one_is_under_way_waits_for_it_and_looks_no_more() {
        let detections = Arc::new(Detections::default());
        let looks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let held = Arc::new(std::sync::Barrier::new(2));
        let first = {
            let (detections, looks, held) = (
                Arc::clone(&detections),
                Arc::clone(&looks),
                Arc::clone(&held),
            );
            std::thread::spawn(move || {
                detections.look_with(false, || {
                    looks.fetch_add(1, Ordering::SeqCst);
                    held.wait();
                    Ok(vec![claude(true)])
                })
            })
        };
        while looks.load(Ordering::SeqCst) == 0 {
            std::thread::yield_now();
        }
        let second = {
            let (detections, looks) = (Arc::clone(&detections), Arc::clone(&looks));
            std::thread::spawn(move || {
                detections.look_with(false, || {
                    looks.fetch_add(1, Ordering::SeqCst);
                    Ok(vec![claude(false)])
                })
            })
        };
        std::thread::sleep(std::time::Duration::from_millis(50));
        held.wait();

        assert_eq!(first.join().unwrap(), Ok((vec![claude(true)], true)));
        assert_eq!(second.join().unwrap(), Ok((vec![claude(true)], true)));
        assert_eq!(looks.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_look_that_ends_after_a_fresher_one_began_is_not_kept() {
        let detections = Arc::new(Detections::default());
        let held = Arc::new(std::sync::Barrier::new(2));
        let started = Arc::new(AtomicBool::new(false));
        let older = {
            let (detections, held, started) = (
                Arc::clone(&detections),
                Arc::clone(&held),
                Arc::clone(&started),
            );
            std::thread::spawn(move || {
                detections.look_with(false, || {
                    started.store(true, Ordering::SeqCst);
                    held.wait();
                    Ok(vec![claude(false)])
                })
            })
        };
        while !started.load(Ordering::SeqCst) {
            std::thread::yield_now();
        }

        // Look again, while the first look is still under way.
        let fresh = detections.look_with(true, || Ok(vec![claude(true)]));
        held.wait();

        assert_eq!(fresh, Ok((vec![claude(true)], true)));
        assert_eq!(older.join().unwrap(), Ok((vec![claude(false)], false)));
        assert!(detections.claude_installed(), "the fresher look is kept");
    }

    #[test]
    fn what_waits_for_the_first_look_is_done_once_it_finds_claude_code() {
        let detections = Detections::default();
        let told = told(&detections);
        assert!(told.lock().unwrap().is_empty(), "it waits for the look");

        detections
            .look_with(true, || Ok(vec![claude(true)]))
            .expect("a look");

        assert_eq!(*told.lock().unwrap(), vec![true]);
    }

    #[test]
    fn what_waits_is_done_when_the_look_could_not_run_and_hears_claude_code_is_missing() {
        let detections = Detections::default();
        let told = told(&detections);

        detections.settle();

        assert_eq!(*told.lock().unwrap(), vec![false]);
    }

    #[test]
    fn once_the_look_has_settled_what_asks_is_done_at_once() {
        let detections = Detections::default();
        detections
            .look_with(true, || Ok(vec![claude(false)]))
            .expect("a look");

        let told = told(&detections);

        assert_eq!(*told.lock().unwrap(), vec![false]);
    }

    #[test]
    fn what_waits_is_done_only_once_though_the_programs_are_looked_for_again() {
        let detections = Detections::default();
        let told = told(&detections);

        detections
            .look_with(true, || Ok(vec![claude(true)]))
            .expect("a look");
        detections
            .look_with(true, || Ok(vec![claude(false)]))
            .expect("a look");

        assert_eq!(*told.lock().unwrap(), vec![true]);
        assert!(!detections.claude_installed());
    }
}
