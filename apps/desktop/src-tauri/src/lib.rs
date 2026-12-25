//! The Arden Code desktop app.

mod agents;
#[cfg(target_os = "linux")]
mod app_id;
mod catalog;
mod changes;
mod claude_code;
mod commands;
mod diagnostics;
mod git_clis;
mod keep_awake;
mod launch;
mod navigation;
mod notifications;
mod platform;
mod plugins;
mod restart;
mod restarter;
mod saves;
mod sessions;
mod settings;
mod single_instance;
mod snap_layouts;
mod updates;
mod webview;
mod window;
mod window_state;

pub use platform::PLATFORM_GLOBAL;
pub use window::{FIRST_FRAME_GLOBAL, startup_background};

use std::path::{Path, PathBuf};
use std::sync::Arc;

use arden_agents::claude::plugins::ClaudePlugins;
use arden_agents::demo::DemoDriver;
use arden_agents::driver::Agents;
use arden_agents::playground;
use arden_agents::store::SessionStore;
use arden_core::error::ErrorCode;
use arden_core::paths::{AppPaths, DATA_DIR_VARIABLE, data_dir_override};
use arden_core::profile::ProfileLock;
use arden_diagnostics::logging::UiLevel;
use arden_diagnostics::redact::Redactor;
use arden_diagnostics::{crash, logging};
use arden_process::supervisor::Supervisor;
use arden_settings::service::SettingsService;
use arden_settings::settings::{LogLevel, OnStartup, Settings};
use platform::preferences;
use specta_typescript::Typescript;
use tauri::Manager;
use tauri_specta::Event;
use tauri_specta::{Builder, ErrorHandlingMode, collect_commands, collect_events};

/// Hands every command a release build has, the one list of them, to the macro `$then`, followed by
/// `$extra`.
macro_rules! release_commands {
    ($then:ident ! [ $($extra:tt)* ]) => {
        $then![
            commands::app_info,
            commands::show_system_menu,
            snap_layouts::set_maximize_button,
            diagnostics::log_from_ui,
            diagnostics::open_logs_folder,
            diagnostics::redact_text,
            settings::get_settings,
            settings::change_setting,
            settings::reset_setting,
            settings::assign_shortcut,
            settings::remove_shortcut,
            settings::reset_shortcuts,
            settings::take_settings_notice,
            settings::get_system_preferences,
            commands::get_system_info,
            settings::open_settings_file,
            commands::open_project_page,
            commands::open_link,
            updates::get_update_status,
            updates::check_for_updates,
            updates::restart_to_update,
            commands::send_test_notification,
            diagnostics::open_bug_report,
            diagnostics::read_logs,
            diagnostics::export_diagnostics,
            diagnostics::pending_crashes,
            diagnostics::acknowledge_crashes,
            diagnostics::take_web_engine_notice,
            settings::export_settings,
            settings::import_settings,
            settings::reset_settings,
            commands::reset_app,
            commands::take_reset_notice,
            commands::restart_app,
            sessions::list_sessions,
            sessions::take_sessions_notice,
            sessions::remember_open_session,
            sessions::rename_session,
            sessions::set_session_pinned,
            sessions::set_session_archived,
            sessions::undo_archive_session,
            sessions::delete_session,
            sessions::create_session,
            sessions::create_linked_session,
            sessions::copy_session,
            sessions::get_session,
            sessions::earlier_turns,
            sessions::save_unreadable_turn,
            sessions::send_message,
            sessions::stop_reply,
            sessions::ask_side_question,
            sessions::stop_side_question,
            sessions::restart_agent,
            sessions::background_work,
            sessions::live_background_tasks,
            sessions::stop_background_task,
            sessions::resolve_folder,
            sessions::add_folder,
            sessions::move_to_folder,
            sessions::remove_folder,
            sessions::added_folders,
            sessions::trust_project,
            sessions::remove_project,
            sessions::answer_approval,
            sessions::answer_questions,
            sessions::answer_plan,
            sessions::take_pending_open,
            sessions::set_session_agent,
            sessions::set_session_model,
            sessions::set_session_effort,
            sessions::set_session_permission_mode,
            sessions::set_session_project,
            sessions::pick_folder,
            sessions::new_session,
            sessions::claude_catalog,
            sessions::find_files,
            sessions::preview_rewind,
            sessions::rewind_session,
            changes::project_changes,
            agents::detect_agents,
            git_clis::detect_git_clis,
            agents::usage_limits,
            agents::refresh_usage_limits,
            plugins::installed_plugins,
            plugins::plugin_catalog,
            plugins::install_plugin,
            plugins::change_plugin,
            plugins::marketplaces,
            plugins::add_marketplace,
            plugins::change_marketplace,
            claude_code::memory_files,
            claude_code::open_memory_file,
            claude_code::open_auto_memory_folder,
            claude_code::claude_hooks,
            claude_code::open_claude_settings_file,
            claude_code::claude_permission_rules,
            claude_code::add_claude_permission_rule,
            claude_code::remove_claude_permission_rule,
            claude_code::claude_skills,
            claude_code::set_claude_skill_state,
            $($extra)*
        ]
    };
}

