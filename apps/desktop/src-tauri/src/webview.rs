//! Settings of the web engine that make the window behave like an app and not like a browser.
//!
//! `WebView2`, on Windows: no reload, print, find or zoom keys, no browser context menu, no
//! autofill. WebKitGTK, on Linux, has none of those keys or autofill when it is built into an app,
//! so only its context menu and its developer tools follow developer mode there.
//!
//! Release builds only. A debug build keeps the browser's shortcuts and menu, which developers use.
//! The code is built in both, so that it is checked and linted every time.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[cfg(any(windows, target_os = "linux"))]
use tauri::Manager;
use tauri::WebviewWindow;

/// Whether developer mode is on. The key handler and the context menu handler read it each time.
static DEVELOPER_MODE: AtomicBool = AtomicBool::new(false);
/// Set when the web engine failed and the page was reloaded; the page asks for it once.
static FAILED: AtomicBool = AtomicBool::new(false);
/// Whether the key and context menu handlers have been added to the web engine (on Linux, the
/// context menu's alone). They are added once.
static KEYS_CAUGHT: AtomicBool = AtomicBool::new(false);
/// Whether the context menu handler was added on Windows, so the engine's own menu may be left on:
/// the handler hides it outside developer mode.
#[cfg(windows)]
static MENU_CAUGHT: AtomicBool = AtomicBool::new(false);

/// Virtual key codes of the keys in [`is_browser_shortcut`].
#[cfg_attr(not(windows), allow(dead_code))]
mod key {
    pub const F3: u32 = 0x72;
    pub const F5: u32 = 0x74;
    pub const F7: u32 = 0x76;
    pub const F12: u32 = 0x7B;
    pub const C: u32 = 0x43;
    pub const F: u32 = 0x46;
    pub const G: u32 = 0x47;
    pub const H: u32 = 0x48;
    pub const I: u32 = 0x49;
    pub const J: u32 = 0x4A;
    pub const O: u32 = 0x4F;
    pub const P: u32 = 0x50;
    pub const R: u32 = 0x52;
    pub const S: u32 = 0x53;
    pub const U: u32 = 0x55;
}

/// Whether a key press is one of the shortcuts a browser has for its own features: reload, find,
/// print, save, view source, downloads, history and the developer tools. The browser is kept from
/// acting on them, but the page still gets them, so any of them can be bound to a command in
/// Settings → Keyboard (ADR 0102).
///
/// Keys the app uses itself (Ctrl+K, Ctrl+B, Ctrl+J, Ctrl+L, zoom, F6, F11 ...) are not in this
/// list, and neither are the keys that edit text (Ctrl+A, C, V, X, Z, Y).
#[must_use]
#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_browser_shortcut(key: u32, ctrl: bool, shift: bool, alt: bool) -> bool {
    match (ctrl, shift, alt) {
        // Reload, find next, caret browsing and the developer tools, alone.
        (false, false, false) => matches!(key, key::F3 | key::F5 | key::F7 | key::F12),
        // Hard reload, find, print, save, view source, open a file, history.
        (true, false, false) => matches!(
            key,
            key::F5
                | key::F3
                | key::R
                | key::F
                | key::G
                | key::P
                | key::S
                | key::U
                | key::O
                | key::H
        ),
        // Hard reload, the developer tools, find previous.
        (true, true, false) => matches!(
            key,
            key::R | key::G | key::I | key::J | key::C | key::F5 | key::F3 | key::P | key::S
        ),
        _ => false,
    }
}

/// What the app does with a key press before the web engine acts on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
enum KeyAction {
    /// Not a browser shortcut: the engine and the page get it as they would.
    Leave,
    /// The browser does not act on it; the page still gets it.
    KeepFromBrowser,
    /// Developer mode: the browser acts on it (reload, find ...), even while the engine still has
    /// its shortcuts off from before developer mode was turned on (#376).
    GiveToBrowser,
    /// Developer mode: the app opens the developer tools.
    OpenDeveloperTools,
}

/// Whether a key press opens a browser's developer tools: F12, or Ctrl+Shift+I, J or C.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_developer_tools_key(key: u32, ctrl: bool, shift: bool, alt: bool) -> bool {
    match (ctrl, shift, alt) {
        (false, false, false) => key == key::F12,
        (true, true, false) => matches!(key, key::I | key::J | key::C),
        _ => false,
    }
}

