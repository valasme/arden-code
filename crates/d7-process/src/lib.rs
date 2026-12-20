//! Starting and supervising other programs (plan section 5.8, ADR 0017).
//!
//! Agents are programs Arden Code does not control, started with text that comes from the person
//! and from the agents themselves. This crate is the one place that starts them:
//!
//! - [`resolve`] finds a program on `PATH`, on Windows preferring a real `.exe` over a script
//!   wrapper;
//! - [`command`] refuses to hand untrusted text to a `.cmd` or `.bat` wrapper, where Windows would
//!   read it as commands;
//! - [`job`] ends every child with Arden Code;
//! - [`supervisor`] gives each child its own log file.
//!
//! How surely a child ends with the app differs by platform; [`job`] has the details:
//!
//! - **Windows:** every child, and everything it starts, is in a Job Object, which Windows ends
//!   when Arden Code ends, however it ends: closed, crashed or ended from Task Manager.
//! - **Linux:** each child leads a process group of its own, and the kernel kills it when Arden
//!   Code ends, however it ends (ADR 0058). What the child started is killed with it when Arden
//!   Code ends normally or is told to stop, but not when Arden Code itself is killed with
//!   `SIGKILL`, and never what left the child's group on purpose.

pub mod command;
pub mod job;
pub mod resolve;
pub mod supervisor;