/// Every command the UI can call. A debug build also has the ones that make test data and
/// failures on purpose, and only those.
#[cfg(debug_assertions)]
fn ui_commands() -> tauri_specta::Commands<tauri::Wry> {
    release_commands!(collect_commands![
        sessions::debug_fill_session,
        agents::debug_spawn_sleeper,
        diagnostics::debug_fail,
        diagnostics::debug_panic,
    ])
}

/// Every command the UI can call.
#[cfg(not(debug_assertions))]
fn ui_commands() -> tauri_specta::Commands<tauri::Wry> {
    release_commands!(collect_commands![])
}

/// The names of the commands a release build has, for a test that checks them against the
/// bindings (`tests/contract.rs`).
#[doc(hidden)]
#[must_use]
pub fn release_command_names() -> Vec<&'static str> {
    macro_rules! names {
        ($($module:ident :: $name:ident),* $(,)?) => {
            vec![$(stringify!($name)),*]
        };
    }
    release_commands!(names![])
}

/// The typed contract between Rust and the UI.
fn specta_builder() -> Builder<tauri::Wry> {
    // A failed command makes the UI's promise reject with its `AppError`, instead of returning a
    // result object.
    let builder = Builder::<tauri::Wry>::new()
        .error_handling(ErrorHandlingMode::Throw)
        // One shape per type, the one Rust sends, instead of separate "serialize" and "deserialize"
        // versions for types whose fields have defaults.
        .disable_serde_phases()
        // The most characters a session's name can have, which the UI counts as the store does.
        .constant("NAME_LENGTH", arden_agents::store::NAME_LENGTH)
        // How many turns of a session the page is sent at a time (ADR 0101).
        .constant("TURN_PAGE", sessions::TURN_PAGE);

    builder.commands(ui_commands()).events(collect_events![
        settings::SettingsChanged,
        settings::SystemPreferencesChanged,
        snap_layouts::MaximizeButtonChanged,
        updates::UpdateStatusChanged,
        sessions::SessionRequested,
        sessions::ReplyNotSaved,
        agents::AgentsDetected,
        agents::UsageLimitsChanged,
        sessions::SessionChanged,
        sessions::SessionNamed,
        sessions::TurnStartedByItself,
        sessions::TurnChangedByItself,
        sessions::BackgroundWorkChanged
    ])
}

/// Writes the TypeScript bindings for every command to `path`.
///
/// # Errors
///
/// Returns an error when the bindings cannot be generated or written.
pub fn export_bindings(path: &Path) -> Result<(), specta_typescript::Error> {
    specta_builder().export(Typescript::default(), path)
}

/// The TypeScript module that holds the settings' defaults and the zoom's limits. Rust decides them;
/// the UI shows the defaults only where there is no Rust to ask, such as a plain browser during
/// development, and keeps the zoom inside the same limits Rust does.
///
/// # Panics
///
/// Never in practice: the defaults are plain data that always serialize.
#[must_use]
pub fn defaults_module() -> String {
    let defaults = serde_json::to_string_pretty(&arden_settings::settings::Settings::default())
        .expect("the defaults are JSON");
    let (min, max) = arden_settings::settings::ZOOM_RANGE;
    let shortcuts: Vec<String> = arden_settings::shortcuts::DEFAULT_SHORTCUTS
        .iter()
        .map(|(command, defaults)| {
            let defaults = serde_json::to_string(defaults).expect("shortcuts are JSON");
            format!(
                "  {}: {defaults},",
                serde_json::to_string(command).expect("ids are JSON")
            )
        })
        .collect();
    let shortcuts = shortcuts.join("\n");
    format!(
        "// Generated by `pnpm bindings` from the defaults in arden-settings. Do not edit.\nimport type {{ Settings }} from \"./bindings\";\n\nexport const defaultSettings: Settings = {defaults};\n\n/** The zoom limits, in percent, that Rust keeps the setting inside. */\nexport const zoomRange = {{ min: {min}, max: {max} }} as const;\n\n/** Every command and its default shortcuts, from arden-settings (ADR 0102). */\nexport const defaultShortcuts = {{\n{shortcuts}\n}} as const;\n"
    )
}