/// What a key press does, given developer mode.
#[cfg_attr(not(windows), allow(dead_code))]
// The key and its modifiers, as `is_browser_shortcut` takes them, and developer mode.
#[allow(clippy::fn_params_excessive_bools)]
fn key_action(key: u32, ctrl: bool, shift: bool, alt: bool, developer_mode: bool) -> KeyAction {
    if developer_mode && is_developer_tools_key(key, ctrl, shift, alt) {
        KeyAction::OpenDeveloperTools
    } else if is_browser_shortcut(key, ctrl, shift, alt) {
        if developer_mode {
            KeyAction::GiveToBrowser
        } else {
            KeyAction::KeepFromBrowser
        }
    } else {
        KeyAction::Leave
    }
}

/// What the app does with the web engine's own context menu (Back, Reload, Inspect ...).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
enum MenuAction {
    /// Not in developer mode: no menu. The page draws its own.
    Hide,
    /// Developer mode: the engine's menu, as it is.
    Show,
    /// Developer mode, with an Inspect item added that opens the developer tools: the engine
    /// leaves its own out while its developer tools are still off from before (#376).
    ShowWithInspect,
}

/// Whether an item of the engine's menu, by its name, is the engine's own Inspect. The name is the
/// English label in lower camel case: "inspect", or "inspectElement" in some versions.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_inspect_item(name: &str) -> bool {
    name.starts_with("inspect")
}

/// What the web engine's context menu does, given developer mode and whether the menu the engine
/// made has Inspect.
#[cfg_attr(not(windows), allow(dead_code))]
fn menu_action(developer_mode: bool, has_inspect: bool) -> MenuAction {
    match (developer_mode, has_inspect) {
        (false, _) => MenuAction::Hide,
        (true, true) => MenuAction::Show,
        (true, false) => MenuAction::ShowWithInspect,
    }
}

/// How many times the page is reloaded after the web engine fails within [`RELOAD_WINDOW`]. One
/// more failure in that time stops the reloading, and the person is asked what to do.
const RELOADS: usize = 3;
const RELOAD_WINDOW: Duration = Duration::from_mins(1);
/// When the page was last reloaded after a failure.
static RELOADED: Mutex<Vec<Instant>> = Mutex::new(Vec::new());

/// Whether the page may be reloaded once more after a failure at `now`, and notes it if so.
fn may_reload(reloaded: &mut Vec<Instant>, now: Instant) -> bool {
    reloaded.retain(|at| now.saturating_duration_since(*at) < RELOAD_WINDOW);
    if reloaded.len() >= RELOADS {
        return false;
    }
    reloaded.push(now);
    true
}

/// After the web engine failed: says whether to reload the page, and when not, because it keeps
/// failing, asks the person to restart or close Arden Code instead of reloading for ever.
/// Starts the app again after its window failed for good. When it cannot be started again, nothing
/// is left to draw in: the app ends, saying it failed.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn restart_or_end(app: &tauri::AppHandle) {
    if let Err(error) = crate::restart::request(app) {
        tracing::error!(%error, "could not start Arden Code again");
        app.exit(1);
    }
}

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn reload_after_failure(app: &tauri::AppHandle) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    let reload = RELOADED.lock().map_or(true, |mut reloaded| {
        may_reload(&mut reloaded, Instant::now())
    });
    if reload {
        FAILED.store(true, Ordering::Relaxed);
        return true;
    }
    tracing::error!(
        reloads = RELOADS,
        "the web engine keeps failing; the page is not reloaded again"
    );
    let app = app.clone();
    app.dialog()
        .message(crate::catalog::text("native.webEngineFailed.message", &[]))
        // The product's name, which is not translated.
        .title(arden_core::APP_NAME)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(
            crate::catalog::text("native.webEngineFailed.restart", &[]),
            crate::catalog::text("native.webEngineFailed.close", &[]),
        ))
        .show({
            let app = app.clone();
            move |restart| {
                if restart {
                    restart_or_end(&app);
                } else {
                    app.exit(0);
                }
            }
        });
    false
}

/// Whether the web engine failed since the last time this was asked, once.
pub fn take_failure() -> bool {
    FAILED.swap(false, Ordering::Relaxed)
}

