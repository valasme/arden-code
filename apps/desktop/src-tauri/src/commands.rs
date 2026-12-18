//! Commands the UI can call that belong to no other area: the app and the system it runs on, its
//! window, links and pages. Each one returns a typed `AppError` on failure (ADR 0008).

use crate::{notifications, platform, restart};
use arden_core::AppInfo;
use arden_core::error::{AppError, ErrorCode};
use arden_core::links;
use arden_core::paths::AppPaths;
use arden_core::reset;
use arden_settings::service::SettingsService;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// The product name and version, for the window and the About page.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command so the contract stays uniform.
// Every command returns a `Result` (ADR 0008), even one that cannot fail yet.
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn app_info() -> Result<AppInfo, AppError> {
    Ok(arden_core::app_info())
}

/// What the About page shows besides the app's own version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    /// The platform as people name it: `Windows` or `Linux`.
    pub system_name: String,
    /// The system's version, such as `Windows 11 24H2 (build 26100.1234)` or
    /// `Ubuntu 24.04.5 LTS (Linux 6.8.0-45-generic)`.
    pub system: String,
    /// The web engine that draws the window: `WebView2` or `WebKitGTK`.
    pub web_engine_name: String,
    /// Its version.
    pub web_engine: String,
}

/// The system's and the web engine's names and versions.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Every command returns a `Result` (ADR 0008), even one that cannot fail yet.
#[allow(clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn get_system_info() -> Result<SystemInfo, AppError> {
    Ok(SystemInfo {
        system_name: platform::SYSTEM_NAME.to_owned(),
        system: platform::system_version(),
        web_engine_name: platform::WEB_ENGINE_NAME.to_owned(),
        web_engine: tauri::webview_version().unwrap_or_else(|_| "unknown".to_owned()),
    })
}

/// What is known about this build and this computer, as text for a bug report. It holds nothing
/// about the person.
pub(crate) fn system_info_text() -> String {
    let app = arden_core::app_info();
    format!(
        "{} {}\nBuild: {} ({})\n{}: {}\n{}: {}",
        app.name,
        app.version,
        app.commit,
        app.build_date,
        platform::SYSTEM_NAME,
        platform::system_version(),
        platform::WEB_ENGINE_NAME,
        tauri::webview_version().unwrap_or_else(|_| "unknown".to_owned()),
    )
}

/// A point of the page, in its own (logical) pixels from its top left corner.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Type)]
pub struct PagePoint {
    pub x: f64,
    pub y: f64,
}

/// Opens the window's system menu (Restore, Move, Size, Minimize, Maximize, Close): at a point of
/// the page, under the Window menu button or at the pointer, or where Windows puts it for
/// Alt+Space when no point is given.
///
/// The title bar is drawn by the UI, so Windows' own menu has to be asked for. On Linux the desktop
/// owns the window's menu, the page offers none, and this does nothing (ADR 0060).
///
/// # Errors
///
/// `ARD-WIN-001` when the window handle is missing or Windows refuses the request.
// Tauri hands commands their window by value; there is no way to ask for a reference. Every
// command returns a `Result` (ADR 0008), even where, as on Linux, it cannot fail.
#[allow(clippy::needless_pass_by_value)]
#[cfg_attr(not(windows), allow(clippy::unnecessary_wraps))]
#[tauri::command]
#[specta::specta]
pub fn show_system_menu(
    window: tauri::WebviewWindow,
    at: Option<PagePoint>,
) -> Result<(), AppError> {
    #[cfg(windows)]
    return show_windows_menu(&window, at);
    #[cfg(not(windows))]
    {
        let _ = (window, at);
        Ok(())
    }
}

/// Opens Windows' own window menu, as [`show_system_menu`] says.
#[cfg(windows)]
fn show_windows_menu(window: &tauri::WebviewWindow, at: Option<PagePoint>) -> Result<(), AppError> {
    let failed = |error: &dyn std::fmt::Display| {
        AppError::new(ErrorCode::WindowsSystemMenu).with_details(error.to_string())
    };
    let handle = window.hwnd().map_err(|error| failed(&error))?.0 as isize;
    let Some(at) = at else {
        return arden_windows::system_menu::show(handle).map_err(|error| failed(&error));
    };
    let scale = window.scale_factor().map_err(|error| failed(&error))?;
    let point = arden_windows::system_menu::client_point(at.x, at.y, scale);
    // The menu runs on the window's own thread and returns once it closes, so the command does not
    // wait for it: a failure from then on is only logged, as the page has moved on.
    window
        .run_on_main_thread(move || {
            if let Err(error) = arden_windows::system_menu::show_at(handle, point) {
                tracing::warn!(%error, "the window menu could not be opened");
            }
        })
        .map_err(|error| failed(&error))
}

/// The pages of the project that the app can open in the browser. Each one is a fixed address, so
/// nothing the UI is given can send the browser somewhere else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProjectPage {
    /// The release notes.
    Releases,
    /// The privacy statement.
    Privacy,
}

