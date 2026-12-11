//! Windows 11's Snap Layouts on the app's own Maximize button (ADR 0009).
//!
//! Windows offers its layouts when the pointer rests on a window's Maximize button, and it finds the
//! button by asking the window under the pointer what is there (`WM_NCHITTEST`). The app draws its
//! title bar in the page, so that window is the web engine's, and it answers "the client area". An
//! overlay is a small window of the app's own, placed over the page's Maximize button, that answers
//! "a Maximize button" (`HTMAXBUTTON`).

// This module is a Win32 window: every call into Windows is unsafe. Each block says why it is sound.
#![allow(unsafe_code)]

use std::cell::Cell;
use std::ffi::c_void;
use std::rc::Rc;
use std::sync::OnceLock;

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{GetStockObject, HBRUSH, NULL_BRUSH};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    ReleaseCapture, SetCapture, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, GWLP_USERDATA, GetClientRect, GetWindowLongPtrW,
    GetWindowThreadProcessId, HTMAXBUTTON, HWND_TOP, IDC_ARROW, LoadCursorW, MA_NOACTIVATE,
    RegisterClassExW, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SetWindowLongPtrW, SetWindowPos,
    ShowWindow, WINDOW_EX_STYLE, WM_CAPTURECHANGED, WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_NCDESTROY,
    WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE,
    WM_NCMOUSEMOVE, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS,
};
use windows::core::{PCWSTR, w};

const CLASS_NAME: PCWSTR = w!("ArdenCodeMaximizeOverlay");

/// Where the page's Maximize button is: physical pixels from the top left of the window's client
/// area, which is where the page starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// How the page's Maximize button should look. The overlay takes the button's pointer input, so the
/// page cannot see the pointer on it; the overlay says instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Look {
    Normal,
    Hover,
    Pressed,
}

/// What the overlay tells the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// The button should now look like this.
    Look(Look),
    /// The button was clicked: pressed, and released on it.
    Click,
}

/// What the overlay keeps between the messages Windows sends it.
struct State {
    on_event: Box<dyn Fn(Event)>,
    look: Cell<Look>,
    /// Whether Windows will say when the pointer leaves. Asked once per visit, not on every move.
    tracking: Cell<bool>,
    /// Whether the button went down on the overlay and has not been released yet.
    pressed: Cell<bool>,
}

impl State {
    /// Tells the app how the button should look, when that changed.
    fn show(&self, look: Look) {
        if self.look.replace(look) != look {
            (self.on_event)(Event::Look(look));
        }
    }
}

/// The state of an overlay window, while it exists. The window holds one reference to it, which it
/// gives up as it goes away (`WM_NCDESTROY`); each caller gets one of its own, so the state outlives
/// a message whose handling destroys the window midway, as the app may do when it is told something.
fn state(window: HWND) -> Option<Rc<State>> {
    // SAFETY: the value is either 0 or the pointer `MaximizeOverlay::new` took from `Rc::into_raw`,
    // whose reference the window holds until `WM_NCDESTROY` clears the value. Only the window's own
    // thread calls this, so the reference cannot be given up between reading and counting it.
    unsafe {
        let pointer = GetWindowLongPtrW(window, GWLP_USERDATA) as *const State;
        if pointer.is_null() {
            return None;
        }
        Rc::increment_strong_count(pointer);
        Some(Rc::from_raw(pointer))
    }
}

/// Whether this thread is the window's, the only one that may touch its state.
fn on_its_thread(window: HWND) -> bool {
    // SAFETY: both calls only read; a window that is gone has no thread, which is never this one.
    unsafe { GetWindowThreadProcessId(window, None) == GetCurrentThreadId() }
}

/// Ends what the pointer was doing on the overlay, without a click: a press lets go of the pointer,
/// and Windows' watch for it leaving is forgotten, to be asked for again on its next visit.
fn let_go(state: &State) {
    state.tracking.set(false);
    // Cleared first: letting go of the pointer sends `WM_CAPTURECHANGED`, which must not see a press.
    if state.pressed.replace(false) {
        // SAFETY: only this thread's window holds the pointer, if any window does.
        let _ = unsafe { ReleaseCapture() };
    }
}