/// Turns off the browser features that do not belong in an app window (plan sections 6.9 and 12),
/// or, in developer mode, turns them back on: the developer tools, the browser's own menu and its
/// shortcuts. It can be called again whenever developer mode changes.
///
/// # Errors
///
/// Returns an error when the window's web engine cannot be reached.
#[cfg(windows)]
#[cfg_attr(debug_assertions, allow(dead_code))]
pub fn harden(window: &WebviewWindow, developer_mode: bool) -> tauri::Result<()> {
    DEVELOPER_MODE.store(developer_mode, Ordering::Relaxed);
    window.with_webview(move |webview| match apply(&webview, developer_mode) {
        Ok(()) => tracing::info!(
            developer_mode,
            "set up the browser features of the web engine"
        ),
        Err(error) => {
            tracing::warn!(%error, "could not set up the browser features of the web engine");
        }
    })
}

/// Turns WebKitGTK's developer tools and its own context menu (Reload, Inspect Element ...) on in
/// developer mode and off otherwise. It can be called again whenever developer mode changes.
///
/// # Errors
///
/// Returns an error when the window's web engine cannot be reached.
#[cfg(target_os = "linux")]
#[cfg_attr(debug_assertions, allow(dead_code))]
pub fn harden(window: &WebviewWindow, developer_mode: bool) -> tauri::Result<()> {
    use webkit2gtk::{SettingsExt, WebViewExt};

    DEVELOPER_MODE.store(developer_mode, Ordering::Relaxed);
    window.with_webview(move |webview| {
        let view = webview.inner();
        if let Some(settings) = view.settings() {
            settings.set_enable_developer_extras(developer_mode);
        }
        if !KEYS_CAUGHT.swap(true, Ordering::Relaxed) {
            // Returning true says the menu was handled, so WebKitGTK shows none of its own. The
            // page's own menus are drawn by the page.
            view.connect_context_menu(|_, _, _, _| !DEVELOPER_MODE.load(Ordering::Relaxed));
        }
        tracing::info!(
            developer_mode,
            "set up the browser features of the web engine"
        );
    })
}

/// Gives WebKitGTK the choices that `WebView2` gets as its arguments on Windows: hardware
/// acceleration and smooth scrolling.
///
/// # Errors
///
/// Returns an error when the window's web engine cannot be reached.
#[cfg(target_os = "linux")]
pub fn apply_engine_settings(
    window: &WebviewWindow,
    hardware_acceleration: bool,
    smooth_scrolling: bool,
) -> tauri::Result<()> {
    use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};

    window.with_webview(move |webview| {
        let Some(settings) = webview.inner().settings() else {
            return;
        };
        if !hardware_acceleration {
            settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
        }
        use_page_scrolling(&settings);
        set_smooth_scrolling(&settings, smooth_scrolling);
    })
}

/// The scrolling thread keeps the preference from when the page was created.
/// Let overflow areas use the page's live preference instead (#434).
#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
fn use_page_scrolling(settings: &webkit2gtk::Settings) {
    use gtk::glib::object::ObjectType;
    use std::ffi::{CStr, c_char, c_void};
    unsafe extern "C" {
        fn webkit_settings_get_all_features() -> *mut c_void;
        fn webkit_feature_list_get_length(list: *mut c_void) -> usize;
        fn webkit_feature_list_get(list: *mut c_void, index: usize) -> *mut c_void;
        fn webkit_feature_get_identifier(feature: *mut c_void) -> *const c_char;
        fn webkit_settings_set_feature_enabled(
            settings: *mut c_void,
            feature: *mut c_void,
            enabled: i32,
        );
        fn webkit_feature_list_unref(list: *mut c_void);
    }
    // SAFETY: On the GTK thread, the settings and owned list outlive all calls.
    // The feature and its identifier are borrowed from the list (WebKitGTK 2.42).
    unsafe {
        let list = webkit_settings_get_all_features();
        for index in 0..webkit_feature_list_get_length(list) {
            let feature = webkit_feature_list_get(list, index);
            if CStr::from_ptr(webkit_feature_get_identifier(feature)) == c"AsyncOverflowScrolling" {
                webkit_settings_set_feature_enabled(settings.as_ptr().cast(), feature, 0);
                break;
            }
        }
        webkit_feature_list_unref(list);
    }
}

