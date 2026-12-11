//! Claude, the first real agent (ADR 0038, ADR 0039): Arden Code runs the person's own Claude Code
//! (`claude`) and speaks its protocol over its input and output.

mod approval;
mod background;
pub mod catalog;
pub mod configuration;
pub mod context;
pub mod driver;
pub mod launch;
mod lines;
pub mod locate;
mod plan;
pub mod plugins;
pub mod protocol;
mod question;
mod queue;
mod reply;
mod rewind;
pub mod usage;

#[cfg(test)]
mod script;
#[cfg(test)]
mod tests;
