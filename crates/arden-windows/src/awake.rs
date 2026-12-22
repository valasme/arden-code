//! Keeping the computer, and its screen, awake while an agent works (#423, ADR 0111).

// Every call into Windows here is unsafe. Each block says why it is sound.
#![allow(unsafe_code)]

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Power::{
    POWER_REQUEST_TYPE, PowerClearRequest, PowerCreateRequest, PowerRequestDisplayRequired,
    PowerRequestSystemRequired, PowerSetRequest,
};
use windows::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
use windows::Win32::System::Threading::{
    POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
};
use windows::core::{HSTRING, PWSTR};

/// Keeps the computer awake, and its screen when asked to, until it is dropped. Windows ends it
/// with the process, however that ends.
pub struct Hold {
    request: OwnedHandle,
    asked: Vec<POWER_REQUEST_TYPE>,
}

impl Hold {
    fn handle(&self) -> HANDLE {
        HANDLE(self.request.as_raw_handle())
    }
}

/// Keeps the computer from going to sleep by itself, and its screen from turning off when
/// `screen_too`, until the [`Hold`] is dropped. `reason` is what `powercfg /requests` shows.
/// Windows ends the request itself when the person chooses Sleep, presses the power button or
/// closes the lid, and on battery with Modern Standby 5 minutes after it would have slept.
///
/// # Errors
///
/// Returns what Windows said, as text, when it does not take the request.
pub fn hold(screen_too: bool, reason: &str) -> Result<Hold, String> {
    let reason = HSTRING::from(reason);
    let context = REASON_CONTEXT {
        Version: POWER_REQUEST_CONTEXT_VERSION,
        Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
        Reason: REASON_CONTEXT_0 {
            SimpleReasonString: PWSTR(reason.as_ptr().cast_mut()),
        },
    };
    // SAFETY: the context and the text it points to live until the call returns, and Windows copies
    // the text without writing to it.
    let request = unsafe { PowerCreateRequest(&raw const context) }
        .map_err(|error| format!("PowerCreateRequest: {error}"))?;
    let mut hold = Hold {
        // SAFETY: the handle is new and valid, and nothing else owns it.
        request: unsafe { OwnedHandle::from_raw_handle(request.0) },
        asked: Vec::new(),
    };
    let wanted: &[POWER_REQUEST_TYPE] = if screen_too {
        &[PowerRequestSystemRequired, PowerRequestDisplayRequired]
    } else {
        &[PowerRequestSystemRequired]
    };
    for &kind in wanted {
        // SAFETY: the handle is open for as long as `hold` lives.
        unsafe { PowerSetRequest(hold.handle(), kind) }
            .map_err(|error| format!("PowerSetRequest: {error}"))?;
        hold.asked.push(kind);
    }
    Ok(hold)
}

impl Drop for Hold {
    fn drop(&mut self) {
        for &kind in &self.asked {
            // SAFETY: the handle is still open: it closes after this.
            if let Err(error) = unsafe { PowerClearRequest(self.handle(), kind) } {
                tracing::debug!(%error, "a request to stay awake could not be taken back");
            }
        }
    }
}