/// Writes [`defaults_module`] to `path`.
///
/// # Errors
///
/// Returns an error when the file cannot be written.
pub fn export_defaults(path: &Path) -> std::io::Result<()> {
    std::fs::write(path, defaults_module())
}

/// The folder `ARDEN_CODE_DATA_DIR` moves the app's files into, if it does: a relative one is in
/// the program's folder, whatever folder the app was started from.
fn data_dir() -> Option<PathBuf> {
    let program = std::env::current_exe().ok();
    data_dir_override(
        std::env::var_os(DATA_DIR_VARIABLE),
        program.as_deref().and_then(Path::parent),
    )
}

/// Where the app keeps its files: the platform's data folders, unless `ARDEN_CODE_DATA_DIR` points
/// elsewhere.
fn resolve_paths(app: &tauri::App) -> tauri::Result<AppPaths> {
    let data_dir = data_dir();
    Ok(AppPaths::resolve(
        data_dir.as_deref(),
        &app.path().config_dir()?,
        &app.path().local_data_dir()?,
    ))
}

/// Starts logging and crash reporting, and returns the redactor that removes private details from
/// anything the user might share. Neither is worth stopping the app for if it fails.
fn start_diagnostics(app: &tauri::App, paths: &AppPaths, level: UiLevel) -> Redactor {
    let home = app.path().home_dir().ok();
    let user_folder = std::env::var("USERPROFILE").ok();
    let profile_folders: Vec<&str> = home
        .as_deref()
        .and_then(Path::to_str)
        .into_iter()
        .chain(user_folder.as_deref())
        .collect();

    let redactor = Redactor::new(&profile_folders);
    crash::install_panic_hook(
        &paths.crashes_dir(),
        env!("CARGO_PKG_VERSION"),
        redactor.clone(),
    );
    if let Err(error) = logging::init(&paths.logs_dir(), &profile_folders, level) {
        eprintln!("Arden Code could not start logging: {error}");
    } else {
        tracing::info!(version = env!("CARGO_PKG_VERSION"), "Arden Code started");
    }
    redactor
}

/// The variable that sets the port of the web engine's debugging endpoint. Debug builds only, and
/// the release build the release tests make with the `debug-endpoint` feature, which never ships
/// (ADR 0102). Windows only: WebKitGTK has no such endpoint (ADR 0063).
#[cfg(all(windows, any(debug_assertions, feature = "debug-endpoint")))]
const DEBUG_PORT_VARIABLE: &str = "ARDEN_CODE_DEBUG_PORT";

/// The arguments `WebView2` starts with: the ones Tauri gives every window, the choices about
/// hardware acceleration and smooth scrolling, and in a debug build the port of its debugging
/// endpoint. WebKitGTK takes no arguments; the same choices are its settings (`webview`).
#[must_use]
#[cfg_attr(not(windows), allow(dead_code))]
fn browser_arguments(settings: &Settings, debug_port: Option<&str>) -> String {
    let mut arguments =
        String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    arguments.push_str(if settings.appearance.smooth_scrolling {
        " --enable-smooth-scrolling"
    } else {
        " --disable-smooth-scrolling"
    });
    if !settings.advanced.hardware_acceleration {
        arguments.push_str(" --disable-gpu");
    }
    if let Some(port) = debug_port {
        arguments.push_str(" --remote-debugging-port=");
        arguments.push_str(port);
    }
    arguments
}

