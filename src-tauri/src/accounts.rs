//! Account commands: add Claude accounts, sign them in and out, and set up the Claude adapter.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use goni_agents::claude::{self, LoginEvent, LoginSession};
use goni_core::{Account, Provider};
use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::events::{InstallProgress, LoginProgress};
use crate::state::{AppState, config_dir, with_store};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AccountState {
    Ready,
    SignedOut,
    MissingCli,
    Error,
}

/// Live sign-in state of an account, from the provider's CLI. Not stored.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub account_id: String,
    pub state: AccountState,
    pub email: Option<String>,
    /// e.g. "max", "pro".
    pub plan: Option<String>,
    pub detail: Option<String>,
}

/// What Goni needs installed to run agents.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub claude_cli: bool,
    /// `None` when Node.js is fine, else what is wrong.
    pub node_problem: Option<String>,
    pub adapter_installed: bool,
    pub adapter_version: String,
    pub installing: bool,
}

async fn load_account(state: &AppState, id: String) -> Result<Account, CommandError> {
    with_store(&state.store, move |s| s.get_account(&id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_accounts(state: State<'_, AppState>) -> Result<Vec<Account>, CommandError> {
    with_store(&state.store, |s| s.list_accounts()).await
}

#[tauri::command]
#[specta::specta]
pub async fn account_status(state: State<'_, AppState>, id: String) -> Result<AccountStatus, CommandError> {
    let account = load_account(&state, id).await?;
    let status = match claude::auth_status(&config_dir(&account)).await {
        Ok(auth) if auth.logged_in => AccountStatus {
            account_id: account.id,
            state: AccountState::Ready,
            email: auth.email,
            plan: auth.subscription_type,
            detail: None,
        },
        Ok(_) => AccountStatus {
            account_id: account.id,
            state: AccountState::SignedOut,
            email: None,
            plan: None,
            detail: None,
        },
        Err(claude::ClaudeError::MissingCli) => AccountStatus {
            account_id: account.id,
            state: AccountState::MissingCli,
            email: None,
            plan: None,
            detail: Some(claude::ClaudeError::MissingCli.to_string()),
        },
        Err(error) => AccountStatus {
            account_id: account.id,
            state: AccountState::Error,
            email: None,
            plan: None,
            detail: Some(error.to_string()),
        },
    };
    Ok(status)
}

/// Adds a Claude account. `shared` uses this Mac's existing Claude login (`~/.claude`) instead
/// of a new, separate sign-in.
#[tauri::command]
#[specta::specta]
pub async fn create_account(state: State<'_, AppState>, label: String, shared: bool) -> Result<Account, CommandError> {
    if shared {
        let accounts = with_store(&state.store, |s| s.list_accounts()).await?;
        if accounts.iter().any(|a| a.shared_config) {
            return Err(CommandError::invalid("This Mac's Claude login is already added as an account."));
        }
        return with_store(&state.store, move |s| s.create_account(Provider::Claude, &label, "~/.claude", true)).await;
    }
    let dir = state.account_dir(&uuid::Uuid::now_v7().to_string());
    std::fs::create_dir_all(&dir)
        .map_err(|e| CommandError::internal(format!("could not create the account folder: {e}")))?;
    let dir_text = dir.to_string_lossy().into_owned();
    let created = with_store(&state.store, move |s| s.create_account(Provider::Claude, &label, &dir_text, false)).await;
    if created.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    created
}

#[tauri::command]
#[specta::specta]
pub async fn rename_account(state: State<'_, AppState>, id: String, label: String) -> Result<Account, CommandError> {
    with_store(&state.store, move |s| s.rename_account(&id, &label)).await
}

/// Removes an account no agent uses. A separate sign-in is signed out and its folder deleted;
/// the shared `~/.claude` login is left alone.
#[tauri::command]
#[specta::specta]
pub async fn delete_account(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let account = load_account(&state, id.clone()).await?;
    with_store(&state.store, move |s| s.delete_account(&id)).await?;
    if !account.shared_config {
        let config = config_dir(&account);
        if let Err(error) = claude::logout(&config).await {
            tracing::warn!(%error, "sign-out of a deleted account failed");
        }
        // Only ever delete folders inside Goni's own accounts folder.
        let dir = std::path::PathBuf::from(&account.config_dir);
        if dir.starts_with(state.data_dir.join("accounts")) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
    Ok(())
}

/// Starts `claude auth login` for an account. Output arrives as `LoginProgress` events.
#[tauri::command]
#[specta::specta]
pub async fn start_login(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let account = load_account(&state, id.clone()).await?;
    if let Some(previous) = state.logins.lock().ok().and_then(|mut l| l.remove(&id)) {
        previous.cancel();
    }
    let events_app = app.clone();
    let account_id = id.clone();
    let session = LoginSession::start(&config_dir(&account), move |event| {
        let progress = match event {
            LoginEvent::Line(line) => {
                LoginProgress { account_id: account_id.clone(), line: Some(line), finished: false }
            }
            LoginEvent::Exited { .. } => {
                if let Ok(mut logins) = events_app.state::<AppState>().logins.lock() {
                    logins.remove(&account_id);
                }
                LoginProgress { account_id: account_id.clone(), line: None, finished: true }
            }
        };
        let _ = progress.emit(&events_app);
    })
    .map_err(|e| CommandError::invalid(e.to_string()))?;
    if let Ok(mut logins) = state.logins.lock() {
        logins.insert(id, session);
    }
    Ok(())
}

/// Sends a pasted code (or other answer) to a running login.
#[tauri::command]
#[specta::specta]
pub async fn send_login_input(state: State<'_, AppState>, id: String, text: String) -> Result<(), CommandError> {
    let session: Option<Arc<LoginSession>> = state.logins.lock().ok().and_then(|l| l.get(&id).cloned());
    let session = session.ok_or_else(|| CommandError::invalid("The sign-in has already finished."))?;
    session.send_input(&text).await.map_err(|e| CommandError::internal(e.to_string()))
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_login(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    if let Some(session) = state.logins.lock().ok().and_then(|mut l| l.remove(&id)) {
        session.cancel();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn sign_out_account(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let account = load_account(&state, id).await?;
    claude::logout(&config_dir(&account)).await.map_err(|e| CommandError::invalid(e.to_string()))
}

#[tauri::command]
#[specta::specta]
pub async fn runtime_status(state: State<'_, AppState>) -> Result<RuntimeStatus, CommandError> {
    let node_problem = goni_agents::adapter::check_node().await.err().map(|e| e.to_string());
    Ok(RuntimeStatus {
        claude_cli: claude::find_cli().is_some(),
        node_problem,
        adapter_installed: goni_agents::adapter::installed_entry(&state.runtime_dir()).is_some(),
        adapter_version: goni_agents::adapter::CLAUDE_ADAPTER_VERSION.to_owned(),
        installing: state.installing.load(Ordering::SeqCst),
    })
}

/// Installs the pinned Claude adapter with npm. Output arrives as `InstallProgress` events.
#[tauri::command]
#[specta::specta]
pub async fn install_adapter(app: AppHandle, state: State<'_, AppState>) -> Result<(), CommandError> {
    if state.installing.swap(true, Ordering::SeqCst) {
        return Err(CommandError::invalid("The Claude adapter is already being installed."));
    }
    let runtime_dir = state.runtime_dir();
    tauri::async_runtime::spawn(async move {
        let line_app = app.clone();
        let result = goni_agents::adapter::install(&runtime_dir, move |line| {
            let _ = InstallProgress { line: Some(line), finished: false, error: None }.emit(&line_app);
        })
        .await;
        app.state::<AppState>().installing.store(false, Ordering::SeqCst);
        let error = result.err().map(|e| e.to_string());
        let _ = InstallProgress { line: None, finished: true, error }.emit(&app);
    });
    Ok(())
}

/// Hosts Goni may open in the browser (sign-in pages and install help).
const OPENABLE_HOSTS: &[&str] =
    &["claude.ai", "claude.com", "console.anthropic.com", "platform.claude.com", "nodejs.org", "docs.claude.com"];

/// Opens a sign-in or help page in the default browser. Only https links to known hosts.
#[tauri::command]
#[specta::specta]
pub async fn open_link(url: String) -> Result<(), CommandError> {
    let host = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let allowed = OPENABLE_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}")));
    if !allowed {
        return Err(CommandError::invalid("Goni only opens claude.ai and Anthropic sign-in pages."));
    }
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| CommandError::internal(format!("could not open the browser: {e}")))
}
