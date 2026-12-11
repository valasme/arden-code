//! Projects, sessions and the agents that answer in them (plan sections 5.7 and 5.8, ADR 0016).
//!
//! A [`store::SessionStore`] holds the projects and their sessions in memory, and keeps them in a
//! file between starts (ADR 0035). An
//! [`driver::AgentDriver`] answers a message by producing [`model::TurnEvent`]s, which the store
//! applies and the UI receives. The only driver so far is the [`demo::DemoDriver`].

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
