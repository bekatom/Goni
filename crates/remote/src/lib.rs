//! Goni on the phone. The phone is a remote for Goni on this Mac: it pairs by scanning a code,
//! talks over an encrypted connection, and may ask only for what [`protocol::Ask`] lists.
//!
//! This crate knows nothing of Tauri or the database: [`Host`] is what it needs from the app.

mod keys;
pub mod protocol;
mod server;

pub use keys::{MacKey, PAIRING_TIME, PairingCode, qr_svg};
pub use server::{Host, Listening, Remote, RemoteError};
