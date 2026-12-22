//! Apps I connected: which, whose, and whether they need me to sign in again.

use goni_core::App;
use rusqlite::{OptionalExtension, Row, params};

use crate::{Result, Store};

/// What the database knows about an app. Keys and tokens are in the Keychain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorRow {
    pub app: App,
    pub label: Option<String>,
    pub folder: Option<String>,
    pub client_id: Option<String>,
    pub connected: bool,
    pub needs_sign_in: bool,
}

impl ConnectorRow {
    pub fn empty(app: App) -> Self {
        Self { app, label: None, folder: None, client_id: None, connected: false, needs_sign_in: false }
    }
}

fn from_row(app: App) -> impl Fn(&Row<'_>) -> rusqlite::Result<ConnectorRow> {
    move |row| {
        Ok(ConnectorRow {
            app,
            label: row.get(0)?,
            folder: row.get(1)?,
            client_id: row.get(2)?,
            connected: row.get(3)?,
            needs_sign_in: row.get(4)?,
        })
    }
}

impl Store {
    /// The app's row, or an empty one if I never connected it.
    pub fn connector(&self, app: App) -> Result<ConnectorRow> {
        Ok(self
            .conn
            .query_row(
                "SELECT label, folder, client_id, connected, needs_sign_in FROM connectors WHERE app = ?1",
                [app.as_str()],
                from_row(app),
            )
            .optional()?
            .unwrap_or_else(|| ConnectorRow::empty(app)))
    }

    pub fn connectors(&self) -> Result<Vec<ConnectorRow>> {
        App::ALL.into_iter().map(|app| self.connector(app)).collect()
    }

    pub fn save_connector(&self, row: &ConnectorRow) -> Result<()> {
        self.conn.execute(
            "INSERT INTO connectors (app, label, folder, client_id, connected, needs_sign_in)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (app) DO UPDATE SET label = ?2, folder = ?3, client_id = ?4, connected = ?5,
                 needs_sign_in = ?6",
            params![row.app.as_str(), row.label, row.folder, row.client_id, row.connected, row.needs_sign_in],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connectors_start_empty_and_are_kept() {
        let store = Store::open_in_memory().unwrap();
        assert!(store.connectors().unwrap().iter().all(|c| !c.connected));
        let row = ConnectorRow {
            label: Some("me@example.com".into()),
            client_id: Some("id".into()),
            connected: true,
            ..ConnectorRow::empty(App::Gmail)
        };
        store.save_connector(&row).unwrap();
        assert_eq!(store.connector(App::Gmail).unwrap(), row);
        let again = ConnectorRow { needs_sign_in: true, ..row };
        store.save_connector(&again).unwrap();
        assert_eq!(store.connectors().unwrap()[0], again);
    }
}
