//! Runs Goni's agents.
//!
//! - [`env`] finds programs the way the user's shell would (GUI apps start with a bare PATH).
//! - [`acp`] speaks the Agent Client Protocol (JSON-RPC over stdio) to one agent process.
//! - [`claude`] signs Claude accounts in and out through the official `claude` CLI.
//! - [`adapter`] finds or installs the official Claude ACP adapter.
//! - [`pool`] keeps one process per agent and one ACP session per room, and turns
//!   protocol traffic into [`pool::RunEvent`]s.

pub mod acp;
pub mod adapter;
pub mod claude;
pub mod env;
pub mod pool;
