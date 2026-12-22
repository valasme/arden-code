//! Keeping the computer awake while an agent works, as Settings → Agents says (#423, ADR 0111).

use std::any::Any;
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use arden_settings::service::SettingsService;
use arden_settings::settings::KeepAwake;
use tauri::{AppHandle, Manager};

use crate::sessions::Sessions;
use crate::{catalog, platform};

/// How long the computer is still kept awake once no agent works any more. When background work
/// ends, Claude Code starts a reply to it by itself a moment later: a computer nobody touched for
/// long enough would go to sleep in between.
const LINGER: Duration = Duration::from_secs(30);

/// Decides what is held awake, from what the setting says and whether an agent works. It is given
/// the time, and `take`, which asks the system: dropping the `H` it gives lets go.
struct Keeper<H, F> {
    take: F,
    /// What was asked for, and what the system gave, if it did: it is not asked again for the same.
    held: Option<(KeepAwake, Option<H>)>,
    let_go_at: Option<Instant>,
}

impl<H, F: Fn(KeepAwake) -> Result<H, String>> Keeper<H, F> {
    fn new(take: F) -> Self {
        Self {
            take,
            held: None,
            let_go_at: None,
        }
    }

    /// Follows the setting and the agents as they are at `now`. Answers how long until it has to
    /// look again by itself, if at all.
    fn follow(&mut self, setting: KeepAwake, working: bool, now: Instant) -> Option<Duration> {
        if working || self.held.is_none() {
            self.let_go_at = None;
        } else {
            self.let_go_at.get_or_insert(now + LINGER);
        }
        let lingers = self.let_go_at.is_some_and(|at| now < at);
        let wanted = (setting != KeepAwake::Off && (working || lingers)).then_some(setting);
        if self.held.as_ref().map(|(what, _)| *what) != wanted {
            // What was held is let go only once the new is held, so the computer cannot go to
            // sleep in between.
            let next = wanted.map(|what| (what, self.ask(what)));
            self.held = next;
            if self.held.is_none() {
                self.let_go_at = None;
                tracing::info!("not kept awake any more");
            }
        }
        self.let_go_at.map(|at| at.saturating_duration_since(now))
    }

    /// Asks the system. A refusal is only logged: it is no reason to disturb a reply.
    fn ask(&self, what: KeepAwake) -> Option<H> {
        match (self.take)(what) {
            Ok(held) => {
                tracing::info!(?what, "kept awake while an agent works");
                Some(held)
            }
            Err(reason) => {
                tracing::warn!(?what, %reason, "the system does not keep awake while an agent works");
                None
            }
        }
    }
}

/// Keeps the computer awake as Settings → Agents says while an agent works in `sessions`, from now
/// on. A thread of its own asks the system, which may take its time to answer, and looks at the
/// setting and the agents anew each time one of them changes, so changes can come in any order.
pub fn follow(app: &AppHandle, sessions: &Sessions) {
    let (tell, changes) = mpsc::channel();
    app.state::<SettingsService>().subscribe({
        let tell = tell.clone();
        move |_, _| {
            let _ = tell.send(());
        }
    });
    sessions.on_working_changed(Arc::new(move || {
        let _ = tell.send(());
    }));
    let (app, sessions) = (app.clone(), Arc::clone(sessions));
    let started = thread::Builder::new()
        .name("keep-awake".to_owned())
        .spawn(move || {
            keep(Keeper::new(take), &changes, || {
                let settings = app.state::<SettingsService>().get();
                (settings.agents.keep_awake, sessions.working())
            });
        });
    if let Err(error) = started {
        tracing::warn!(%error, "nothing keeps the computer awake while an agent works");
    }
}

/// Follows what `look` sees, the setting and whether an agent works, at each change until no more
/// can come.
fn keep<H, F: Fn(KeepAwake) -> Result<H, String>>(
    mut keeper: Keeper<H, F>,
    changes: &Receiver<()>,
    look: impl Fn() -> (KeepAwake, bool),
) {
    loop {
        let (setting, working) = look();
        let more = match keeper.follow(setting, working, Instant::now()) {
            Some(moment) => changes.recv_timeout(moment) != Err(RecvTimeoutError::Disconnected),
            None => changes.recv().is_ok(),
        };
        if !more {
            return;
        }
    }
}