/// Asks Windows to say when the pointer leaves the overlay (`WM_NCMOUSELEAVE`). Answers whether it
/// will: if not, it is asked again on the pointer's next move.
fn track_leaving(window: HWND) -> bool {
    let mut request = TRACKMOUSEEVENT {
        cbSize: u32::try_from(size_of::<TRACKMOUSEEVENT>()).unwrap_or(u32::MAX),
        dwFlags: TME_LEAVE | TME_NONCLIENT,
        hwndTrack: window,
        dwHoverTime: 0,
    };
    // SAFETY: the structure is fully initialized and names a window of this thread; one that is gone
    // makes the call fail.
    unsafe { TrackMouseEvent(&raw mut request) }.is_ok()
}

/// The overlay over the page's Maximize button. It belongs to its parent window and goes away with it.
pub struct MaximizeOverlay {
    window: isize,
}

impl MaximizeOverlay {
    /// Makes the overlay inside `parent`, hidden until it is placed. `on_event` is called on the
    /// window's thread, from inside its message handling; it may destroy the overlay, or its parent,
    /// there and then, and the overlay ends the message without touching what went with it.
    ///
    /// # Errors
    ///
    /// Returns an error when Windows cannot make the window, for example because `parent` is not one.
    pub fn new(parent: isize, on_event: impl Fn(Event) + 'static) -> windows::core::Result<Self> {
        register_class()?;
        // SAFETY: the class is registered above, the parent handle is checked by Windows (an invalid
        // one makes the call fail), and no creation parameter is passed.
        let window = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                CLASS_NAME,
                PCWSTR::null(),
                WS_CHILD | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                Some(HWND(parent as *mut c_void)),
                None,
                Some(GetModuleHandleW(None)?.into()),
                None,
            )?
        };
        let state = Rc::new(State {
            on_event: Box::new(on_event),
            look: Cell::new(Look::Normal),
            tracking: Cell::new(false),
            pressed: Cell::new(false),
        });
        // SAFETY: the window was just made on this thread. It gives up its reference to the state as
        // it is destroyed (`WM_NCDESTROY`), and only this thread reads it.
        unsafe { SetWindowLongPtrW(window, GWLP_USERDATA, Rc::into_raw(state) as isize) };
        Ok(Self {
            window: window.0 as isize,
        })
    }

    /// The overlay's window handle.
    #[must_use]
    pub const fn handle(&self) -> isize {
        self.window
    }

    /// Puts the overlay over `area`, above the page, or hides it when there is no button to cover.
    /// Hidden, it lets go of the pointer a press held, and the button looks normal again. Called on
    /// the overlay's thread, as the app's commands are.
    ///
    /// # Errors
    ///
    /// Returns an error when Windows cannot move the window.
    pub fn place(&self, area: Option<Area>) -> windows::core::Result<()> {
        let Some(area) = area else {
            if on_its_thread(self.hwnd())
                && let Some(state) = state(self.hwnd())
            {
                let_go(&state);
                state.show(Look::Normal);
            }
            // SAFETY: the overlay is a live window. The result only says whether it was visible.
            let _ = unsafe { ShowWindow(self.hwnd(), SW_HIDE) };
            return Ok(());
        };
        // SAFETY: the overlay is a live window; the web engine's window is made before it, so it is
        // raised above that one on every move.
        unsafe {
            SetWindowPos(
                self.hwnd(),
                Some(HWND_TOP),
                area.x,
                area.y,
                area.width,
                area.height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
        }
    }

    fn hwnd(&self) -> HWND {
        HWND(self.window as *mut c_void)
    }
}

/// Registers the overlay's window class, once for the whole process.
fn register_class() -> windows::core::Result<()> {
    static REGISTERED: OnceLock<windows::core::Result<()>> = OnceLock::new();
    REGISTERED
        .get_or_init(|| {
            // SAFETY: the structure is fully initialized, the procedure has the signature Windows
            // calls, and the stock hollow brush and arrow cursor are never freed.
            unsafe {
                let class = WNDCLASSEXW {
                    cbSize: u32::try_from(size_of::<WNDCLASSEXW>()).unwrap_or(u32::MAX),
                    lpfnWndProc: Some(window_procedure),
                    hInstance: GetModuleHandleW(None)?.into(),
                    hCursor: LoadCursorW(None, IDC_ARROW)?,
                    // The overlay never paints, so the page's button shows through it.
                    hbrBackground: HBRUSH(GetStockObject(NULL_BRUSH).0),
                    lpszClassName: CLASS_NAME,
                    ..Default::default()
                };
                if RegisterClassExW(&raw const class) == 0 {
                    return Err(windows::core::Error::from_thread());
                }
            }
            Ok(())
        })
        .clone()
}

