//! One copy of the app in a desktop session: a second launch hands what it was asked to the copy
//! that runs, and ends.
//!
//! On Windows, Tauri's plugin does it. On Linux the plugin waits for D-Bus without limit, and ends
//! the launch without a word when the copy that runs did not take it, so the app does it itself,
//! before GTK starts (ADR 0112).

use std::ffi::OsString;
use std::path::Path;

use tauri::AppHandle;

use crate::{open_folder_asked_for, window};

/// Does what another launch was asked: opens the folder it named, if any, and brings the window
/// forward. `working_dir` is empty when the folder it was started in is not known.
fn open(app: &AppHandle, arguments: Vec<String>, working_dir: &str) {
    let arguments: Vec<OsString> = arguments.into_iter().map(Into::into).collect();
    let working_dir = (!working_dir.is_empty()).then(|| Path::new(working_dir));
    open_folder_asked_for(app, &arguments, working_dir);
    window::focus_main_window(app);
}

/// The plugin that ends a second launch and hands it to the copy that runs. It must be the first
/// one.
#[cfg(windows)]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_single_instance::init(|app, arguments, working_dir| {
        open(app, arguments, &working_dir);
    })
}

#[cfg(target_os = "linux")]
pub use linux::RunningCopy;

#[cfg(target_os = "linux")]
mod linux {
    use std::sync::mpsc;

    use arden_linux::session_bus::{self, Unreachable};
    use arden_linux::single_instance::{Claim, Launch, OnlyCopy, claim};
    use tauri::AppHandle;

    /// This process as the copy of the app that runs, or why D-Bus cannot say that it is the only
    /// one. The app's folders say so either way: only one start can hold them.
    pub struct RunningCopy(Result<OnlyCopy, Unreachable>);

    impl RunningCopy {
        /// Makes this launch the copy that runs, or ends it: at once when the copy that runs took
        /// it, and saying so when that copy did not answer. When D-Bus itself does not answer, this
        /// process starts again without it, as everything that comes next would wait for it for
        /// ever.
        pub fn claim_or_end() -> Self {
            match claim(&Launch::of_this_process()) {
                Ok(Claim::Only(copy)) => Self(Ok(copy)),
                Ok(Claim::HandedOver) => std::process::exit(0),
                Ok(Claim::NotTaken) => {
                    eprintln!(
                        "Arden Code is already running, but it did not answer within {} seconds. \
                         Close it, or end its process, and start it again.",
                        session_bus::CALL_PATIENCE.as_secs()
                    );
                    std::process::exit(1);
                }
                Err(Unreachable::Silent) if !session_bus::is_left_out() => {
                    let error = session_bus::start_again_without();
                    eprintln!(
                        "Arden Code could not start without D-Bus, which does not answer: {error}"
                    );
                    std::process::exit(1);
                }
                Err(unreachable) => Self(Err(unreachable)),
            }
        }

        /// Whether D-Bus said that no other copy runs in this desktop session.
        pub const fn is_known_to_be_alone(&self) -> bool {
            self.0.is_ok()
        }

        /// Does what other launches ask from now on, those that waited since [`Self::claim_or_end`]
        /// first, or logs why none can.
        pub fn receive(self, app: &AppHandle) {
            let copy = match self.0 {
                Ok(copy) => copy,
                Err(unreachable) => {
                    tracing::warn!(
                        reason = %unreachable,
                        "Arden Code goes without D-Bus until it starts again: it shows no \
                         notifications, and a second launch cannot reach it"
                    );
                    return;
                }
            };
            let app = app.clone();
            let received = copy.receive(move |launch| {
                // Asked first: a copy that is ending must not begin what the launch then does itself.
                let answers = answers(&app);
                if answers {
                    super::open(&app, launch.arguments, &launch.working_dir);
                }
                answers
            });
            if let Err(error) = received {
                tracing::error!(%error, "a second launch cannot reach this one");
            }
        }
    }

    /// Waits until the main thread, which draws the window, answers: a window that hangs has not
    /// taken anything. Returns `false` when it never will, because the app is ending.
    fn answers(app: &AppHandle) -> bool {
        let (done, answer) = mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = done.send(());
        })
        .is_ok()
            && answer.recv().is_ok()
    }
}