/// What the system holds awake until it is dropped, or a debug build's file.
type Hold = Box<dyn Any>;

fn take(what: KeepAwake) -> Result<Hold, String> {
    #[cfg(debug_assertions)]
    if let Some(file) = std::env::var_os(FILE_VARIABLE) {
        return Ok(Box::new(Noted::hold(file.into(), what)?));
    }
    let reason = catalog::text("native.keepAwake.reason", &[]);
    let hold = platform::awake::hold(what == KeepAwake::ComputerAndScreen, &reason)?;
    Ok(Box::new(hold))
}

/// The variable that makes a debug build write to a file what it holds awake and lets go, instead
/// of asking the system, so that a test can see it.
#[cfg(debug_assertions)]
pub const FILE_VARIABLE: &str = "ARDEN_CODE_KEEP_AWAKE_FILE";

/// Writes a line to a file when it starts to hold, and one when it is dropped. Debug builds only.
#[cfg(debug_assertions)]
struct Noted {
    file: std::path::PathBuf,
    what: KeepAwake,
}

#[cfg(debug_assertions)]
impl Noted {
    fn hold(file: std::path::PathBuf, what: KeepAwake) -> Result<Self, String> {
        let noted = Self { file, what };
        noted.note("hold").map_err(|error| error.to_string())?;
        Ok(noted)
    }

    fn note(&self, happened: &str) -> std::io::Result<()> {
        use std::io::Write;

        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.file)?;
        writeln!(file, "{happened} {:?}", self.what)
    }
}