extern "system" fn window_procedure(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        // Wherever the pointer is on the overlay, it is on a Maximize button.
        WM_NCHITTEST => return answer(HTMAXBUTTON),
        // A press does not make the overlay active, so the page keeps the keyboard focus. Maximizing
        // or restoring the window activates it anyway.
        WM_MOUSEACTIVATE => return answer(MA_NOACTIVATE),
        // Both go on to Windows as well, which shows its layouts from them.
        WM_NCMOUSEMOVE => {
            if let Some(state) = state(window) {
                if !state.tracking.get() {
                    state.tracking.set(track_leaving(window));
                }
                state.show(Look::Hover);
            }
        }
        WM_NCMOUSELEAVE => {
            if let Some(state) = state(window) {
                state.tracking.set(false);
                if !state.pressed.get() {
                    state.show(Look::Normal);
                }
            }
        }
        // Never passed on: for a press on a Maximize button, Windows would wait in a loop of its own
        // for the release and then maximize the overlay itself.
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
            if let Some(state) = state(window) {
                state.pressed.set(true);
                // Holding the pointer sends the release here wherever it happens.
                // SAFETY: the overlay is a live window of this thread.
                unsafe { SetCapture(window) };
                state.show(Look::Pressed);
            }
            return LRESULT(0);
        }
        WM_LBUTTONUP | WM_NCLBUTTONUP => {
            if let Some(state) = state(window) {
                release(
                    window,
                    &state,
                    message == WM_NCLBUTTONUP || contains(window, lparam),
                );
            }
            return LRESULT(0);
        }
        // Something else took the pointer, such as Alt+Tab: the press is over, without a click.
        WM_CAPTURECHANGED => {
            if let Some(state) = state(window)
                && state.pressed.replace(false)
            {
                state.show(Look::Normal);
            }
        }
        WM_NCDESTROY => {
            if let Some(state) = state(window) {
                let_go(&state);
            }
            free_state(window);
        }
        _ => {}
    }
    // SAFETY: Windows calls this with a valid window and message, which are passed on unchanged.
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}

/// Ends a press: a click when the pointer was released on the overlay.
fn release(window: HWND, state: &State, on_it: bool) {
    // Cleared first: letting go of the pointer sends `WM_CAPTURECHANGED`, which must not see a press.
    if !state.pressed.replace(false) {
        return;
    }
    // SAFETY: only this thread's window holds the pointer, if any window does.
    let _ = unsafe { ReleaseCapture() };
    if on_it {
        state.show(Look::Hover);
        // Holding the pointer ended the watch for it leaving. Asked again, Windows says at once if it
        // has already gone, for example because the window was maximized under it.
        state.tracking.set(track_leaving(window));
        (state.on_event)(Event::Click);
    } else {
        state.tracking.set(false);
        state.show(Look::Normal);
    }
}

/// Whether the point of a client-area message, such as a release, is on the overlay.
fn contains(window: HWND, lparam: LPARAM) -> bool {
    let (x, y) = point(lparam);
    let mut area = RECT::default();
    // SAFETY: the overlay is a live window and `area` is a place for the answer.
    if unsafe { GetClientRect(window, &raw mut area) }.is_err() {
        return false;
    }
    (area.left..area.right).contains(&x) && (area.top..area.bottom).contains(&y)
}

/// A number Windows expects as the answer to a message. The ones used here are small.
fn answer(value: u32) -> LRESULT {
    LRESULT(isize::try_from(value).unwrap_or_default())
}

/// The point of a message: its low and high words, taken bit for bit as the signed numbers they are.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss
)]
fn point(lparam: LPARAM) -> (i32, i32) {
    let x = lparam.0 as u16 as i16;
    let y = (lparam.0 >> 16) as u16 as i16;
    (i32::from(x), i32::from(y))
}

/// Gives up the window's reference to its state as it goes away. The state is freed once no message
/// still being handled holds it.
fn free_state(window: HWND) {
    // SAFETY: the value is either 0 or the pointer `MaximizeOverlay::new` took from `Rc::into_raw`,
    // and it is cleared before the reference is given up, so nothing can count it afterwards.
    unsafe {
        let pointer = SetWindowLongPtrW(window, GWLP_USERDATA, 0) as *const State;
        if !pointer.is_null() {
            drop(Rc::from_raw(pointer));
        }
    }
}