#[cfg(target_os = "linux")]
fn set_smooth_scrolling(settings: &webkit2gtk::Settings, enabled: bool) {
    use webkit2gtk::SettingsExt;
    settings.set_enable_smooth_scrolling(enabled);
    if settings.enables_smooth_scrolling() != enabled {
        tracing::warn!(
            enabled,
            "WebKitGTK did not accept the smooth scrolling setting"
        );
    }
}

/// Apply changes from the switch, reset or settings file to the open page.
#[cfg(target_os = "linux")]
pub fn apply_smooth_scrolling(app: &tauri::AppHandle, enabled: bool) {
    use webkit2gtk::WebViewExt;
    if let Some(window) = app.get_webview_window("main")
        && let Err(error) = window.with_webview(move |webview| {
            if let Some(settings) = webview.inner().settings() {
                set_smooth_scrolling(&settings, enabled);
            }
        })
    {
        tracing::warn!(%error, "Could not apply smooth scrolling");
    }
}

/// `WebView2` gets these choices as its arguments, when it starts (`browser_arguments`).
#[cfg(windows)]
#[allow(clippy::unnecessary_wraps)]
pub fn apply_engine_settings(
    _window: &WebviewWindow,
    _hardware_acceleration: bool,
    _smooth_scrolling: bool,
) -> tauri::Result<()> {
    Ok(())
}

/// Whether a modifier key is held down now.
#[cfg(windows)]
fn held(virtual_key: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;

    // SAFETY: GetKeyState only reads the state of the keyboard.
    #[allow(unsafe_code)]
    let state = unsafe { GetKeyState(i32::from(virtual_key.0)) };
    state < 0
}

#[cfg(windows)]
fn apply(
    webview: &tauri::webview::PlatformWebview,
    developer_mode: bool,
) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings3, ICoreWebView2Settings4, ICoreWebView2Settings5,
        ICoreWebView2Settings6,
    };
    use windows::core::Interface;

    let controller = webview.controller();
    // SAFETY: the controller and the settings are live COM objects owned by the web engine, and
    // this runs on the thread that created them. Each call only sets a flag or adds a handler.
    #[allow(unsafe_code)]
    unsafe {
        let core = controller.CoreWebView2()?;
        if !KEYS_CAUGHT.swap(true, Ordering::Relaxed) {
            // Either failing leaves the settings below to do what they can.
            if let Err(error) = catch_keys(&controller) {
                tracing::warn!(%error, "could not catch the browser's shortcuts");
            }
            if let Err(error) = catch_menu(&core, &webview.environment()) {
                tracing::warn!(%error, "could not catch the web engine's context menu");
            }
        }

        // The engine applies the settings below only when the page next loads, but developer
        // mode can change while the app runs (#376). So the key handler and the menu handler
        // follow developer mode at once, and the settings follow it from the next load.
        let settings = core.Settings()?;
        // The browser's own menu (Back, Save as, Inspect ...) is replaced by the app's menus,
        // except in developer mode, where it has Inspect. The menu handler shows or hides it each
        // time; a web engine too old for that handler has it in developer mode only.
        settings.SetAreDefaultContextMenusEnabled(
            developer_mode || MENU_CAUGHT.load(Ordering::Relaxed),
        )?;
        // Nothing to see in a status bar that shows link addresses, and no zoom by mouse wheel:
        // zoom is a setting.
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        // Dev tools are for developer mode, which turns them on when it is on.
        settings.SetAreDevToolsEnabled(developer_mode)?;

        // Reload, print, find, zoom keys, save, view source and the like.
        settings
            .cast::<ICoreWebView2Settings3>()?
            .SetAreBrowserAcceleratorKeysEnabled(developer_mode)?;
        // Nothing the person types is offered back to them.
        let autofill = settings.cast::<ICoreWebView2Settings4>()?;
        autofill.SetIsGeneralAutofillEnabled(false)?;
        autofill.SetIsPasswordAutosaveEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings5>()?
            .SetIsPinchZoomEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings6>()?
            .SetIsSwipeNavigationEnabled(false)?;
    }
    Ok(())
}

