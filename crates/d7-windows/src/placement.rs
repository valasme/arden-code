//! Where the main window opens: the last place it was, moved back on screen if it no longer fits.

use serde::{Deserialize, Serialize};

/// A rectangle in physical pixels, on the virtual screen that spans all monitors.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    fn right(&self) -> i64 {
        i64::from(self.x) + i64::from(self.width)
    }

    fn bottom(&self) -> i64 {
        i64::from(self.y) + i64::from(self.height)
    }

    /// The part of this rectangle that also lies inside `other`, as (width, height).
    fn overlap(&self, other: &Rect) -> (i64, i64) {
        let width = self.right().min(other.right()) - i64::from(self.x).max(i64::from(other.x));
        let height = self.bottom().min(other.bottom()) - i64::from(self.y).max(i64::from(other.y));
        (width.max(0), height.max(0))
    }

    fn overlap_area(&self, other: &Rect) -> i64 {
        let (width, height) = self.overlap(other);
        width * height
    }
}

/// A monitor's usable area (without the taskbar) and its display scaling.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Monitor {
    pub work_area: Rect,
    /// 1.0 at 100% scaling, 1.5 at 150%, and so on.
    pub scale_factor: f64,
}

impl Monitor {
    #[must_use]
    pub const fn new(work_area: Rect, scale_factor: f64) -> Self {
        Self {
            work_area,
            scale_factor,
        }
    }
}

/// What is remembered about the window between launches. Sizes are in physical pixels at the
/// scaling in `scale_factor`; a maximized window keeps the bounds it had before maximizing.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub maximized: bool,
}

/// Where and how to open the window.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub rect: Rect,
    pub maximized: bool,
}

/// How much of the title bar (in logical pixels) must be on screen for the window to be draggable.
const REACHABLE_WIDTH: f64 = 100.0;
const REACHABLE_HEIGHT: f64 = 16.0;
const TITLE_BAR_HEIGHT: f64 = 32.0;

/// Scales a length in logical pixels to physical pixels.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn physical(logical: f64, scale: f64) -> u32 {
    // Window sizes are far below u32::MAX, and never negative.
    (logical * scale).round().max(0.0) as u32
}

/// Works out where to open the window.
///
/// The first monitor in `monitors` is the primary one. A remembered position is kept when the
/// window's title bar can still be reached on some monitor; otherwise the window is centered on the
/// monitor it was mostly on, or on the primary one. A window bigger than its monitor is shrunk to fit,
/// and one smaller than `smallest_logical_size` grows to it (it cannot be made smaller by hand,
/// but a window tool can size it so, and that size is saved).
#[must_use]
pub fn restore(
    state: Option<&WindowState>,
    monitors: &[Monitor],
    default_logical_size: (u32, u32),
    smallest_logical_size: (u32, u32),
) -> Placement {
    let Some(primary) = monitors.first() else {
        let (width, height) = default_logical_size;
        return Placement {
            rect: Rect::new(0, 0, width, height),
            maximized: false,
        };
    };

    let monitor = state
        .and_then(|s| monitor_of(Rect::new(s.x, s.y, s.width, s.height), monitors))
        .unwrap_or(primary);

    // The size the user saw, kept the same at the monitor's current scaling.
    let (logical_width, logical_height) = state.map_or(
        (
            f64::from(default_logical_size.0),
            f64::from(default_logical_size.1),
        ),
        |s| {
            (
                f64::from(s.width) / s.scale_factor,
                f64::from(s.height) / s.scale_factor,
            )
        },
    );
    let logical_width = logical_width.max(f64::from(smallest_logical_size.0));
    let logical_height = logical_height.max(f64::from(smallest_logical_size.1));
    let area = monitor.work_area;
    let width = physical(logical_width, monitor.scale_factor).min(area.width);
    let height = physical(logical_height, monitor.scale_factor).min(area.height);

    let centered = |size: u32, origin: i32, available: u32| {
        i32::try_from((i64::from(available) - i64::from(size)) / 2 + i64::from(origin))
            .unwrap_or(origin)
    };

    let position = match state {
        Some(s) if title_bar_is_reachable(Rect::new(s.x, s.y, width, height), monitors) => {
            // A window that had to shrink starts at the monitor's edge so it fits.
            let x = if width == area.width { area.x } else { s.x };
            let y = if height == area.height { area.y } else { s.y };
            (x, y)
        }
        _ => (
            centered(width, area.x, area.width),
            centered(height, area.y, area.height),
        ),
    };

    Placement {
        rect: Rect::new(position.0, position.1, width, height),
        maximized: state.is_some_and(|s| s.maximized),
    }
}

