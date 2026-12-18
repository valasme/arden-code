//! The main window's first moments: where it opens, no white flash, and never stuck hidden.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use arden_core::paths::AppPaths;
use arden_settings::settings::{Advanced, Settings, Theme as ThemeSetting};
use serde::Serialize;
use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::window::Color;
use tauri::{AppHandle, Manager, Theme, WebviewWindow};

use crate::settings::SystemPreferences;
use crate::window_state;

/// How long the UI has to show the window before Rust shows it anyway.
const SHOW_FALLBACK: Duration = Duration::from_secs(5);

/// Where the page finds what its first frame needs. `src/lib/firstFrame.ts` reads the same name; a
/// contract test checks that they agree.
pub const FIRST_FRAME_GLOBAL: &str = "__ARDEN_FIRST_FRAME__";

/// What the page's first frame is drawn with, in the shape the commands return.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FirstFrame<'a> {
    settings: &'a Settings,
    system_preferences: &'a SystemPreferences,
}

/// A script that runs before the page's own code and hands it the settings and Windows' text size
/// and regional format. The first frame then does not wait for a round trip to Rust, which goes
/// through the isolation frame and is the slowest part of a start. `None` if they cannot be written.
#[must_use]
pub fn first_frame_script(
    settings: &Settings,
    system_preferences: &SystemPreferences,
) -> Option<String> {
    let first_frame = FirstFrame {
        settings,
        system_preferences,
    };
    let json = serde_json::to_string(&first_frame).ok()?;
    // JSON is a JavaScript expression, so it can be assigned as it is.
    Some(format!("window.{FIRST_FRAME_GLOBAL} = {json};"))
}

/// Whether the main window's page has loaded before.
#[derive(Default)]
struct FirstLoad(AtomicBool);

impl FirstLoad {
    /// True the first time the page has finished loading, and never after.
    fn should_show(&self, event: PageLoadEvent) -> bool {
        event == PageLoadEvent::Finished && !self.0.swap(true, Ordering::Relaxed)
    }
}

/// Shows the window the first time its page has finished loading.
///
/// A page that was handed its first frame (`first_frame_script`) has drawn it by then: it draws
/// while it loads, and loading ends after that. Showing the window from here saves the round trip
/// through the isolation frame that the page's own call takes, which is 150 to 250 ms of a start.
/// The page still asks for it after drawing, which does nothing once the window is shown.
pub fn show_when_first_loaded() -> impl Fn(WebviewWindow, PageLoadPayload<'_>) + Send + Sync {
    let first_load = FirstLoad::default();
    move |window, payload| {
        if first_load.should_show(payload.event()) {
            let _ = window.show();
        }
    }
}

/// The color behind the web page, as red, green, blue and alpha.
///
/// It must equal the theme's `--background` token (`tokens.css`), so the window is already the
/// right color before the UI has drawn anything. A contract test compares the two.
#[must_use]
pub fn startup_background(dark: bool) -> (u8, u8, u8, u8) {
    if dark {
        (10, 10, 10, 255)
    } else {
        (255, 255, 255, 255)
    }
}

/// Whether the window should start dark: the chosen theme, or Windows' own when it follows Windows.
#[must_use]
pub fn starts_dark(theme: ThemeSetting, windows_is_dark: bool) -> bool {
    match theme {
        ThemeSetting::Dark => true,
        ThemeSetting::Light => false,
        ThemeSetting::System => windows_is_dark,
    }
}

/// The theme to give the window itself, so that Windows' menus and title bar buttons match the app.
/// `None` follows Windows.
#[must_use]
pub fn native_theme(theme: ThemeSetting) -> Option<Theme> {
    match theme {
        ThemeSetting::System => None,
        ThemeSetting::Light => Some(Theme::Light),
        ThemeSetting::Dark => Some(Theme::Dark),
    }
}

/// Makes the window's own theme match the setting.
pub fn apply_native_theme(app: &AppHandle, theme: ThemeSetting) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_theme(native_theme(theme));
    }
}

/// Applies the advanced settings that show in the window itself: the title bar of Windows instead
/// of the one the app draws, and the browser features developer mode turns on.
pub fn apply_advanced(app: &AppHandle, advanced: &Advanced) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Err(error) = window.set_decorations(advanced.native_title_bar) {
        tracing::warn!(%error, "could not switch the title bar");
    }
    // A debug build keeps the browser's menu and shortcuts, which developers use.
    #[cfg(not(debug_assertions))]
    if let Err(error) = crate::webview::harden(&window, advanced.developer_mode) {
        tracing::warn!(%error, "could not set up the web engine");
    }
}