#[cfg(debug_assertions)]
impl Drop for Noted {
    fn drop(&mut self) {
        let _ = self.note("let go");
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::sync::Mutex;

    use super::*;
    use KeepAwake::{Computer, ComputerAndScreen, Off};

    type Heard = Rc<RefCell<Vec<String>>>;

    /// Something held awake, which notes when it is let go.
    struct Held(KeepAwake, Heard);

    impl Drop for Held {
        fn drop(&mut self) {
            self.1.borrow_mut().push(format!("let go {:?}", self.0));
        }
    }

    /// What a system that takes every request was asked, in order, since it was last looked at.
    struct System(Heard);

    impl System {
        fn heard(&self) -> Vec<String> {
            self.0.borrow_mut().drain(..).collect()
        }
    }

    type Take = Box<dyn Fn(KeepAwake) -> Result<Held, String>>;

    fn keeper() -> (Keeper<Held, Take>, System, Instant) {
        let heard = Heard::default();
        let note = Rc::clone(&heard);
        let take: Take = Box::new(move |what| {
            note.borrow_mut().push(format!("hold {what:?}"));
            Ok(Held(what, Rc::clone(&note)))
        });
        (Keeper::new(take), System(heard), Instant::now())
    }

    #[test]
    fn nothing_is_held_while_the_setting_is_off_or_no_agent_works() {
        let (mut keeper, system, now) = keeper();

        assert_eq!(keeper.follow(Off, true, now), None);
        assert_eq!(keeper.follow(Off, false, now), None);
        assert_eq!(keeper.follow(Computer, false, now), None);
        assert_eq!(keeper.follow(ComputerAndScreen, false, now), None);

        assert!(system.heard().is_empty());
    }

    #[test]
    fn what_the_setting_says_is_held_once_for_as_long_as_an_agent_works() {
        for setting in [Computer, ComputerAndScreen] {
            let (mut keeper, system, now) = keeper();

            assert_eq!(keeper.follow(setting, true, now), None);
            assert_eq!(keeper.follow(setting, true, now + LINGER * 100), None);

            assert_eq!(system.heard(), [format!("hold {setting:?}")]);
        }
    }

    #[test]
    fn it_lets_go_a_moment_after_the_last_agent_stopped_working() {
        let (mut keeper, system, now) = keeper();
        keeper.follow(Computer, true, now);
        system.heard();

        assert_eq!(keeper.follow(Computer, false, now), Some(LINGER));
        assert_eq!(
            keeper.follow(Computer, false, now + LINGER / 2),
            Some(LINGER / 2),
            "looking again does not start the moment anew"
        );
        assert!(system.heard().is_empty());
        assert_eq!(keeper.follow(Computer, false, now + LINGER), None);

        assert_eq!(system.heard(), ["let go Computer"]);
    }

    #[test]
    fn it_never_lets_go_when_an_agent_goes_on_within_that_moment() {
        let (mut keeper, system, now) = keeper();
        keeper.follow(Computer, true, now);

        keeper.follow(Computer, false, now);
        assert_eq!(keeper.follow(Computer, true, now + LINGER / 2), None);
        let later = now + LINGER * 2;
        assert_eq!(
            keeper.follow(Computer, false, later),
            Some(LINGER),
            "the next stop gets a moment of its own"
        );

        assert_eq!(system.heard(), ["hold Computer"]);
    }

    #[test]
    fn a_change_of_the_setting_applies_at_once_with_no_gap() {
        let (mut keeper, system, now) = keeper();
        keeper.follow(Computer, true, now);
        keeper.follow(ComputerAndScreen, true, now);
        assert_eq!(
            system.heard(),
            ["hold Computer", "hold ComputerAndScreen", "let go Computer"]
        );

        keeper.follow(Off, true, now);
        assert_eq!(system.heard(), ["let go ComputerAndScreen"]);
        keeper.follow(Computer, true, now);
        assert_eq!(system.heard(), ["hold Computer"]);
    }

    #[test]
    fn turning_it_off_does_not_wait_for_the_moment_to_pass() {
        let (mut keeper, system, now) = keeper();
        keeper.follow(Computer, true, now);
        keeper.follow(Computer, false, now);
        system.heard();

        assert_eq!(keeper.follow(Off, false, now), None);

        assert_eq!(system.heard(), ["let go Computer"]);
    }

    #[test]
    fn a_system_that_refuses_is_asked_once_for_each_stretch_of_work() {
        let asked = RefCell::new(0);
        let mut keeper = Keeper::new(|_| -> Result<(), String> {
            *asked.borrow_mut() += 1;
            Err("no way to stay awake".to_owned())
        });
        let now = Instant::now();

        keeper.follow(Computer, true, now);
        keeper.follow(Computer, true, now);
        assert_eq!(*asked.borrow(), 1);
        keeper.follow(Computer, false, now);
        keeper.follow(Computer, false, now + LINGER);
        keeper.follow(Computer, true, now + LINGER);

        assert_eq!(*asked.borrow(), 2);
    }

    /// Something held awake, which tells another thread when it is let go.
    struct Sent(mpsc::Sender<String>);

    impl Drop for Sent {
        fn drop(&mut self) {
            let _ = self.0.send("let go".to_owned());
        }
    }

    #[test]
    fn each_change_is_followed_until_no_more_can_come_and_then_it_lets_go() {
        let (tell, changes) = mpsc::channel();
        let (note, heard) = mpsc::channel();
        let state = Arc::new(Mutex::new((Off, false)));
        let look = {
            let state = Arc::clone(&state);
            move || *state.lock().expect("the state")
        };
        let keeping = thread::spawn(move || {
            let keeper = Keeper::new(|what| {
                let _ = note.send(format!("hold {what:?}"));
                Ok(Sent(note.clone()))
            });
            keep(keeper, &changes, look);
        });
        let next = || heard.recv_timeout(Duration::from_secs(10));

        *state.lock().expect("the state") = (Computer, true);
        tell.send(()).expect("it listens");
        assert_eq!(next(), Ok("hold Computer".to_owned()));
        drop(tell);

        assert_eq!(next(), Ok("let go".to_owned()));
        keeping.join().expect("it ended");
    }

    #[test]
    fn a_debug_build_can_note_what_it_holds_in_a_file_instead() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = folder.path().join("awake.txt");

        let hold = Noted::hold(file.clone(), ComputerAndScreen).expect("noted");
        drop(hold);

        let noted = std::fs::read_to_string(file).expect("the file");
        assert_eq!(noted, "hold ComputerAndScreen\nlet go ComputerAndScreen\n");
    }
}
