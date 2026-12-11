//! Remembering where the main window was, and opening it there next time.
//!
//! The decisions (what counts as on screen, how to keep the size at a new display scaling) live in
//! `arden_windows::placement` and are unit tested. This file only connects them to Tauri.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use arden_windows::placement::{
    Monitor, Placement, Rect, Seen, WindowState, grown_to, monitor_of, remembered, restore,
    smallest_that_fits,
};
use arden_windows::store::{self, Saver};
use tauri::utils::config::WindowConfig;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent,
};

/// How long the window must stay still before its place is written to disk.
const SAVE_DELAY: Duration = Duration::from_millis(500);

/// How long closing the window waits for its place to be written.
const CLOSING_SAVE: Duration = Duration::from_secs(2);

/// A monitor in the form the placement logic uses.
fn convert(monitor: &tauri::Monitor) -> Monitor {
    let area = monitor.work_area();
    Monitor::new(
        Rect::new(
            area.position.x,
            area.position.y,
            area.size.width,
            area.size.height,
        ),
        monitor.scale_factor(),
    )
}

/// The monitors, primary first, in the form the placement logic uses.
fn monitors(app: &AppHandle) -> tauri::Result<Vec<Monitor>> {
    let mut result: Vec<Monitor> = Vec::new();
    if let Some(primary) = app.primary_monitor()? {
        result.push(convert(&primary));
    }
    for monitor in app.available_monitors()? {
        let candidate = convert(&monitor);
        if !result.contains(&candidate) {
            result.push(candidate);
        }
    }
    Ok(result)
}

/// The window's entry in `tauri.conf.json`, which the window was made from (ADR 0009).
fn configured(window: &WebviewWindow) -> Option<WindowConfig> {
    window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label())
        .cloned()
}

/// A length of the configuration in whole logical pixels.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn whole(length: f64) -> u32 {
    // Window sizes are small and never negative.
    length.round().max(0.0) as u32
}

/// The size of the window the first time, in logical pixels: the `width` and `height` of its entry.
fn first_logical_size(window: &WebviewWindow) -> (u32, u32) {
    let config = configured(window).unwrap_or_default();
    (whole(config.width), whole(config.height))
}

/// The smallest size the window can be made, in logical pixels: the `minWidth` and `minHeight` of
/// its entry. None set is no smallest size.
fn smallest_logical_size(window: &WebviewWindow) -> (u32, u32) {
    configured(window).map_or((0, 0), |config| {
        (
            whole(config.min_width.unwrap_or(0.0)),
            whole(config.min_height.unwrap_or(0.0)),
        )
    })
}

/// The smallest size the window can be made on the monitor it is on, in logical pixels: no larger
/// than that monitor's work area (#326).
fn smallest_here(window: &WebviewWindow) -> (u32, u32) {
    let smallest = smallest_logical_size(window);
    match window.current_monitor() {
        Ok(Some(monitor)) => smallest_that_fits(smallest, &convert(&monitor)),
        _ => smallest,
    }
}

/// Lets Windows stop a person's drag at `smallest`, in logical pixels.
fn set_smallest(window: &WebviewWindow, smallest: (u32, u32)) -> tauri::Result<()> {
    window.set_min_size(Some(LogicalSize::new(
        f64::from(smallest.0),
        f64::from(smallest.1),
    )))
}

/// Moves and sizes the (still hidden) window to where it was last time, or to a sensible default.
///
/// # Errors
///
/// Returns an error when the monitors or the window cannot be read or changed.
pub fn restore_window(
    app: &AppHandle,
    window: &WebviewWindow,
    state_file: &std::path::Path,
) -> tauri::Result<Placement> {
    let saved = store::load(state_file);
    let monitors = monitors(app)?;
    let smallest = smallest_logical_size(window);
    let placement = restore(
        saved.as_ref(),
        &monitors,
        first_logical_size(window),
        smallest,
    );
    // On a work area smaller than the smallest size, the window could not be made to fit it.
    if let Some(monitor) = monitor_of(placement.rect, &monitors) {
        set_smallest(window, smallest_that_fits(smallest, monitor))?;
    }

    let Rect {
        x,
        y,
        width,
        height,
    } = placement.rect;
    window.set_position(PhysicalPosition::new(x, y))?;
    set_outer_size(window, width, height)?;
    if placement.maximized {
        window.maximize()?;
    }
    Ok(placement)
}

/// Gives the window an outer size of exactly `width` x `height`.
///
/// Tauri's `set_size` sets the inner size, and on Windows a window without a title bar has an
/// invisible border whose size Tauri does not account for consistently. So this sets the size,
/// measures what came out, and corrects for the difference until the outer size is right.
#[cfg(windows)]
fn set_outer_size(window: &WebviewWindow, width: u32, height: u32) -> tauri::Result<()> {
    window.set_size(PhysicalSize::new(width, height))?;
    for _ in 0..3 {
        let outer = window.outer_size()?;
        if (outer.width, outer.height) == (width, height) {
            break;
        }
        let inner = window.inner_size()?;
        let adjust = |inner: u32, outer: u32, wanted: u32| {
            u32::try_from((i64::from(inner) + i64::from(wanted) - i64::from(outer)).max(1))
                .unwrap_or(wanted)
        };
        window.set_size(PhysicalSize::new(
            adjust(inner.width, outer.width, width),
            adjust(inner.height, outer.height, height),
        ))?;
    }
    Ok(())
}

