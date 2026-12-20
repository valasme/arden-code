//! Projects, sessions and the agents that answer in them (plan sections 5.7 and 5.8, ADR 0016).
//!
//! A [`store::SessionStore`] holds the projects and their sessions in memory, and keeps them in a
//! file between starts (ADR 0035). An
//! [`driver::AgentDriver`] answers a message by producing [`model::TurnEvent`]s, which the store
//! applies and the UI receives. There is one driver for each [`model::AgentKind`]: Claude's, in
//! [`claude`], which runs the person's own Claude Code (ADR 0038), and the [`demo::DemoDriver`], a
//! local preview that runs no program.
//!
//! Finding the installed programs is apart from that: [`detect`] looks for each [`detect::AgentCli`],
//! Codex's included, and [`git_clis`] for Git and the host CLIs, to show what is installed. A program
//! found there has a session driver only when it is an agent above; Codex has none yet.

pub mod background;
pub mod changes;
pub mod claude;
pub mod context_window;
mod database;
pub mod demo;
pub mod detect;
pub mod driver;
pub mod files;
pub mod folders;
pub mod git_clis;
pub mod model;
pub mod playground;
pub mod rewind;
pub mod store;
#[cfg(test)]
mod test_support;
pub mod usage;
