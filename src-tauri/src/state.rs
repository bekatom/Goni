//! Shared state behind every command.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use goni_agents::account::{AccountConfig, ConfigDir, LoginSession};
use goni_agents::pool::AgentPool;
use goni_core::{Account, ModelChoice, Provider};
use goni_store::{Store, StoreError};

use crate::error::CommandError;
use crate::runner::Runs;

pub struct AppState {
    pub store: Arc<Mutex<Store>>,
    pub pool: Arc<AgentPool>,
    pub runs: Arc<Runs>,
    pub data_dir: PathBuf,
    pub logins: Mutex<HashMap<String, Arc<LoginSession>>>,
    /// Adapters being installed right now.
    pub installing: Mutex<HashSet<Provider>>,
    /// account id → the models its adapter offered, cached until I ask again.
    pub models: Mutex<HashMap<String, Vec<ModelChoice>>>,
    /// Where agents' `room` tool calls come in; set once the app has started.
    pub bridge: OnceLock<goni_mcp::Bridge>,
}

impl AppState {
    pub fn new(store: Store, data_dir: PathBuf) -> Self {
        Self {
            store: Arc::new(Mutex::new(store)),
            pool: Arc::new(AgentPool::new()),
            runs: Arc::default(),
            data_dir,
            logins: Mutex::default(),
            installing: Mutex::default(),
            models: Mutex::default(),
            bridge: OnceLock::new(),
        }
    }

    /// Folder for Goni-managed runtimes (the Claude and Codex adapters).
    pub fn runtime_dir(&self) -> PathBuf {
        self.data_dir.join("runtimes")
    }

    /// Folder for a new account's provider config.
    pub fn account_dir(&self, account_id: &str) -> PathBuf {
        self.data_dir.join("accounts").join(account_id)
    }
}

/// Runs `f` with the store on a blocking thread, so SQLite never stalls the UI thread.
pub async fn with_store<T, F>(store: &Arc<Mutex<Store>>, f: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(&Store) -> Result<T, StoreError> + Send + 'static,
{
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = store.lock().map_err(|_| CommandError::internal("store lock poisoned"))?;
        f(&guard).map_err(CommandError::from)
    })
    .await
    .map_err(|e| CommandError::internal(format!("store task failed: {e}")))?
}

pub fn account_config(account: &Account) -> AccountConfig {
    let dir =
        if account.shared_config { ConfigDir::Shared } else { ConfigDir::Dir(PathBuf::from(&account.config_dir)) };
    AccountConfig { provider: account.provider, dir }
}

/// `~/x` → `$HOME/x`.
pub fn expand_home(path: &str) -> PathBuf {
    let path = path.trim();
    match (path.strip_prefix("~/"), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) => Path::new(&home).join(rest),
        _ if path == "~" => std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(path)),
        _ => PathBuf::from(path),
    }
}
