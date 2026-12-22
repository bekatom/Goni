//! Where sign-ins are kept: the macOS Keychain, in entries that only Goni may read without the
//! person being asked. (Entries made by the `security` command can be read by any program that
//! runs it, an agent's terminal included, so Goni talks to the Keychain directly.)

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::ConnectError;

/// The Keychain service of connector sign-ins; the entry's account is the app's id.
const SERVICE: &str = "dev.goni.desktop.connectors";

/// An app's sign-in. `Debug` hides it, so it can't end up in a log by accident.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Tokens {
    pub access: String,
    pub refresh: Option<String>,
    /// When `access` ends, in milliseconds since 1970; `None` if the app didn't say.
    pub expires_at: Option<i64>,
}

impl fmt::Debug for Tokens {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Tokens(hidden)")
    }
}

#[derive(Clone)]
pub enum Secrets {
    Keychain,
    /// Kept in memory, for tests.
    Memory(Arc<Mutex<HashMap<String, String>>>),
}

impl Secrets {
    pub fn memory() -> Self {
        Self::Memory(Arc::default())
    }

    pub async fn read(&self, entry: &str) -> Result<Option<String>, ConnectError> {
        match self {
            Self::Memory(map) => Ok(map.lock().ok().and_then(|m| m.get(entry).cloned())),
            Self::Keychain => {
                let entry = entry.to_owned();
                blocking(move || keychain::read(SERVICE, &entry)).await
            }
        }
    }

    pub async fn save(&self, entry: &str, value: String) -> Result<(), ConnectError> {
        match self {
            Self::Memory(map) => {
                if let Ok(mut m) = map.lock() {
                    m.insert(entry.to_owned(), value);
                }
                Ok(())
            }
            Self::Keychain => {
                let entry = entry.to_owned();
                blocking(move || keychain::save(SERVICE, &entry, &value)).await
            }
        }
    }

    /// Deletes an entry; none is not an error.
    pub async fn delete(&self, entry: &str) -> Result<(), ConnectError> {
        match self {
            Self::Memory(map) => {
                if let Ok(mut m) = map.lock() {
                    m.remove(entry);
                }
                Ok(())
            }
            Self::Keychain => {
                let entry = entry.to_owned();
                blocking(move || keychain::delete(SERVICE, &entry)).await
            }
        }
    }
}

/// macOS may ask the person before it answers, so this never runs on an async thread.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, ConnectError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| ConnectError::Keychain(e.to_string()))?
        .map_err(ConnectError::Keychain)
}

#[cfg(target_os = "macos")]
mod keychain {
    use security_framework::passwords;

    /// `errSecItemNotFound`.
    const NOT_FOUND: i32 = -25300;

    pub fn read(service: &str, entry: &str) -> Result<Option<String>, String> {
        match passwords::get_generic_password(service, entry) {
            Ok(bytes) => Ok(String::from_utf8(bytes).ok()),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn save(service: &str, entry: &str, value: &str) -> Result<(), String> {
        passwords::set_generic_password(service, entry, value.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn delete(service: &str, entry: &str) -> Result<(), String> {
        match passwords::delete_generic_password(service, entry) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == NOT_FOUND => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod keychain {
    const ONLY_MAC: &str = "Goni keeps sign-ins in the macOS Keychain, which this computer does not have.";

    pub fn read(_: &str, _: &str) -> Result<Option<String>, String> {
        Err(ONLY_MAC.into())
    }
    pub fn save(_: &str, _: &str, _: &str) -> Result<(), String> {
        Err(ONLY_MAC.into())
    }
    pub fn delete(_: &str, _: &str) -> Result<(), String> {
        Err(ONLY_MAC.into())
    }
}