impl ProjectPage {
    /// The address of the page.
    #[must_use]
    pub const fn url(self) -> &'static str {
        match self {
            Self::Releases => concat!(env!("CARGO_PKG_REPOSITORY"), "/releases"),
            Self::Privacy => concat!(env!("CARGO_PKG_REPOSITORY"), "/blob/main/PRIVACY.md"),
        }
    }
}

/// Opens a page of the project in the default browser.
///
/// # Errors
///
/// `ARD-APP-001` when the system cannot open the browser.
// Tauri hands commands their app handle by value.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn open_project_page(app: AppHandle, page: ProjectPage) -> Result<(), AppError> {
    app.opener()
        .open_url(page.url(), None::<&str>)
        .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))
}

/// Shows a notification so the person can see how it looks, unless notifications are off. Says
/// whether one was shown.
///
/// # Errors
///
/// Returns `ARD-APP-005` when the system would not show it.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn send_test_notification(
    app: AppHandle,
    settings: State<'_, SettingsService>,
) -> Result<bool, AppError> {
    let enabled = settings.get().notifications.desktop;
    // The title is the product's name, which is not translated.
    let title = arden_core::APP_NAME;
    let body = &crate::catalog::text("native.notifications.test", &[]);
    #[cfg(debug_assertions)]
    let shown = match std::env::var_os(notifications::FILE_VARIABLE) {
        Some(file) => notifications::send(enabled, &notifications::File(file.into()), title, body),
        None => notifications::send(enabled, &notifications::Desktop(&app), title, body),
    };
    #[cfg(not(debug_assertions))]
    let shown = notifications::send(enabled, &notifications::Desktop(&app), title, body);
    shown.map_err(|error| AppError::new(ErrorCode::NotificationNotShown).with_details(error))
}

/// Opens a link from an agent's reply in the program the system uses for it. A web address opens
/// straight away; other kinds only when `confirmed` says the person agreed; some never (see
/// `arden_core::links`). The decision is made here, whatever the page asked for.
///
/// # Errors
///
/// Returns `ARD-APP-004` when the link is not allowed or cannot be opened.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn open_link(app: AppHandle, url: String, confirmed: bool) -> Result<(), AppError> {
    let url = url.trim();
    let allowed = match links::classify(url) {
        links::LinkKind::Open => true,
        links::LinkKind::Confirm => confirmed,
        links::LinkKind::Blocked => false,
    };
    if !allowed {
        tracing::warn!("a link was not opened because its kind is not allowed");
        return Err(AppError::new(ErrorCode::LinkNotOpened));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| AppError::new(ErrorCode::LinkNotOpened).with_details(error.to_string()))
}

/// The kinds of file the person is asked for.
#[derive(Clone, Copy)]
pub(crate) enum FileKind {
    SettingsToSave,
    SettingsToOpen,
    DiagnosticsToSave,
    TurnToSave,
}

/// What a dialog answered: the path chosen, or nothing when the person cancelled. A dialog that
/// failed, or answered with something that is not a path, is an error, never taken for a cancel.
fn dialog_answer<E: std::fmt::Display>(
    answer: Result<Option<tauri_plugin_dialog::FilePath>, E>,
) -> Result<Option<PathBuf>, AppError> {
    let failed = |details: String| {
        tracing::error!(%details, "the system's dialog failed");
        AppError::new(ErrorCode::Unexpected).with_details(details)
    };
    match answer {
        Ok(None) => Ok(None),
        Ok(Some(path)) => path
            .into_path()
            .map(Some)
            .map_err(|error| failed(format!("the dialog answered with no path: {error}"))),
        Err(error) => Err(failed(format!("the dialog could not be shown: {error}"))),
    }
}

/// Asks the person for a folder: the folder, or nothing when they cancel. A debug build can be told
/// the answer, so tests need no dialog.
///
/// # Errors
///
/// `ARD-APP-001` when the dialog failed.
pub(crate) async fn choose_folder(app: &AppHandle) -> Result<Option<PathBuf>, AppError> {
    #[cfg(debug_assertions)]
    if let Some(answer) = std::env::var_os("ARDEN_CODE_FOLDER_DIALOG_ANSWER") {
        return Ok(Some(PathBuf::from(answer)));
    }
    let app = app.clone();
    dialog_answer(
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
            .await,
    )
}