/// Gives the window a size of exactly `width` x `height`. Linux draws no invisible border, and a
/// window that is not shown yet has no outer size to measure: its outer size reads as nothing, and
/// correcting by it would double the window.
#[cfg(not(windows))]
fn set_outer_size(window: &WebviewWindow, width: u32, height: u32) -> tauri::Result<()> {
    window.set_size(PhysicalSize::new(width, height))
}

/// How the window is now, for what is remembered about it. None when it cannot be read.
fn seen(window: &WebviewWindow) -> Option<Seen> {
    if window.is_minimized().ok()? {
        return Some(Seen::Minimized);
    }
    if window.is_fullscreen().ok()? {
        return Some(Seen::Fullscreen);
    }
    if window.is_maximized().ok()? {
        return Some(Seen::Maximized);
    }
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(Seen::Normal(Rect::new(
        position.x,
        position.y,
        size.width,
        size.height,
    )))
}

/// Grows the window back to its smallest size whenever something makes it smaller (#128).
///
/// Windows stops a person's drag at the smallest size the window gives it, but a program that sizes
/// the window itself, such as a window tool, can go below it, since the window draws its own frame.
/// The smallest size is the one that fits the monitor the window is on (#326).
pub fn keep_smallest_size(window: &WebviewWindow) {
    let watched = window.clone();
    // One correction waits at most: the events of a drag would otherwise each queue their own.
    let waiting = Arc::new(AtomicBool::new(false));
    let applied = Arc::new(Mutex::new(None));
    window.on_window_event(move |event| {
        if !matches!(
            event,
            WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::Moved(_)
        ) || waiting.swap(true, Ordering::AcqRel)
        {
            return;
        }
        // Sized again away from the event, which it would otherwise be sizing from within, on the
        // window's own thread, once the events before it are handled.
        let window = watched.clone();
        let (still_waiting, applied) = (Arc::clone(&waiting), Arc::clone(&applied));
        let queued = watched.run_on_main_thread(move || {
            still_waiting.store(false, Ordering::Release);
            grow_to_smallest(&window, &applied);
        });
        if queued.is_err() {
            waiting.store(false, Ordering::Release);
        }
    });
}

/// Grows the window to the smallest size that fits its monitor, reading its size as it is now.
/// `applied` is the smallest size last given to Windows, which is given again only when it changes:
/// giving it sizes the window again, which would ask for another correction.
fn grow_to_smallest(window: &WebviewWindow, applied: &Mutex<Option<(u32, u32)>>) {
    if window.is_minimized().unwrap_or(true)
        || window.is_maximized().unwrap_or(true)
        || window.is_fullscreen().unwrap_or(true)
    {
        return;
    }
    let smallest = smallest_here(window);
    let mut applied = applied.lock().expect("smallest size lock");
    if *applied != Some(smallest) && set_smallest(window, smallest).is_ok() {
        *applied = Some(smallest);
    }
    drop(applied);
    let (Ok(outer), Ok(scale)) = (window.outer_size(), window.scale_factor()) else {
        return;
    };
    let smallest = PhysicalSize::<u32>::from_logical::<_, f64>(
        (f64::from(smallest.0), f64::from(smallest.1)),
        scale,
    );
    if let Some((width, height)) = grown_to(
        (outer.width, outer.height),
        (smallest.width, smallest.height),
    ) {
        let _ = set_outer_size(window, width, height);
    }
}

/// Starts saving the window's place whenever it changes, and once more when it closes. Every save
/// is made by one saver, in order, so closing never leaves an older place on disk (#326).
pub fn remember_window(window: &WebviewWindow, initial: Placement, state_file: &Path) {
    let current = Mutex::new(initial);
    let state_file = state_file.to_path_buf();
    let saver = Saver::start(SAVE_DELAY, move |state: &WindowState| {
        // Failing to remember the window is not worth interrupting the user for.
        let _ = store::save(&state_file, state);
    });

    let watched = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_)
        | WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. } => {
            let mut current = current.lock().expect("window state lock");
            let Some(next) = seen(&watched).and_then(|seen| remembered(*current, seen)) else {
                return;
            };
            *current = next;
            saver.changed(WindowState {
                x: next.rect.x,
                y: next.rect.y,
                width: next.rect.width,
                height: next.rect.height,
                scale_factor: watched.scale_factor().unwrap_or(1.0),
                maximized: next.maximized,
            });
        }
        WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
            if !saver.flush(CLOSING_SAVE) =>
        {
            tracing::warn!("the window's place was not written before it closed");
        }
        _ => {}
    });
}