/// Catches the browser's shortcuts before the engine acts on them, and does with each what
/// [`key_action`] says. The browser-keys setting alone does not stop every one of them when Windows
/// sends them to the window (F5 still reloaded), and it applies only from the next page load.
#[cfg(windows)]
fn catch_keys(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
) -> windows::core::Result<()> {
    use webview2_com::AcceleratorKeyPressedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
        ICoreWebView2AcceleratorKeyPressedEventArgs2,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{VK_CONTROL, VK_MENU, VK_SHIFT};
    use windows::core::Interface;

    let mut token = Default::default();
    // SAFETY: the controller is a live COM object owned by the web engine, and this runs on the
    // thread that created it. The handler reads the key and sets flags on its event.
    #[allow(unsafe_code)]
    unsafe {
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(|controller, arguments| {
                let Some(arguments) = arguments else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                arguments.KeyEventKind(&raw mut kind)?;
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                {
                    return Ok(());
                }
                let mut key = 0;
                arguments.VirtualKey(&raw mut key)?;
                let action = key_action(
                    key,
                    held(VK_CONTROL),
                    held(VK_SHIFT),
                    held(VK_MENU),
                    DEVELOPER_MODE.load(Ordering::Relaxed),
                );
                let browser_acts = match action {
                    KeyAction::Leave => return Ok(()),
                    KeyAction::GiveToBrowser => true,
                    // The app opens the developer tools itself, so the browser does not act too.
                    KeyAction::KeepFromBrowser | KeyAction::OpenDeveloperTools => false,
                };
                // The page still gets the key: a person may have bound it to a command, such as
                // Ctrl+P to the command palette (#307). `Handled` would keep it from the page too.
                // A web engine too old to tell the two apart keeps the key from both.
                match arguments.cast::<ICoreWebView2AcceleratorKeyPressedEventArgs2>() {
                    Ok(arguments) => arguments.SetIsBrowserAcceleratorKeyEnabled(browser_acts)?,
                    Err(_) if !browser_acts => arguments.SetHandled(true)?,
                    Err(_) => {}
                }
                if action == KeyAction::OpenDeveloperTools
                    && let Some(controller) = controller
                {
                    controller.CoreWebView2()?.OpenDevToolsWindow()?;
                }
                Ok(())
            })),
            &raw mut token,
        )
    }
}

/// Shows or hides the engine's own context menu each time it opens, as [`menu_action`] says.
#[cfg(windows)]
fn catch_menu(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    environment: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND, ICoreWebView2_11, ICoreWebView2Environment9,
    };
    use webview2_com::{ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler};
    use windows::core::{HSTRING, Interface};

    let page = core.clone();
    let label = HSTRING::from(crate::catalog::text("native.contextMenu.inspect", &[]));
    // SAFETY: the web view and its environment are live COM objects owned by the web engine, and
    // this runs on the thread that created them. The handler reads the menu, and adds an item to
    // it or hides it.
    #[allow(unsafe_code)]
    unsafe {
        let environment = environment.cast::<ICoreWebView2Environment9>()?;
        let mut token = Default::default();
        core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |_sender, arguments| {
                let Some(arguments) = arguments else {
                    return Ok(());
                };
                let items = arguments.MenuItems()?;
                let mut count = 0;
                items.Count(&raw mut count)?;
                let mut has_inspect = false;
                for index in 0..count {
                    let mut name = windows::core::PWSTR::null();
                    items.GetValueAtIndex(index)?.Name(&raw mut name)?;
                    has_inspect |= is_inspect_item(&webview2_com::take_pwstr(name));
                }
                match menu_action(DEVELOPER_MODE.load(Ordering::Relaxed), has_inspect) {
                    // The engine shows no menu of its own when the app says it handled it.
                    MenuAction::Hide => arguments.SetHandled(true)?,
                    MenuAction::Show => {}
                    MenuAction::ShowWithInspect => {
                        let item = environment.CreateContextMenuItem(
                            &label,
                            None,
                            COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
                        )?;
                        let page = page.clone();
                        let mut token = Default::default();
                        item.add_CustomItemSelected(
                            &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                                page.OpenDevToolsWindow()
                            })),
                            &raw mut token,
                        )?;
                        items.InsertValueAtIndex(count, &item)?;
                    }
                }
                Ok(())
            })),
            &raw mut token,
        )?;
    }
    MENU_CAUGHT.store(true, Ordering::Relaxed);
    Ok(())
}

