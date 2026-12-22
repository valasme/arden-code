//! Linux integration for Arden Code (ADR 0057).
//!
//! What can be read from plain files and the environment is built and tested everywhere; what
//! needs Linux itself, such as `/proc` and GTK, is built on Linux only.

#[cfg(target_os = "linux")]
pub mod awake;
pub mod desktop_entry;
pub mod preferences;
pub mod process;
#[cfg(target_os = "linux")]
pub mod session_bus;
#[cfg(target_os = "linux")]
pub mod single_instance;
pub mod system;
#[cfg(all(test, target_os = "linux"))]
mod test_bus;
