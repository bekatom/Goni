//! Apps agents can be connected to (Gmail, Google Calendar, Obsidian, Slack), and how much of
//! each an agent may use.

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum App {
    Gmail,
    Calendar,
    Obsidian,
    Slack,
}

impl App {
    pub const ALL: [App; 4] = [App::Gmail, App::Calendar, App::Obsidian, App::Slack];

    /// The apps Goni offers now. Gmail and Calendar are built but wait for a Google app registered
    /// for Goni, so nobody has to make their own (PLAN.md, "Google app for Goni"): add them here then.
    pub const OFFERED: [App; 2] = [App::Obsidian, App::Slack];

    pub fn offered(self) -> bool {
        App::OFFERED.contains(&self)
    }

    /// Its id in the database and in agents' tool calls.
    pub fn as_str(self) -> &'static str {
        match self {
            App::Gmail => "gmail",
            App::Calendar => "calendar",
            App::Obsidian => "obsidian",
            App::Slack => "slack",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            App::Gmail => "Gmail",
            App::Calendar => "Google Calendar",
            App::Obsidian => "Obsidian",
            App::Slack => "Slack",
        }
    }

    pub fn parse(text: &str) -> Option<App> {
        let text = text.trim().to_ascii_lowercase();
        App::ALL.into_iter().find(|app| app.as_str() == text || app.name().to_ascii_lowercase() == text)
    }
}

/// How much of an app an agent may use. Changes always wait for my approval.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AppLevel {
    #[default]
    Off,
    Read,
    /// Read, and make changes I approve one by one.
    Write,
}

/// An agent's access to each app. A new agent has none.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct AppAccess {
    pub gmail: AppLevel,
    pub calendar: AppLevel,
    pub obsidian: AppLevel,
    pub slack: AppLevel,
}

impl AppAccess {
    pub fn level(&self, app: App) -> AppLevel {
        match app {
            App::Gmail => self.gmail,
            App::Calendar => self.calendar,
            App::Obsidian => self.obsidian,
            App::Slack => self.slack,
        }
    }

    /// The apps that are not off.
    pub fn allowed(&self) -> impl Iterator<Item = (App, AppLevel)> + '_ {
        App::OFFERED.into_iter().map(|app| (app, self.level(app))).filter(|(_, level)| *level != AppLevel::Off)
    }

    pub fn any(&self) -> bool {
        self.allowed().next().is_some()
    }
}

/// An app as the Connectors page shows it. Never carries a key or token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    pub app: App,
    pub connected: bool,
    /// Whose it is: an email address, a workspace, a vault's folder.
    pub label: Option<String>,
    /// The sign-in stopped working: connect again.
    pub needs_sign_in: bool,
    /// The client ID saved for it (not a secret), to connect again without typing it.
    pub client_id: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn access_is_off_unless_given() {
        let access: AppAccess = serde_json::from_str(r#"{"slack":"read"}"#).unwrap();
        assert_eq!(access.allowed().collect::<Vec<_>>(), [(App::Slack, AppLevel::Read)]);
        assert!(access.any() && !AppAccess::default().any());
        assert!(AppLevel::Write > AppLevel::Read && AppLevel::Read > AppLevel::Off);
    }

    #[test]
    fn apps_are_found_by_id_or_name() {
        assert_eq!(App::parse(" Gmail "), Some(App::Gmail));
        assert_eq!(App::parse("google calendar"), Some(App::Calendar));
        assert_eq!(App::parse("teams"), None);
    }
}
