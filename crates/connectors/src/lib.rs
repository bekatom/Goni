//! Connects Goni to other apps on my behalf: Gmail and Google Calendar through Google's MCP
//! servers, Slack through Slack's, and Obsidian through the files of its vault.
//!
//! Sign-ins stay in this process and the macOS Keychain. Agents only ever name a tool and its
//! arguments; what they may do, and what waits for my approval, is decided by the app.

mod hub;
mod mail;
mod oauth;
pub mod obsidian;
mod remote;
mod secrets;

use goni_core::App;
use serde_json::Value;

pub use hub::{Connectors, setup_page};
pub use mail::{Draft, SEND_DRAFT};
pub use oauth::Client;
pub use remote::{Answer, Approval, Choice, Outcome};
pub use secrets::Secrets;

#[derive(Debug, thiserror::Error)]
pub enum ConnectError {
    #[error("{} is not connected. The person can connect it on Goni's Connectors page.", .0.name())]
    NotConnected(App),
    #[error("The sign-in to {} no longer works. The person has to connect it again on Goni's Connectors page.", .0.name())]
    SignInAgain(App),
    #[error("{0}")]
    SignIn(String),
    #[error("Could not reach {}: {reason}", app.name())]
    Network { app: App, reason: String },
    #[error("{} refused: {reason}", app.name())]
    Refused { app: App, reason: String },
    #[error("{0}")]
    Invalid(String),
    #[error("Keychain: {0}")]
    Keychain(String),
}

impl ConnectError {
    pub(crate) fn network(app: App, reason: impl Into<String>) -> Self {
        Self::Network { app, reason: reason.into() }
    }

    pub(crate) fn refused(app: App, reason: impl Into<String>) -> Self {
        Self::Refused { app, reason: reason.into() }
    }
}

/// Something an app can do for an agent.
#[derive(Debug, Clone, PartialEq)]
pub struct Tool {
    pub name: String,
    pub description: String,
    /// JSON Schema of its arguments.
    pub schema: Value,
    /// Changes something, so it waits for my approval.
    pub writes: bool,
}

impl Tool {
    /// One line for a list of tools: name, arguments (`*` marks required ones) and its first sentence.
    pub fn summary(&self) -> String {
        let required: Vec<&str> =
            self.schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let args: Vec<String> = self.schema["properties"]
            .as_object()
            .into_iter()
            .flat_map(|map| map.keys())
            .map(|key| if required.contains(&key.as_str()) { format!("{key}*") } else { key.clone() })
            .collect();
        let line = self.description.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
        let first = line.split_inclusive(". ").next().unwrap_or(line).trim();
        let asks = if self.writes { " [asks the person first]" } else { "" };
        format!("- {}({}){asks}: {first}", self.name, args.join(", "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn summaries_name_arguments_and_say_what_asks() {
        let tool = Tool {
            name: "send".into(),
            description: "\nSends mail. More words.".into(),
            schema: json!({ "properties": { "body": {}, "to": {} }, "required": ["to"] }),
            writes: true,
        };
        assert_eq!(tool.summary(), "- send(body, to*) [asks the person first]: Sends mail.");
    }
}
