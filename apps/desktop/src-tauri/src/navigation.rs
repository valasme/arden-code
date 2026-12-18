//! Keeps the window on the app's own pages.
//!
//! A link in an agent's reply must never turn the app's window into a browser: the page would be
//! the internet's, with the power of the app's own commands. Links are opened by the system, in
//! the default browser, instead (`open_link`), on Windows and on Linux. This is the second lock
//! behind the page's own handling.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Url};

/// Whether the address is one of the app's own pages. `dev_server` is the app's configured
/// development server (`build.devUrl`), whose pages are the app's in a debug build only.
fn is_own_page(url: &Url, dev_server: Option<&Url>) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost" | "ipc.localhost") => true,
            Some("localhost") => {
                cfg!(debug_assertions) && dev_server.is_some_and(|dev| dev.origin() == url.origin())
            }
            _ => false,
        },
        "about" => url.as_str() == "about:blank",
        _ => false,
    }
}

/// A plugin that refuses every navigation away from the app's own pages.
#[must_use]
pub fn guard() -> TauriPlugin<tauri::Wry> {
    Builder::new("navigation-guard")
        .on_navigation(|webview, url| {
            let allowed = is_own_page(url, webview.app_handle().config().build.dev_url.as_ref());
            if !allowed {
                tracing::warn!(
                    scheme = url.scheme(),
                    "a navigation away from the app was refused"
                );
            }
            allowed
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(address: &str) -> Url {
        Url::parse(address).expect("an address")
    }

    fn own(address: &str) -> bool {
        is_own_page(&url(address), Some(&url("http://localhost:1420")))
    }

    #[test]
    fn the_apps_own_pages_are_allowed() {
        assert!(own("http://tauri.localhost/"));
        assert!(own("http://tauri.localhost/settings/general"));
        assert!(own("https://tauri.localhost/"));
        assert!(own("tauri://localhost/"));
        assert!(own("about:blank"));
    }

    #[test]
    fn the_development_server_is_allowed_in_a_debug_build_only() {
        assert_eq!(own("http://localhost:1420/"), cfg!(debug_assertions));
        assert!(!own("http://localhost:8080/"));
    }

    // `pnpm check:dev-restart` runs its own dev server on a port of its own.
    #[test]
    fn the_development_server_is_the_one_the_app_was_configured_with() {
        let dev = url("http://localhost:5199");
        assert_eq!(
            is_own_page(&url("http://localhost:5199/settings"), Some(&dev)),
            cfg!(debug_assertions)
        );
        assert!(!is_own_page(&url("http://localhost:1420/"), Some(&dev)));
        assert!(!is_own_page(&url("https://localhost:5199/"), Some(&dev)));
        assert!(!is_own_page(&url("http://localhost:1420/"), None));
    }

    #[test]
    fn everything_else_is_refused() {
        assert!(!own("https://example.com/"));
        assert!(!own("http://tauri.localhost.evil.example/"));
        assert!(!own("http://evil.example/tauri.localhost"));
        assert!(!own("file:///C:/Windows/notepad.exe"));
        assert!(!own("javascript:alert(1)"));
        assert!(!own("data:text/html,hi"));
        assert!(!own("about:srcdoc"));
        assert!(!own("mailto:hello@example.com"));
    }
}