/// Asks the person for a file: the file, or nothing when they cancel. A debug build can be told the
/// answer, so tests need no dialog.
///
/// # Errors
///
/// `ARD-APP-001` when the dialog failed.
pub(crate) async fn choose_file(
    app: &AppHandle,
    kind: FileKind,
) -> Result<Option<PathBuf>, AppError> {
    #[cfg(debug_assertions)]
    if let Some(answer) = std::env::var_os("ARDEN_CODE_FILE_DIALOG_ANSWER") {
        return Ok(Some(PathBuf::from(answer)));
    }
    let app = app.clone();
    dialog_answer(
        tauri::async_runtime::spawn_blocking(move || {
            let dialog = app.dialog().file();
            match kind {
                FileKind::SettingsToSave => dialog
                    .add_filter(
                        crate::catalog::text("native.fileTypes.settings", &[]),
                        &["json"],
                    )
                    .set_file_name("arden-code-settings.json")
                    .blocking_save_file(),
                FileKind::SettingsToOpen => dialog
                    .add_filter(
                        crate::catalog::text("native.fileTypes.settings", &[]),
                        &["json"],
                    )
                    .blocking_pick_file(),
                FileKind::DiagnosticsToSave => dialog
                    .add_filter(
                        crate::catalog::text("native.fileTypes.diagnostics", &[]),
                        &["zip"],
                    )
                    .set_file_name("arden-code-diagnostics.zip")
                    .blocking_save_file(),
                FileKind::TurnToSave => dialog
                    .add_filter(
                        crate::catalog::text("native.fileTypes.turn", &[]),
                        &["json"],
                    )
                    .set_file_name("arden-code-turn.json")
                    .blocking_save_file(),
            }
        })
        .await,
    )
}

/// Wipes the settings, sessions, logs, crash reports and caches, and starts the app again. The
/// wiping is done by the new start, once this one and its web engine have ended: the sessions, logs
/// and caches are in use until then.
///
/// # Errors
///
/// `ARD-APP-003` when the request cannot be written, or a folder is not the app's own.
// Tauri hands commands their app handle and state by value.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn reset_app(app: AppHandle, paths: State<'_, AppPaths>) -> Result<(), AppError> {
    // A reset asked for is done by the next start, so none is asked for when none can follow.
    restart::check().map_err(not_restarted)?;
    reset::request(&paths)?;
    restart::request(&app).map_err(not_restarted)
}

/// The error for a start that could not be started again: the app goes on running.
#[allow(clippy::needless_pass_by_value)] // It is handed over by `map_err`.
fn not_restarted(error: std::io::Error) -> AppError {
    tracing::error!(%error, "could not start Arden Code again");
    AppError::new(ErrorCode::Unexpected).with_details(error.to_string())
}

/// A reset that could not finish at this start, for the page to tell the person about once.
#[derive(Debug, Default)]
pub struct ResetNotice(Mutex<Option<AppError>>);

impl ResetNotice {
    /// The notice for the outcome of a reset that was asked for: one only when it could not finish.
    pub fn after(reset: &Result<bool, reset::Unfinished>) -> Self {
        Self(Mutex::new(reset.as_ref().err().map(|unfinished| {
            let code = if unfinished.settings_kept {
                ErrorCode::ResetUnfinished
            } else {
                ErrorCode::ResetUnfinishedSettingsRemoved
            };
            AppError::new(code).with_details(unfinished.to_string())
        })))
    }
}

/// Says, once, that the reset the person asked for could not finish at this start.
///
/// # Errors
///
/// Never fails today; it returns a `Result` like every command.
// Tauri hands commands their state by value; every command returns a `Result` (ADR 0008).
#[allow(clippy::needless_pass_by_value, clippy::unnecessary_wraps)]
#[tauri::command]
#[specta::specta]
pub fn take_reset_notice(notice: State<'_, ResetNotice>) -> Result<Option<AppError>, AppError> {
    Ok(notice
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take())
}

/// Starts the app again, for a setting that needs it.
///
/// # Errors
///
/// `ARD-APP-001` when this program could not be started again, such as when it was removed while
/// it ran: the app goes on running.
// Tauri hands commands their app handle by value.
#[allow(clippy::needless_pass_by_value)]
#[tauri::command]
#[specta::specta]
pub fn restart_app(app: AppHandle) -> Result<(), AppError> {
    restart::request(&app).map_err(not_restarted)
}

#[cfg(test)]
mod tests {
    use tauri_plugin_dialog::FilePath;

    use super::*;

    #[test]
    fn a_dialog_answer_is_the_path_chosen_or_nothing_when_cancelled() {
        let chosen = dialog_answer::<String>(Ok(Some(FilePath::Path(PathBuf::from("/home/ada")))));
        assert_eq!(chosen.expect("an answer"), Some(PathBuf::from("/home/ada")));

        let cancelled = dialog_answer::<String>(Ok(None));
        assert_eq!(cancelled.expect("an answer"), None);
    }

    #[test]
    fn a_dialog_that_failed_is_an_error_not_a_cancel() {
        let failed = dialog_answer(Err("the dialog's thread stopped"));
        assert_eq!(failed.expect_err("a failure").code, ErrorCode::Unexpected);

        let url = "https://example.com/file".parse().expect("a url");
        let not_a_path = dialog_answer::<String>(Ok(Some(FilePath::Url(url))));
        assert_eq!(
            not_a_path.expect_err("a failure").code,
            ErrorCode::Unexpected
        );
    }

    #[test]
    fn every_project_page_is_on_the_projects_own_github_page() {
        for page in [ProjectPage::Releases, ProjectPage::Privacy] {
            assert!(
                page.url()
                    .starts_with("https://github.com/valasme/arden-code/"),
                "{}",
                page.url()
            );
        }
    }
}
