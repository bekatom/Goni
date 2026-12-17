//! Runs Goni's agents.
//!
//! - [`env`] finds programs the way the user's shell would (GUI apps start with a bare PATH).
//! - [`acp`] speaks the Agent Client Protocol (JSON-RPC over stdio) to one agent process.
//! - [`account`] signs Claude, ChatGPT and Grok accounts in and out through the providers' CLIs
//!   ([`claude`], [`codex`], [`grok`]); Gemini accounts use an API key in the Keychain ([`gemini`]).
//! - [`adapter`] finds or installs the official Claude and Codex ACP adapters, Gemini CLI and Grok.
//! - [`pool`] keeps one process per agent and one ACP session per room, and turns
//!   protocol traffic into [`pool::RunEvent`]s.
//! - [`usage`] reads the tokens, API-equivalent cost and usage limits the adapters report.

pub mod account;
pub mod acp;
pub mod adapter;
pub mod claude;
pub mod codex;
pub mod env;
mod forget;
pub mod gemini;
pub mod grok;
pub mod pool;
pub mod usage;
