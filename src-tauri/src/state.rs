//! Shared state behind every command.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use goni_agents::account::{AccountConfig, ConfigDir, LoginSession};
use goni_agents::pool::AgentPool;
use goni_core::{Account, ModelOptions, Provider, TimestampMs};
use goni_store::{Store, StoreError};

use crate::error::CommandError;
use crate::runner::Runs;
use crate::temporary::TemporaryChats;

pub struct AppState {
    pub store: Arc<Mutex<Store>>,
    pub pool: Arc<AgentPool>,
    pub runs: Arc<Runs>,
    /// Chats kept in memory only.
    pub temporary: Arc<TemporaryChats>,
    pub data_dir: PathBuf,
    pub logins: Mutex<HashMap<String, Arc<LoginSession>>>,
    /// Adapters being installed right now.
    pub installing: Mutex<HashSet<Provider>>,
    /// account id → the models its adapter offered, cached until I ask again.
    pub models: Mutex<HashMap<String, ModelOptions>>,
    /// Where agents' `room` tool calls come in; set once the app has started.
    pub bridge: OnceLock<goni_mcp::Bridge>,
    /// Accounts at their plan's usage limit right now.
    pub limits: UsageLimits,
    /// Connected apps, and the changes in them that wait for me.
    pub apps: crate::apps::Apps,
    /// Goni on my phones.
    pub phones: crate::phones::Phones,
}

/// How long an account counts as limited when its error does not say when the limit ends.
const UNKNOWN_LIMIT_MS: TimestampMs = 60 * 60 * 1000;

/// When an account's usage limit ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limit {
    pub until: TimestampMs,
    /// Whether the provider said when (otherwise `until` is a guess).
    pub known: bool,
}

/// Accounts at their usage limit, learned from agents' errors. Not stored: a restart forgets them.
#[derive(Debug, Default)]
pub struct UsageLimits(Mutex<HashMap<String, Limit>>);

impl UsageLimits {
    pub fn mark(&self, account_id: &str, until: Option<TimestampMs>, now: TimestampMs) -> Limit {
        let limit = match until {
            Some(until) if until > now => Limit { until, known: true },
            _ => Limit { until: now + UNKNOWN_LIMIT_MS, known: false },
        };
        if let Ok(mut map) = self.0.lock() {
            map.insert(account_id.to_owned(), limit);
        }
        limit
    }

    /// Forgets a limit (the account just answered).
    pub fn clear(&self, account_id: &str) -> bool {
        self.0.lock().map(|mut map| map.remove(account_id).is_some()).unwrap_or(false)
    }

    /// The account's limit, if it has not ended yet.
    pub fn get(&self, account_id: &str, now: TimestampMs) -> Option<Limit> {
        let mut map = self.0.lock().ok()?;
        match map.get(account_id) {
            Some(limit) if limit.until > now => Some(*limit),
            Some(_) => {
                map.remove(account_id);
                None
            }
            None => None,
        }
    }
}

impl AppState {
    pub fn new(store: Store, data_dir: PathBuf, apps: crate::apps::Apps) -> Self {
        Self {
            store: Arc::new(Mutex::new(store)),
            pool: Arc::new(AgentPool::new()),
            runs: Arc::default(),
            temporary: Arc::default(),
            data_dir,
            logins: Mutex::default(),
            installing: Mutex::default(),
            models: Mutex::default(),
            bridge: OnceLock::new(),
            limits: UsageLimits::default(),
            apps,
            phones: crate::phones::Phones::default(),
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
    AccountConfig::new(&account.id, account.provider, dir)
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