/// Makes the main window from its configuration. It is made here, and not by Tauri, so that the
/// web engine's arguments are given in the way that works everywhere (an environment variable for
/// the engine is ignored by some machines, such as a CI runner), so that the page is handed what
/// its first frame needs, and so that the engine keeps its files in the app's `local` folder even
/// when `ARDEN_CODE_DATA_DIR` moves it: a reset wipes them with the rest.
fn create_main_window(
    app: &tauri::App,
    paths: &AppPaths,
    settings: &Settings,
) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or(tauri::Error::WindowNotFound)?;
    let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), config)?
        .data_directory(paths.local.clone())
        .initialization_script(platform::platform_script());
    #[cfg(windows)]
    {
        #[cfg(any(debug_assertions, feature = "debug-endpoint"))]
        let debug_port = std::env::var(DEBUG_PORT_VARIABLE).ok();
        #[cfg(not(any(debug_assertions, feature = "debug-endpoint")))]
        let debug_port: Option<String> = None;
        let arguments = browser_arguments(settings, debug_port.as_deref());
        tracing::info!(%arguments, "the web engine's arguments");
        builder = builder.additional_browser_args(&arguments);
    }
    let system_preferences = preferences::read().into();
    if let Some(script) = window::first_frame_script(settings, &system_preferences) {
        builder = builder
            .initialization_script(script)
            .on_page_load(window::show_when_first_loaded());
    }
    builder.build()?;
    Ok(())
}

/// Makes the Playground folder on the first launch, and opens the sessions kept in the sessions
/// file (ADR 0035), keeping what went wrong with it, if anything, for the page. The session that
/// was open last time waits for the page, when the person asked for it to be restored. Each
/// session's work goes to its agent in `agents`.
fn manage_sessions(app: &tauri::App, paths: &AppPaths, on_startup: OnStartup, agents: &Agents) {
    let folder = paths.playground_dir();
    let playground = playground::ensure(&folder).unwrap_or_else(|error| {
        tracing::error!(%error, "could not create the Playground folder");
        playground::describe(&folder)
    });
    let opened = SessionStore::open(&paths.sessions_file(), &playground, agents);
    app.manage(sessions::SessionsNotice::after(opened.problem.as_ref()));
    // A start that replaces one asked to start again opens the session that was open, whatever the
    // setting: the person did not leave it.
    let on_startup = if restart::replaces_another() {
        OnStartup::Restore
    } else {
        on_startup
    };
    app.manage(sessions::PendingOpen::at_start(on_startup, &opened.store));
    let store: sessions::Sessions = Arc::new(opened.store);
    sessions::report_events_to(app.handle(), &store);
    sessions::follow_bypass_setting(&app.state::<SettingsService>(), &store);
    keep_awake::follow(app.handle(), &store);
    app.manage(store);
    app.manage(sessions::Files::default());
}

/// Makes the supervisor that keeps the agent programs in a job with the app, when the system lets
/// it.
fn make_supervisor(paths: &AppPaths) -> Option<Arc<Supervisor>> {
    match Supervisor::new(paths.logs_dir().join("agents")) {
        Ok(supervisor) => Some(Arc::new(supervisor)),
        Err(error) => {
            tracing::error!(%error, "could not make the job for agent programs");
            None
        }
    }
}

/// Keeps the supervisor and the Claude driver for what is not about one session, and has the
/// driver report the usage limits to the page.
fn manage_programs(app: &tauri::App, supervisor: Option<Arc<Supervisor>>, claude: agents::Claude) {
    claude.report_usage_to(app.handle(), &app.state::<SettingsService>());
    app.manage(claude);
    let playground = sessions::playground_folder(&app.state::<sessions::Sessions>());
    app.manage(plugins::Plugins(supervisor.as_ref().zip(playground).map(
        |(supervisor, playground)| {
            Arc::new(ClaudePlugins::new(Arc::clone(supervisor), &playground))
        },
    )));
    app.manage(changes::ProjectChanges(supervisor.as_ref().map(
        |supervisor| {
            Arc::new(arden_agents::changes::GitChanges::new(Arc::clone(
                supervisor,
            )))
        },
    )));
    app.manage(claude_code::Configuration(
        arden_agents::claude::configuration::ClaudeConfiguration::of_this_person().map(Arc::new),
    ));
    app.manage(agents::Programs(supervisor));
    app.manage(agents::Detections::default());
    agents::detect_after_start(app.handle());
    app.manage(git_clis::GitCliDetections::default());
    git_clis::detect_after_start(app.handle());
}

