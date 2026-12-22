//! The app ID of the app's windows on Linux, and the desktop entry it names (ADR 0113).
//!
//! A Wayland window has no icon or name of its own: the desktop takes both from the desktop entry
//! named after the window's app ID. Left alone, GTK makes the app ID the program's file name, which
//! no entry is named after.

use std::ffi::OsString;
use std::io::{self, Write};
use std::path::PathBuf;

use arden_core::paths::AppPaths;
use arden_core::{APP_NAME, files};
use arden_linux::desktop_entry::DesktopEntry;
use tauri::Manager;
use tauri::utils::config::BundleType;

/// The app's icon, for the entry the app brings.
static ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

/// The app ID of a build no package installed, which brings its own entry ([`bring_entry`]). It is not
/// the packages' own: a person's entry takes the place of an installed one with the same name.
const UNPACKAGED: &str = "arden-code";

/// The app ID of a build packaged as `bundle`. A `.deb` and an `.rpm` install a desktop entry, which
/// Tauri names after the product.
const fn app_id(bundle: Option<&BundleType>) -> &'static str {
    match bundle {
        Some(BundleType::Deb | BundleType::Rpm) => APP_NAME,
        _ => UNPACKAGED,
    }
}

/// Gives the windows made from now on their app ID, and brings the desktop entry it names when no
/// package installed one. With `own_folder`, the app was given a folder for all of its files, and
/// writes no entry outside it. An entry that cannot be brought costs the icon, not the start.
pub fn give_to_windows(app: &tauri::App, paths: &AppPaths, own_folder: bool) {
    let bundle = tauri::utils::platform::bundle_type();
    let id = app_id(bundle.as_ref());
    if id == UNPACKAGED
        && !own_folder
        && let Err(error) = bring_entry(app, paths, bundle.as_ref())
    {
        tracing::warn!(%error, "could not bring a desktop entry, so the window may have no icon");
    }
    // GTK takes a window's app ID from the program's name, which is also what a screen reader is told
    // the app is called: every app ID here is one to be read out.
    gtk::glib::set_prgname(Some(id));
}

/// The file that starts a build packaged as `bundle`. An `AppImage` runs from a folder that is gone
/// once it ends, so the `AppImage` itself starts it: `appimage`, which any other build may have been
/// handed by an `AppImage` that started it.
fn program_file(
    bundle: Option<&BundleType>,
    appimage: Option<OsString>,
    program: impl FnOnce() -> io::Result<PathBuf>,
) -> io::Result<PathBuf> {
    match (bundle, appimage) {
        (Some(BundleType::AppImage), Some(appimage)) => Ok(appimage.into()),
        _ => program(),
    }
}

/// Brings the desktop entry of a build no package installed, with its icon in the app's own folder.
fn bring_entry(app: &tauri::App, paths: &AppPaths, bundle: Option<&BundleType>) -> io::Result<()> {
    let icon = paths.icon_file();
    if !std::fs::read(&icon).is_ok_and(|there| there == ICON) {
        std::fs::create_dir_all(&paths.local)?;
        files::replace(&icon, |file| file.write_all(ICON))?;
    }
    let program = program_file(bundle, app.env().appimage, std::env::current_exe)?;
    let applications = app
        .path()
        .data_dir()
        .map_err(io::Error::other)?
        .join("applications");
    DesktopEntry {
        app_id: UNPACKAGED,
        name: APP_NAME,
        program: &program,
        icon: &icon,
    }
    .bring_to(&applications)
    .map(drop)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    /// `Arden Code.desktop` is what the release trial finds in the installed packages.
    #[test]
    fn a_packages_windows_are_named_after_the_entry_it_installs() {
        assert_eq!(app_id(Some(&BundleType::Deb)), "Arden Code");
        assert_eq!(app_id(Some(&BundleType::Rpm)), "Arden Code");
    }

    #[test]
    fn a_build_no_package_installed_has_an_app_id_no_package_uses() {
        assert_eq!(app_id(Some(&BundleType::AppImage)), "arden-code");
        assert_eq!(app_id(None), "arden-code");
    }

    #[test]
    fn an_appimage_is_started_by_its_file_and_any_other_build_by_its_program() {
        let appimage = || Some("/home/ada/Other.AppImage".into());
        let program = || Ok("/opt/arden-code".into());
        let started_by =
            |bundle, appimage| program_file(bundle, appimage, program).expect("a path");

        assert_eq!(
            started_by(Some(&BundleType::AppImage), appimage()),
            Path::new("/home/ada/Other.AppImage")
        );
        // Unpacked, an AppImage has no file to start it by.
        assert_eq!(
            started_by(Some(&BundleType::AppImage), None),
            Path::new("/opt/arden-code")
        );
        // A program started from a terminal in another app's AppImage is handed that app's variable.
        assert_eq!(started_by(None, appimage()), Path::new("/opt/arden-code"));
    }
}