/// Puts the hidden main window where it was last time, paints it in the current Windows theme, and
/// makes sure it appears.
///
/// The window starts hidden (see `tauri.conf.json`). It is shown once the first themed frame is
/// drawn: when the page has loaded (`show_when_first_loaded`), and by the UI itself after drawing. If
/// neither happens, for example because the page failed to load, this shows it after a few
/// seconds so the app is never invisible.
///
/// # Errors
///
/// Returns an error when the window cannot be found, placed or painted.
pub fn prepare_main_window(
    app: &tauri::App,
    paths: &AppPaths,
    settings: &Settings,
) -> tauri::Result<()> {
    let theme = settings.appearance.theme;
    apply_advanced(app.handle(), &settings.advanced);
    let window = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WindowNotFound)?;

    // If the web engine's page process stops, the page is reloaded and the person is told.
    crate::webview::recover_from_failures(&window)?;
    crate::webview::apply_engine_settings(
        &window,
        settings.advanced.hardware_acceleration,
        settings.appearance.smooth_scrolling,
    )?;

    window.set_theme(native_theme(theme))?;
    let (r, g, b, a) = startup_background(starts_dark(theme, window.theme()? == Theme::Dark));
    window.set_background_color(Some(Color(r, g, b, a)))?;

    let state_file = paths.window_state_file();
    let placement = window_state::restore_window(app.handle(), &window, &state_file)?;
    window_state::remember_window(&window, placement, &state_file);
    window_state::keep_smallest_size(&window);
    close_even_if_the_page_does_not(&window);

    std::thread::spawn(move || {
        std::thread::sleep(SHOW_FALLBACK);
        // Showing a window that is already visible does nothing.
        let _ = window.show();
    });
    Ok(())
}

/// How long the page has to close the window once it was asked to, before Rust closes it.
const PAGE_CLOSING: Duration = Duration::from_secs(5);

/// The page holds a close until the panel widths still waiting are saved, then closes the window
/// itself (#326). A page that hangs would keep it open: Rust closes it after a while anyway.
fn close_even_if_the_page_does_not(window: &tauri::WebviewWindow) {
    let watched = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { .. } = event {
            let window = watched.clone();
            std::thread::spawn(move || {
                std::thread::sleep(PAGE_CLOSING);
                // A window that is already gone cannot be closed again.
                let _ = window.destroy();
            });
        }
    });
}

/// Brings the main window to the front, for when the app is launched a second time.
pub fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_starts_in_the_chosen_theme_or_in_windows_when_it_follows_windows() {
        assert!(starts_dark(ThemeSetting::Dark, false));
        assert!(!starts_dark(ThemeSetting::Light, true));
        assert!(starts_dark(ThemeSetting::System, true));
        assert!(!starts_dark(ThemeSetting::System, false));
    }

    #[test]
    fn the_first_frame_script_hands_the_page_the_settings_and_windows_preferences() {
        let mut settings = Settings::default();
        settings.appearance.theme = ThemeSetting::Dark;
        let preferences = SystemPreferences {
            text_scale_percent: 150,
            locale: "el-GR".to_owned(),
            number_locale: "de-DE".to_owned(),
        };

        let script = first_frame_script(&settings, &preferences).expect("a script");

        let json = script
            .strip_prefix(&format!("window.{FIRST_FRAME_GLOBAL} = "))
            .and_then(|rest| rest.strip_suffix(';'))
            .expect("an assignment to the global the page reads");
        let handed: serde_json::Value = serde_json::from_str(json).expect("JSON");
        // The same as the commands return, so the page can use either.
        assert_eq!(
            handed["settings"],
            serde_json::to_value(&settings).expect("settings")
        );
        assert_eq!(
            handed["systemPreferences"],
            serde_json::to_value(&preferences).expect("preferences")
        );
    }

    #[test]
    fn the_window_is_shown_when_the_page_has_first_loaded_and_never_again() {
        let first_load = FirstLoad::default();

        assert!(!first_load.should_show(PageLoadEvent::Started));
        assert!(first_load.should_show(PageLoadEvent::Finished));
        // A reload, after the page's web engine process stopped, leaves the window as it is.
        assert!(!first_load.should_show(PageLoadEvent::Started));
        assert!(!first_load.should_show(PageLoadEvent::Finished));
    }

    #[test]
    fn the_window_itself_follows_windows_only_when_the_setting_does() {
        assert_eq!(native_theme(ThemeSetting::System), None);
        assert_eq!(native_theme(ThemeSetting::Light), Some(Theme::Light));
        assert_eq!(native_theme(ThemeSetting::Dark), Some(Theme::Dark));
    }
}