/// How often a debug build looks at the file that stands in for Windows' settings.
#[cfg(debug_assertions)]
const STAND_IN_INTERVAL: std::time::Duration = std::time::Duration::from_millis(1500);

/// The watch on the system's text size and regional format, kept for as long as the app runs.
enum PreferencesWatch {
    /// Windows says when one of them changes; nothing runs in between.
    #[cfg(windows)]
    Windows(#[allow(dead_code)] arden_windows::registry::KeyWatcher),
    /// GTK says when the text size changes, for as long as it runs; nothing runs in between.
    #[cfg(target_os = "linux")]
    Linux,
    /// A debug build that stands a file in for Windows looks at the file on a timer.
    #[cfg(debug_assertions)]
    StandIn(#[allow(dead_code)] preferences::Watcher),
    /// Windows could not be watched: changes are seen at the next start.
    Off,
}

/// Tells the UI when the person changes the text size or the regional format in the system.
fn watch_system_preferences(handle: tauri::AppHandle) -> PreferencesWatch {
    let tell = move |now: &preferences::SystemPreferences| {
        let _ = settings::SystemPreferencesChanged {
            preferences: now.clone().into(),
        }
        .emit(&handle);
    };
    #[cfg(debug_assertions)]
    if std::env::var_os("ARDEN_CODE_SYSTEM_PREFERENCES_FILE").is_some() {
        return PreferencesWatch::StandIn(preferences::Watcher::start(
            preferences::read(),
            STAND_IN_INTERVAL,
            preferences::read,
            tell,
        ));
    }
    match preferences::watch(preferences::read(), tell) {
        #[cfg(windows)]
        Ok(watcher) => PreferencesWatch::Windows(watcher),
        #[cfg(target_os = "linux")]
        Ok(()) => PreferencesWatch::Linux,
        Err(error) => {
            tracing::warn!(%error, "could not watch the system's text size and regional format");
            PreferencesWatch::Off
        }
    }
}

/// What the log level setting means to the logging.
const fn ui_level(level: LogLevel) -> UiLevel {
    match level {
        LogLevel::Error => UiLevel::Error,
        LogLevel::Warn => UiLevel::Warn,
        LogLevel::Info => UiLevel::Info,
        LogLevel::Debug => UiLevel::Debug,
    }
}

/// The folders of the app's files, worked out from Windows' environment. The window does not exist
/// yet when this is needed, so Tauri cannot be asked.
#[cfg(windows)]
fn early_paths() -> AppPaths {
    let folder =
        |name: &str| std::env::var_os(name).map_or_else(|| PathBuf::from("."), PathBuf::from);
    AppPaths::resolve(
        data_dir().as_deref(),
        &folder("APPDATA"),
        &folder("LOCALAPPDATA"),
    )
}

/// The folders of the app's files, worked out from the XDG base directories, as Tauri's path API
/// does on Linux (ADR 0059). The window does not exist yet when this is needed, so Tauri cannot be
/// asked.
#[cfg(not(windows))]
fn early_paths() -> AppPaths {
    use arden_core::paths::xdg_folder;

    let home = std::env::var_os("HOME").map(PathBuf::from);
    AppPaths::resolve(
        data_dir().as_deref(),
        &xdg_folder(
            std::env::var_os("XDG_CONFIG_HOME"),
            home.as_deref(),
            ".config",
        ),
        &xdg_folder(
            std::env::var_os("XDG_DATA_HOME"),
            home.as_deref(),
            ".local/share",
        ),
    )
}

/// Ends every agent program, with what each one started, as the app ends (ADR 0058).
fn end_programs(app: &tauri::AppHandle) {
    if let Some(programs) = app.try_state::<agents::Programs>()
        && let Some(supervisor) = &programs.0
    {
        supervisor.end_all();
    }
}

/// On Linux, a request to stop (`SIGTERM`, as at log out, `SIGINT` and `SIGHUP`) ends the app the
/// way closing the window does, so its programs end with it. By default those signals would end
/// the process at once.
#[cfg(target_os = "linux")]
fn stop_on_signals(app: &tauri::AppHandle) {
    use gtk::glib;

    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        let handle = app.clone();
        // The handler stays: once GLib has taken a signal it keeps it, and a source that ended
        // would leave a second request with nothing to answer it.
        glib::unix_signal_add_local(signal, move || {
            tracing::info!(signal, "Arden Code was asked to stop");
            handle.exit(0);
            glib::ControlFlow::Continue
        });
    }
}

/// The variable with which Tauri lets WebDriver drive the window on Linux, in any build.
#[cfg(all(target_os = "linux", not(debug_assertions)))]
const AUTOMATION_VARIABLE: &str = "TAURI_WEBVIEW_AUTOMATION";

/// Only a debug build can be driven by a test (ADR 0063), as only a debug build opens `WebView2`'s
/// debugging port on Windows. A release build forgets the variable before Tauri reads it.
#[cfg(all(target_os = "linux", not(debug_assertions)))]
fn refuse_automation() {
    if std::env::var_os(AUTOMATION_VARIABLE).is_some() {
        // SAFETY: this runs first in `main`, before the app has started any thread, so nothing can
        // read the environment while it changes.
        #[allow(unsafe_code)]
        unsafe {
            std::env::remove_var(AUTOMATION_VARIABLE);
        }
    }
}

/// When the app was started as the `arden-code` terminal command rather than as the window, does
/// what the command was asked and ends (ADR 0021). Only Linux starts the app this way.
#[cfg(target_os = "linux")]
fn answer_the_terminal_command() {
    use std::io::Write;

    let arguments: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if !arden_cli::is_terminal_request(&arguments) {
        return;
    }
    let working_dir = std::env::current_dir();
    let outcome = arden_cli::run_with(arguments, working_dir.as_deref(), arden_cli::app_path);
    if !outcome.stdout.is_empty() {
        let _ = writeln!(std::io::stdout(), "{}", outcome.stdout.trim_end());
    }
    if !outcome.stderr.is_empty() {
        let _ = writeln!(std::io::stderr(), "{}", outcome.stderr.trim_end());
    }
    std::process::exit(outcome.exit_code);
}

/// Opens the folder the arguments ask for, if any. One that cannot be opened is logged with why:
/// the person who asked from a terminal was told by the command already, when it could tell.
fn open_folder_asked_for(
    app: &tauri::AppHandle,
    arguments: &[std::ffi::OsString],
    working_dir: Option<&std::path::Path>,
) {
    match launch::folder_to_open(arguments, working_dir) {
        Ok(Some(folder)) => sessions::open_folder(app, &folder),
        Ok(None) => {}
        Err(not_opened) => tracing::warn!(
            reason = %not_opened,
            "a folder the app was asked to open was not opened"
        ),
    }
}

/// Ends the app at once, saying why, when it was started with an argument that is not Unicode text:
/// it cannot take one (`launch::not_unicode`), and the single-instance mechanism would stop on it.
fn refuse_arguments_that_are_not_text() {
    if let Some(argument) = launch::not_unicode(std::env::args_os().skip(1)) {
        eprintln!(
            "Arden Code cannot take an argument that is not Unicode text: {}",
            argument.to_string_lossy()
        );
        std::process::exit(2);
    }
}

/// How long a reset keeps trying a file that another program has open for a moment.
const RESET_PATIENCE: std::time::Duration = std::time::Duration::from_secs(3);

/// How long a start waits for the app's folders while another copy, one that is ending, holds them.
const FOLDERS_PATIENCE: std::time::Duration = std::time::Duration::from_secs(5);

/// What happened before the window was made, kept for the logs, which start later.
struct BeforeStart {
    /// When this start replaces another: whether that one, and all it started, ended in time, or
    /// why the platform could not say.
    previous_ended: Option<std::io::Result<bool>>,
    /// The app's folders, held by this start for as long as it runs, or why they could not be. A
    /// start that finds another holding them ends, and never gets here.
    lock: std::io::Result<ProfileLock>,
    /// Whether a reset that was asked for was done.
    reset: Result<bool, arden_core::reset::Unfinished>,
}

impl BeforeStart {
    fn log(&self) {
        match &self.previous_ended {
            Some(Ok(false)) => tracing::warn!("the start this one replaces had not ended in time"),
            Some(Err(error)) => tracing::warn!(
                %error,
                "could not tell whether the start this one replaces had ended"
            ),
            Some(Ok(true)) | None => {}
        }
        if let Err(error) = &self.lock {
            tracing::warn!(%error, "the app's folders could not be held");
        }
        match &self.reset {
            Ok(true) => tracing::info!("Arden Code reset itself"),
            Ok(false) => {}
            Err(unfinished) => tracing::error!(
                code = if unfinished.settings_kept {
                    ErrorCode::ResetUnfinished.as_str()
                } else {
                    ErrorCode::ResetUnfinishedSettingsRemoved.as_str()
                },
                error = %unfinished,
                settings_kept = unfinished.settings_kept,
                "Arden Code could not finish resetting itself; the next start tries again"
            ),
        }
    }
}

/// Takes hold of the app's folders, or ends this start, saying why: two copies that write the same
/// files would each undo what the other saved. `alone` says whether this is known to be the one
/// copy in the desktop session. Only then does it go on with folders that cannot be held at all,
/// such as on a disk that has no locks.
fn hold_the_folders_or_end(alone: bool) -> std::io::Result<ProfileLock> {
    let paths = early_paths();
    let folders = format!("{} and {}", paths.config.display(), paths.local.display());
    match ProfileLock::acquire_within(&paths, FOLDERS_PATIENCE) {
        Ok(Some(lock)) => return Ok(lock),
        Ok(None) => eprintln!(
            "Another copy of Arden Code is using its folders, {folders}, and did not end within {} \
             seconds. Close it, or end its process, and start Arden Code again.",
            FOLDERS_PATIENCE.as_secs()
        ),
        Err(error) if alone => return Err(error),
        Err(error) => eprintln!(
            "Arden Code could not hold its folders, {folders}, and cannot tell whether another \
             copy is using them: {error}"
        ),
    }
    std::process::exit(1)
}

/// What has to happen before the window is made, once this is the one copy of the app: taking hold
/// of the app's folders, and then a reset that was asked for. A second launch never gets here, so
/// it never resets the folders of the copy it hands over to.
fn prepare_before_window(
    previous_ended: Option<std::io::Result<bool>>,
    alone: bool,
) -> BeforeStart {
    let lock = hold_the_folders_or_end(alone);
    let reset = match &lock {
        Ok(lock) => arden_core::reset::apply_pending(lock, RESET_PATIENCE),
        Err(_) => Ok(false),
    };
    BeforeStart {
        previous_ended,
        lock,
        reset,
    }
}

/// Hands each command that reads or changes the sessions or the settings over to the saving worker
/// as it arrives, so it runs off the main thread in the order the page sent it (ADR 0101). Every
/// other command goes where Tauri runs it.
fn on_the_saving_worker(
    saves: &saves::Saves,
    handler: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    let saves = saves.clone();
    let handler = Arc::new(handler);
    move |invoke| {
        if !saves::ON_THE_WORKER.contains(&invoke.message.command()) {
            return handler(invoke);
        }
        let handler = Arc::clone(&handler);
        saves.hand_over(move || {
            handler(invoke);
        });
        true
    }
}

/// Starts the app. In a development build, this process becomes the restarter that runs it.
///
/// # Panics
///
/// Panics when the Tauri runtime fails to start.
pub fn run() {
    #[cfg(all(target_os = "linux", not(debug_assertions)))]
    refuse_automation();
    #[cfg(target_os = "linux")]
    answer_the_terminal_command();
    refuse_arguments_that_are_not_text();
    if restarter::wanted() {
        restarter::run();
    }
    let previous_ended = restart::wait_for_previous();
    // A second launch ends here, or on Windows as the first plugin starts, and brings the first
    // window forward.
    #[cfg(target_os = "linux")]
    let copy = single_instance::RunningCopy::claim_or_end();
    let tauri = tauri::Builder::default();
    #[cfg(windows)]
    let tauri = tauri.plugin(single_instance::plugin());
    let builder = specta_builder();
    let saves = saves::Saves::start();

    let app = tauri
        .plugin(navigation::guard())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .on_page_load(|_webview, payload| {
            tracing::info!(url = %payload.url(), event = ?payload.event(), "page load");
        })
        .invoke_handler(on_the_saving_worker(&saves, builder.invoke_handler()))
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            let alone = copy.is_known_to_be_alone();
            // The plugin ended this launch if another copy runs.
            #[cfg(windows)]
            let alone = true;
            let before_start = prepare_before_window(previous_ended, alone);
            builder.mount_events(app);
            app.manage(saves);
            let paths = resolve_paths(app)?;
            // Logging starts before the settings service, so the level is read from the file.
            let log_level = arden_settings::store::peek(&paths.config)
                .map_or(LogLevel::default(), |settings| settings.advanced.log_level);
            app.manage(start_diagnostics(app, &paths, ui_level(log_level)));
            before_start.log();
            app.manage(commands::ResetNotice::after(&before_start.reset));
            if let Ok(lock) = before_start.lock {
                app.manage(lock);
            }
            let settings = SettingsService::start(&paths.config);
            let handle = app.handle().clone();
            settings.subscribe(move |settings, notice| {
                window::apply_native_theme(&handle, settings.appearance.theme);
                window::apply_developer_mode(&handle, settings.advanced.developer_mode);
                #[cfg(target_os = "linux")]
                webview::apply_smooth_scrolling(&handle, settings.appearance.smooth_scrolling);
                logging::set_level(ui_level(settings.advanced.log_level));
                tracing::debug!("settings changed");
                let _ = settings::SettingsChanged {
                    settings: settings.clone(),
                    notice: notice.cloned(),
                }
                .emit(&handle);
            });
            let started_with = settings.get();
            #[cfg(target_os = "linux")]
            app_id::give_to_windows(app, &paths, data_dir().is_some());
            create_main_window(app, &paths, &started_with)?;
            window::prepare_main_window(app, &paths, &started_with)?;
            app.manage(snap_layouts::add_overlay(app));
            app.manage(settings);
            let supervisor = make_supervisor(&paths);
            let claude = agents::Claude::with(supervisor.as_ref());
            let agents = Agents {
                demo: Arc::new(DemoDriver::new()),
                claude: claude.0.clone(),
            };
            manage_sessions(app, &paths, started_with.general.on_startup, &agents);
            manage_programs(app, supervisor, claude);
            app.manage(updates::Updates::<updates::Pending>::default());
            app.manage(paths);
            app.manage(watch_system_preferences(app.handle().clone()));
            #[cfg(target_os = "linux")]
            stop_on_signals(app.handle());
            updates::start(app.handle().clone());
            // The terminal command starts the app with a folder to open.
            let arguments: Vec<std::ffi::OsString> = std::env::args_os().collect();
            open_folder_asked_for(
                app.handle(),
                &arguments,
                std::env::current_dir().ok().as_deref(),
            );
            #[cfg(target_os = "linux")]
            copy.receive(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to run Arden Code");
    let code = app.run_return(|app, event| {
        if let tauri::RunEvent::Exit = event {
            end_programs(app);
        }
    });
    restart::finish(code);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The settings with hardware acceleration and smooth scrolling as given.
    fn settings(hardware_acceleration: bool, smooth_scrolling: bool) -> Settings {
        let mut settings = Settings::default();
        settings.advanced.hardware_acceleration = hardware_acceleration;
        settings.appearance.smooth_scrolling = smooth_scrolling;
        settings
    }

    #[test]
    fn smooth_scrolling_is_explicit_even_when_windows_animations_are_off() {
        assert_eq!(
            browser_arguments(&Settings::default(), None),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-smooth-scrolling"
        );
    }

    #[test]
    fn turning_hardware_acceleration_off_adds_the_argument_that_does_it() {
        let arguments = browser_arguments(&settings(false, true), None);

        assert!(arguments.ends_with(" --disable-gpu"), "{arguments}");
        assert!(!browser_arguments(&settings(true, true), None).contains("--disable-gpu"));
    }

    #[test]
    fn turning_smooth_scrolling_off_adds_the_argument_that_does_it() {
        let arguments = browser_arguments(&settings(true, false), None);

        assert!(
            arguments.ends_with(" --disable-smooth-scrolling"),
            "{arguments}"
        );
        assert!(
            !browser_arguments(&settings(true, true), None).contains("--disable-smooth-scrolling")
        );
    }

    #[test]
    fn a_debug_port_is_added_after_the_others() {
        let arguments = browser_arguments(&settings(false, true), Some("9222"));

        assert!(
            arguments.ends_with(" --disable-gpu --remote-debugging-port=9222"),
            "{arguments}"
        );
    }
}