/// Reloads the page when the web engine's page process stops or stops answering, and restarts the
/// app when the whole engine is gone. The person is told once the page is back.
///
/// # Errors
///
/// Returns an error when the window's web engine cannot be reached.
#[cfg(windows)]
pub fn recover_from_failures(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    window.with_webview(move |webview| {
        if let Err(error) = watch_failures(&webview, app) {
            tracing::warn!(%error, "could not watch for web engine failures");
        }
    })
}

/// Reloads the page when WebKitGTK's page process ends without being asked to, as when it crashed
/// or used more memory than it may. The person is told once the page is back.
///
/// # Errors
///
/// Returns an error when the window's web engine cannot be reached.
#[cfg(target_os = "linux")]
pub fn recover_from_failures(window: &WebviewWindow) -> tauri::Result<()> {
    use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

    let app = window.app_handle().clone();
    window.with_webview(move |webview| {
        webview
            .inner()
            .connect_web_process_terminated(move |view, reason| {
                tracing::error!(?reason, "the web engine failed");
                if reason != WebProcessTerminationReason::TerminatedByApi
                    && reload_after_failure(&app)
                {
                    view.reload();
                }
            });
    })
}

#[cfg(windows)]
fn watch_failures(
    webview: &tauri::webview::PlatformWebview,
    app: tauri::AppHandle,
) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };
    use webview2_com::ProcessFailedEventHandler;

    // SAFETY: the controller and the web view are live COM objects owned by the web engine, and
    // this runs on the thread that created them. The handler only reads the event and reloads.
    #[allow(unsafe_code)]
    unsafe {
        let core = webview.controller().CoreWebView2()?;
        let page = core.clone();
        let mut token = Default::default();
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_sender, arguments| {
                let Some(arguments) = arguments else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED;
                arguments.ProcessFailedKind(&raw mut kind)?;
                tracing::error!(kind = kind.0, "the web engine failed");
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    // Nothing is left to reload: the app starts again.
                    restart_or_end(&app);
                } else if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
                    || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED)
                    && reload_after_failure(&app)
                {
                    page.Reload()?;
                }
                Ok(())
            })),
            &raw mut token,
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_keeps_failing_is_reloaded_a_few_times_a_minute_and_no_more() {
        let start = Instant::now();
        let mut reloaded = Vec::new();

        let tries: Vec<bool> = (0..=RELOADS)
            .map(|second| may_reload(&mut reloaded, start + Duration::from_secs(second as u64)))
            .collect();

        assert_eq!(tries.iter().filter(|reload| **reload).count(), RELOADS);
        assert_eq!(tries.last(), Some(&false), "the next failure stops it");
        assert!(
            may_reload(
                &mut reloaded,
                start + RELOAD_WINDOW + Duration::from_secs(1)
            ),
            "a failure long after the last ones is reloaded again"
        );
    }

    #[test]
    fn the_keys_that_reload_the_page_are_browser_shortcuts() {
        assert!(is_browser_shortcut(key::F5, false, false, false));
        assert!(
            is_browser_shortcut(key::F5, true, false, false),
            "hard reload"
        );
        assert!(is_browser_shortcut(key::R, true, false, false));
        assert!(is_browser_shortcut(key::R, true, true, false));
    }

    #[test]
    fn find_print_save_and_view_source_are_browser_shortcuts() {
        for letter in [key::F, key::G, key::P, key::S, key::U, key::O] {
            assert!(
                is_browser_shortcut(letter, true, false, false),
                "{letter:#x}"
            );
        }
        assert!(is_browser_shortcut(key::F3, false, false, false));
    }

    #[test]
    fn the_developer_tools_are_browser_shortcuts() {
        assert!(is_browser_shortcut(key::F12, false, false, false));
        for letter in [key::I, key::J, key::C] {
            assert!(
                is_browser_shortcut(letter, true, true, false),
                "{letter:#x}"
            );
        }
    }

    #[test]
    fn the_shortcuts_of_the_app_are_left_alone() {
        // Ctrl+K (palette), Ctrl+B (sidebar), Ctrl+J (inspector), Ctrl+L (message box), F6, F11.
        assert!(!is_browser_shortcut(0x4B, true, false, false));
        assert!(!is_browser_shortcut(0x42, true, false, false));
        assert!(!is_browser_shortcut(key::J, true, false, false));
        assert!(!is_browser_shortcut(0x4C, true, false, false));
        assert!(!is_browser_shortcut(0x75, false, false, false));
        assert!(!is_browser_shortcut(0x7A, false, false, false));
    }

    #[test]
    fn the_keys_that_edit_text_are_left_alone() {
        // Ctrl+A, C, V, X, Z, Y.
        for letter in [0x41, key::C, 0x56, 0x58, 0x5A, 0x59] {
            assert!(
                !is_browser_shortcut(letter, true, false, false),
                "{letter:#x}"
            );
        }
    }

    #[test]
    fn ordinary_typing_is_left_alone() {
        for letter in [0x41_u32, 0x52, 0x50, 0x53, 0x20, 0x0D] {
            assert!(
                !is_browser_shortcut(letter, false, false, false),
                "{letter:#x}"
            );
            assert!(
                !is_browser_shortcut(letter, false, true, false),
                "{letter:#x}"
            );
        }
    }

    #[test]
    fn in_developer_mode_the_developer_tools_keys_open_the_developer_tools() {
        assert_eq!(
            key_action(key::F12, false, false, false, true),
            KeyAction::OpenDeveloperTools
        );
        for letter in [key::I, key::J, key::C] {
            assert_eq!(
                key_action(letter, true, true, false, true),
                KeyAction::OpenDeveloperTools,
                "{letter:#x}"
            );
        }
    }

    #[test]
    fn outside_developer_mode_the_browser_is_kept_from_its_shortcuts() {
        for (key, ctrl, shift) in [
            (key::F12, false, false),
            (key::I, true, true),
            (key::F5, false, false),
            (key::F, true, false),
        ] {
            assert_eq!(
                key_action(key, ctrl, shift, false, false),
                KeyAction::KeepFromBrowser,
                "{key:#x}"
            );
        }
    }

    #[test]
    fn in_developer_mode_the_browser_gets_its_other_shortcuts_back() {
        for (key, ctrl, shift) in [
            (key::F5, false, false),
            (key::R, true, false),
            (key::F, true, false),
            (key::U, true, false),
        ] {
            assert_eq!(
                key_action(key, ctrl, shift, false, true),
                KeyAction::GiveToBrowser,
                "{key:#x}"
            );
        }
    }

    #[test]
    fn keys_that_are_not_browser_shortcuts_are_left_alone_in_either_mode() {
        for developer_mode in [false, true] {
            // Ctrl+K (palette), Ctrl+J (inspector), F11, Alt+F12.
            assert_eq!(
                key_action(0x4B, true, false, false, developer_mode),
                KeyAction::Leave
            );
            assert_eq!(
                key_action(key::J, true, false, false, developer_mode),
                KeyAction::Leave
            );
            assert_eq!(
                key_action(0x7A, false, false, false, developer_mode),
                KeyAction::Leave
            );
            assert_eq!(
                key_action(key::F12, false, false, true, developer_mode),
                KeyAction::Leave
            );
        }
    }

    #[test]
    fn outside_developer_mode_the_browser_menu_is_not_shown() {
        assert_eq!(menu_action(false, true), MenuAction::Hide);
        assert_eq!(menu_action(false, false), MenuAction::Hide);
    }

    #[test]
    fn in_developer_mode_the_browser_menu_always_has_inspect() {
        assert_eq!(menu_action(true, true), MenuAction::Show);
        assert_eq!(
            menu_action(true, false),
            MenuAction::ShowWithInspect,
            "the engine leaves Inspect out while its developer tools are still off"
        );
    }

    #[test]
    fn the_engines_inspect_item_is_known_by_its_name() {
        assert!(is_inspect_item("inspect"));
        assert!(
            is_inspect_item("inspectElement"),
            "the name in some versions"
        );
        for name in ["saveAs", "reload", "custom", ""] {
            assert!(!is_inspect_item(name), "{name}");
        }
    }

    #[test]
    fn shortcuts_with_alt_are_left_alone() {
        // Alt+F4 closes the window and Alt+Left goes back in the app: neither is a browser shortcut.
        assert!(!is_browser_shortcut(key::F5, false, false, true));
        assert!(!is_browser_shortcut(key::R, true, false, true));
    }
}