/// The monitor most of `window` is on, or the primary one (the first) when it is on none.
#[must_use]
pub fn monitor_of(window: Rect, monitors: &[Monitor]) -> Option<&Monitor> {
    monitors
        .iter()
        .map(|monitor| (monitor, window.overlap_area(&monitor.work_area)))
        .filter(|(_, area)| *area > 0)
        .max_by_key(|(_, area)| *area)
        .map(|(monitor, _)| monitor)
        .or_else(|| monitors.first())
}

/// The smallest size the window can be made on `monitor`, in logical pixels: `smallest`, unless the
/// monitor's work area is smaller, as on a small display at a high scaling. Then it is the work
/// area, so the whole window still fits beside the taskbar.
#[must_use]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn smallest_that_fits(smallest: (u32, u32), monitor: &Monitor) -> (u32, u32) {
    // A work area in logical pixels is far below u32::MAX, and never negative.
    let logical = |physical: u32| (f64::from(physical) / monitor.scale_factor).floor() as u32;
    (
        smallest.0.min(logical(monitor.work_area.width)),
        smallest.1.min(logical(monitor.work_area.height)),
    )
}

/// The size a window of `outer` size grows to so that it is at least `smallest`, in the same
/// pixels: none when it is that large already.
#[must_use]
pub fn grown_to(outer: (u32, u32), smallest: (u32, u32)) -> Option<(u32, u32)> {
    let grown = (outer.0.max(smallest.0), outer.1.max(smallest.1));
    (grown != outer).then_some(grown)
}

/// How the window was seen as it moved or changed size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seen {
    /// Windows reports a meaningless place for a minimized window.
    Minimized,
    /// Filling the screen is not a size to open at, nor one to return to.
    Fullscreen,
    /// Maximized, it keeps the bounds it returns to.
    Maximized,
    /// Its normal bounds, as they are now.
    Normal(Rect),
}

/// What is remembered about the window once it was `seen` so, after `previous`: none when that
/// changes nothing.
#[must_use]
pub fn remembered(previous: Placement, seen: Seen) -> Option<Placement> {
    match seen {
        Seen::Minimized | Seen::Fullscreen => None,
        Seen::Maximized => Some(Placement {
            rect: previous.rect,
            maximized: true,
        }),
        Seen::Normal(rect) => Some(Placement {
            rect,
            maximized: false,
        }),
    }
}

/// Whether enough of the window's title bar is on some monitor to grab it with the mouse.
fn title_bar_is_reachable(window: Rect, monitors: &[Monitor]) -> bool {
    monitors.iter().any(|monitor| {
        let strip = Rect::new(
            window.x,
            window.y,
            window.width,
            physical(TITLE_BAR_HEIGHT, monitor.scale_factor),
        );
        let (width, height) = strip.overlap(&monitor.work_area);
        #[allow(clippy::cast_precision_loss)]
        let (width, height) = (width as f64, height as f64);
        width >= REACHABLE_WIDTH * monitor.scale_factor
            && height >= REACHABLE_HEIGHT * monitor.scale_factor
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HD: Monitor = Monitor::new(Rect::new(0, 0, 1920, 1040), 1.0);
    const SMALLEST: (u32, u32) = (500, 560);

    fn state(x: i32, y: i32, width: u32, height: u32) -> WindowState {
        WindowState {
            x,
            y,
            width,
            height,
            scale_factor: 1.0,
            maximized: false,
        }
    }

    #[test]
    fn opens_where_it_was_when_that_is_still_on_screen() {
        let placement = restore(
            Some(&state(200, 100, 1280, 800)),
            &[HD],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!(placement.rect, Rect::new(200, 100, 1280, 800));
        assert!(!placement.maximized);
    }

    #[test]
    fn opens_centered_at_the_default_size_the_first_time() {
        let placement = restore(None, &[HD], (1280, 800), SMALLEST);

        assert_eq!(placement.rect, Rect::new(320, 120, 1280, 800));
    }

    #[test]
    fn remembers_that_the_window_was_maximized() {
        let mut saved = state(200, 100, 1280, 800);
        saved.maximized = true;

        assert!(restore(Some(&saved), &[HD], (1280, 800), SMALLEST).maximized);
    }

    #[test]
    fn moves_a_window_back_when_its_monitor_is_gone() {
        // It was on a second monitor to the right, which is no longer connected.
        let placement = restore(
            Some(&state(2500, 200, 1000, 700)),
            &[HD],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!(placement.rect, Rect::new(460, 170, 1000, 700));
    }

    #[test]
    fn keeps_a_window_that_hangs_partly_off_screen_but_can_still_be_grabbed() {
        // Half of the window is off the right edge, but its title bar is easy to reach.
        let placement = restore(
            Some(&state(1500, 100, 800, 600)),
            &[HD],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!(placement.rect.x, 1500);
    }

    #[test]
    fn moves_a_window_whose_title_bar_is_off_screen() {
        // The title bar is above the top edge, so the window cannot be dragged.
        let placement = restore(
            Some(&state(300, -400, 800, 600)),
            &[HD],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!(placement.rect, Rect::new(560, 220, 800, 600));
    }

    #[test]
    fn grows_a_window_saved_smaller_than_the_smallest_size() {
        // Something sized it below the smallest size, as a window tool can, and that was saved.
        let placement = restore(
            Some(&state(200, 100, 200, 200)),
            &[HD],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!(placement.rect, Rect::new(200, 100, 500, 560));
    }

    #[test]
    fn grows_to_the_smallest_size_at_the_display_scaling() {
        let monitor = Monitor::new(Rect::new(0, 0, 2880, 1560), 1.5);
        let placement = restore(
            Some(&state(200, 100, 300, 300)),
            &[monitor],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!((placement.rect.width, placement.rect.height), (750, 840));
    }

    #[test]
    fn shrinks_a_window_that_is_bigger_than_the_screen() {
        let placement = restore(Some(&state(0, 0, 3000, 2000)), &[HD], (1280, 800), SMALLEST);

        assert_eq!(placement.rect, Rect::new(0, 0, 1920, 1040));
    }

    #[test]
    fn keeps_the_size_the_user_saw_when_the_display_scaling_changed() {
        // Saved at 100% as 1000 x 700; the monitor is now at 150%, so it needs 1500 x 1050 pixels.
        let monitor = Monitor::new(Rect::new(0, 0, 3840, 2120), 1.5);
        let placement = restore(
            Some(&state(200, 100, 1000, 700)),
            &[monitor],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!((placement.rect.width, placement.rect.height), (1500, 1050));
    }

    #[test]
    fn falls_back_to_the_primary_monitor_when_the_window_is_on_none() {
        let left = Monitor::new(Rect::new(-1920, 0, 1920, 1040), 1.0);
        // On the left monitor, but so far off the bottom that the title bar would be lost.
        let placement = restore(
            Some(&state(-1500, 2000, 800, 600)),
            &[HD, left],
            (1280, 800),
            SMALLEST,
        );

        assert!(
            placement.rect.x >= 0,
            "falls back to the primary monitor: {placement:?}"
        );
    }

    #[test]
    fn keeps_a_window_on_a_second_monitor_with_negative_coordinates() {
        let left = Monitor::new(Rect::new(-1920, 0, 1920, 1040), 1.0);
        let placement = restore(
            Some(&state(-1700, 100, 1000, 700)),
            &[HD, left],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!(placement.rect, Rect::new(-1700, 100, 1000, 700));
    }

    #[test]
    fn centers_a_window_that_cannot_be_grabbed_on_the_monitor_it_was_mostly_on() {
        let left = Monitor::new(Rect::new(-1920, 0, 1920, 1040), 1.0);
        // It spans both monitors, more of it on the left one, which is not the primary, and its
        // title bar is above the top of both.
        let placement = restore(
            Some(&state(-1200, -300, 1600, 700)),
            &[HD, left],
            (1280, 800),
            SMALLEST,
        );

        assert_eq!(placement.rect, Rect::new(-1760, 170, 1600, 700));
    }

    const NORMAL: Placement = Placement {
        rect: Rect::new(200, 100, 1280, 800),
        maximized: false,
    };

    #[test]
    fn a_window_in_its_normal_state_is_remembered_where_it_is() {
        let moved = Rect::new(300, 150, 1000, 700);

        assert_eq!(
            remembered(NORMAL, Seen::Normal(moved)),
            Some(Placement {
                rect: moved,
                maximized: false
            })
        );
    }

    #[test]
    fn a_maximized_window_keeps_the_bounds_it_returns_to() {
        assert_eq!(
            remembered(NORMAL, Seen::Maximized),
            Some(Placement {
                rect: NORMAL.rect,
                maximized: true
            })
        );
    }

    #[test]
    fn a_fullscreen_window_changes_nothing_that_is_remembered() {
        let maximized = Placement {
            maximized: true,
            ..NORMAL
        };

        assert_eq!(remembered(NORMAL, Seen::Fullscreen), None);
        assert_eq!(remembered(maximized, Seen::Fullscreen), None);
    }

    #[test]
    fn a_minimized_window_changes_nothing_that_is_remembered() {
        assert_eq!(remembered(NORMAL, Seen::Minimized), None);
    }

    #[test]
    fn the_smallest_size_is_kept_on_a_monitor_it_fits() {
        assert_eq!(smallest_that_fits(SMALLEST, &HD), SMALLEST);
    }

    #[test]
    fn the_smallest_size_shrinks_to_a_work_area_it_does_not_fit() {
        // A 1366 x 768 laptop at 150%, with a 48 px taskbar: 910 x 480 logical pixels to work in.
        let laptop = Monitor::new(Rect::new(0, 0, 1366, 720), 1.5);

        assert_eq!(smallest_that_fits(SMALLEST, &laptop), (500, 480));
    }

    #[test]
    fn the_window_opens_within_a_work_area_smaller_than_its_smallest_size() {
        let laptop = Monitor::new(Rect::new(0, 0, 1366, 720), 1.5);

        let placement = restore(None, &[laptop], (1280, 800), SMALLEST);

        assert!(placement.rect.height <= 720, "{placement:?}");
        assert_eq!(placement.rect.y, 0);
    }

    #[test]
    fn the_monitor_of_a_window_is_the_one_most_of_it_is_on() {
        let left = Monitor::new(Rect::new(-1920, 0, 1920, 1040), 1.25);

        assert_eq!(
            monitor_of(Rect::new(-1200, 100, 1600, 700), &[HD, left]),
            Some(&left)
        );
        assert_eq!(
            monitor_of(Rect::new(5000, 100, 800, 600), &[HD, left]),
            Some(&HD),
            "on none of them: the primary"
        );
        assert_eq!(monitor_of(Rect::new(0, 0, 800, 600), &[]), None);
    }

    #[test]
    fn a_window_smaller_than_its_smallest_size_grows_where_it_is_too_small() {
        assert_eq!(grown_to((400, 900), (500, 560)), Some((500, 900)));
        assert_eq!(grown_to((700, 300), (500, 560)), Some((700, 560)));
    }

    #[test]
    fn a_window_at_least_its_smallest_size_does_not_grow() {
        assert_eq!(grown_to((500, 560), (500, 560)), None);
        assert_eq!(grown_to((1200, 800), (500, 560)), None);
    }
}
