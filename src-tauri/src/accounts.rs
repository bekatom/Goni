//! Account commands: add Claude and ChatGPT accounts, sign them in and out, set up each
//! provider's adapter, and list the models an account offers.

use std::sync::Arc;

use goni_agents::account::{self, AuthError, LoginEvent, LoginSession};
use goni_agents::adapter;
use goni_agents::claude;
use goni_core::{Account, ModelOptions, Provider};
use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::events::{InstallProgress, LoginProgress};
use crate::state::{AppState, account_config, with_store};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AccountState {
    Ready,
    SignedOut,
    MissingCli,
    /// Signed in, but at its plan's usage limit.
    Limited,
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
    /// How it is signed in, when the CLI says, e.g. "ChatGPT".
    pub method: Option<String>,
    pub detail: Option<String>,
    /// While `Limited`: when the limit ends, if the provider said.
    #[specta(type = Option<specta_typescript::Number>)]
    pub limited_until: Option<goni_core::TimestampMs>,
}

/// One provider's adapter.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AdapterStatus {
    pub provider: Provider,
    pub installed: bool,
    pub version: String,
    pub installing: bool,
}

/// What Goni needs installed to run agents.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    /// Claude accounts need Claude Code; ChatGPT accounts use the CLI bundled with their adapter.
    pub claude_cli: bool,
    /// `None` when Node.js is fine, else what is wrong.
    pub node_problem: Option<String>,
    pub adapters: Vec<AdapterStatus>,
}

const PROVIDERS: [Provider; 4] = [Provider::Claude, Provider::Codex, Provider::Gemini, Provider::Grok];

/// The provider CLI's own config folder, used by an account that shares this Mac's login.
fn shared_dir(provider: Provider) -> &'static str {
    match provider {
        Provider::Claude => "~/.claude",
        Provider::Codex => "~/.codex",
        // Not offered: Gemini and Grok accounts always get their own folder.
        Provider::Gemini => "~/.gemini",
        Provider::Grok => "~/.grok",
    }
}

fn provider_name(provider: Provider) -> &'static str {
    adapter::for_provider(provider).name
}

/// Stops the running agents of an account, so they start again with its new sign-in or key.
async fn stop_agents_of(state: &AppState, account_id: &str) {
    let agents = with_store(&state.store, |s| s.list_agents()).await.unwrap_or_default();
    for agent in agents.iter().filter(|a| a.account_id == account_id) {
        state.pool.stop_agent(&agent.id).await;
    }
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
    let mut status = AccountStatus {
        account_id: account.id.clone(),
        state: AccountState::Error,
        email: None,
        plan: None,
        method: None,
        detail: None,
        limited_until: None,
    };
    match account::auth_status(&account_config(&account), &state.runtime_dir()).await {
        Ok(auth) if auth.logged_in => {
            status.state = AccountState::Ready;
            status.email = auth.email;
            status.plan = auth.plan;
            status.method = auth.method;
            if let Some(limit) = state.limits.get(&account.id, goni_store::now_ms()) {
                status.state = AccountState::Limited;
                status.limited_until = limit.known.then_some(limit.until);
            }
        }
        Ok(_) => status.state = AccountState::SignedOut,
        Err(error @ AuthError::MissingCli(_)) => {
            status.state = AccountState::MissingCli;
            status.detail = Some(error.to_string());
        }
        Err(error) => status.detail = Some(error.to_string()),
    }
    Ok(status)
}

/// Adds an account. `shared` uses this Mac's existing login for the provider (`~/.claude` or
/// `~/.codex`) instead of a new, separate sign-in.
#[tauri::command]
#[specta::specta]
pub async fn create_account(
    state: State<'_, AppState>,
    provider: Provider,
    label: String,
    shared: bool,
) -> Result<Account, CommandError> {
    if shared && provider == Provider::Gemini {
        return Err(CommandError::invalid("A Gemini account uses an API key; it can't share this Mac's login."));
    }
    if shared && provider == Provider::Grok {
        // Goni writes the account's Grok settings, which must not change the person's own Grok.
        return Err(CommandError::invalid("A Grok account gets its own sign-in; it can't share this Mac's login."));
    }
    if shared {
        let accounts = with_store(&state.store, |s| s.list_accounts()).await?;
        if accounts.iter().any(|a| a.shared_config && a.provider == provider) {
            return Err(CommandError::invalid(format!(
                "This Mac's {} login is already added as an account.",
                provider_name(provider)
            )));
        }
        let dir = shared_dir(provider);
        return with_store(&state.store, move |s| s.create_account(provider, &label, dir, true)).await;
    }
    let dir = state.account_dir(&uuid::Uuid::now_v7().to_string());
    std::fs::create_dir_all(&dir)
        .map_err(|e| CommandError::internal(format!("could not create the account folder: {e}")))?;
    let settings = match provider {
        Provider::Gemini => goni_agents::gemini::write_settings(&dir),
        Provider::Grok => goni_agents::grok::write_config(&dir),
        Provider::Claude | Provider::Codex => Ok(()),
    };
    if let Err(e) = settings {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(CommandError::internal(format!("could not write the account's settings: {e}")));
    }
    let dir_text = dir.to_string_lossy().into_owned();
    let created = with_store(&state.store, move |s| s.create_account(provider, &label, &dir_text, false)).await;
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
/// a shared login (`~/.claude`, `~/.codex`) is left alone.
#[tauri::command]
#[specta::specta]
pub async fn delete_account(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let account = load_account(&state, id.clone()).await?;
    with_store(&state.store, move |s| s.delete_account(&id)).await?;
    if let Ok(mut models) = state.models.lock() {
        models.remove(&account.id);
    }
    if !account.shared_config {
        if let Err(error) = account::logout(&account_config(&account), &state.runtime_dir()).await {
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

/// Starts the provider's browser sign-in for an account. Output arrives as `LoginProgress` events.
#[tauri::command]
#[specta::specta]
pub async fn start_login(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let account = load_account(&state, id.clone()).await?;
    if let Some(previous) = state.logins.lock().ok().and_then(|mut l| l.remove(&id)) {
        previous.cancel();
    }
    let events_app = app.clone();
    let account_id = id.clone();
    let session = account::start_login(&account_config(&account), &state.runtime_dir(), move |event| {
        let progress = match event {
            LoginEvent::Line(line) => {
                LoginProgress { account_id: account_id.clone(), line: Some(line), finished: false }
            }
            LoginEvent::Exited { .. } => {
                let state = events_app.state::<AppState>();
                if let Ok(mut logins) = state.logins.lock() {
                    logins.remove(&account_id);
                }
                // Signing in may change which models the account offers.
                if let Ok(mut models) = state.models.lock() {
                    models.remove(&account_id);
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

/// Saves (or replaces) a Gemini account's API key in the macOS Keychain. The key is checked,
/// kept only there, and never sent back to the UI.
#[tauri::command]
#[specta::specta]
pub async fn set_api_key(state: State<'_, AppState>, id: String, key: String) -> Result<(), CommandError> {
    let account = load_account(&state, id).await?;
    if account.provider != Provider::Gemini {
        return Err(CommandError::invalid("Only Gemini accounts use an API key."));
    }
    let key = goni_agents::gemini::ApiKey::parse(&key).map_err(|e| CommandError::invalid(e.to_string()))?;
    goni_agents::gemini::Keychain::default()
        .save(&account.id, &key)
        .await
        .map_err(|e| CommandError::invalid(format!("Could not save the key in the Keychain: {e}")))?;
    // Agents of this account pick up the new key when they next start.
    stop_agents_of(&state, &account.id).await;
    if let Ok(mut models) = state.models.lock() {
        models.remove(&account.id);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn sign_out_account(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let account = load_account(&state, id).await?;
    if let Ok(mut models) = state.models.lock() {
        models.remove(&account.id);
    }
    account::logout(&account_config(&account), &state.runtime_dir())
        .await
        .map_err(|e| CommandError::invalid(e.to_string()))?;
    // A Gemini agent keeps its key in memory until it stops.
    if account.provider == Provider::Gemini {
        stop_agents_of(&state, &account.id).await;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn runtime_status(state: State<'_, AppState>) -> Result<RuntimeStatus, CommandError> {
    let node_problem = adapter::check_node().await.err().map(|e| e.to_string());
    let installing = state.installing.lock().map(|i| i.clone()).unwrap_or_default();
    let runtime_dir = state.runtime_dir();
    Ok(RuntimeStatus {
        claude_cli: claude::find_cli().is_some(),
        node_problem,
        adapters: PROVIDERS
            .iter()
            .map(|&provider| {
                let adapter = adapter::for_provider(provider);
                AdapterStatus {
                    provider,
                    installed: adapter.installed_entry(&runtime_dir).is_some(),
                    version: adapter.version.to_owned(),
                    installing: installing.contains(&provider),
                }
            })
            .collect(),
    })
}

/// Installs a provider's pinned adapter with npm. Output arrives as `InstallProgress` events.
#[tauri::command]
#[specta::specta]
pub async fn install_adapter(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: Provider,
) -> Result<(), CommandError> {
    let started = state.installing.lock().map(|mut i| i.insert(provider)).unwrap_or(false);
    if !started {
        return Err(CommandError::invalid(format!(
            "The {} adapter is already being installed.",
            provider_name(provider)
        )));
    }
    let runtime_dir = state.runtime_dir();
    tauri::async_runtime::spawn(async move {
        let line_app = app.clone();
        let result = adapter::install(adapter::for_provider(provider), &runtime_dir, move |line| {
            let _ = InstallProgress { provider, line: Some(line), finished: false, error: None }.emit(&line_app);
        })
        .await;
        if let Ok(mut installing) = app.state::<AppState>().installing.lock() {
            installing.remove(&provider);
        }
        let error = result.err().map(|e| e.to_string());
        let _ = InstallProgress { provider, line: None, finished: true, error }.emit(&app);
    });
    Ok(())
}

/// The models an account offers, as its adapter lists them. Starts the adapter briefly the first
/// time; later calls use the cached list unless `refresh` is set.
#[tauri::command]
#[specta::specta]
pub async fn list_models(
    state: State<'_, AppState>,
    account_id: String,
    refresh: bool,
) -> Result<ModelOptions, CommandError> {
    if !refresh && let Some(models) = state.models.lock().ok().and_then(|m| m.get(&account_id).cloned()) {
        return Ok(models);
    }
    let account = load_account(&state, account_id.clone()).await?;
    let adapter = adapter::for_provider(account.provider);
    let (program, args) = adapter.command(&state.runtime_dir()).ok_or_else(|| {
        CommandError::invalid(format!("Install the {} adapter on the Accounts page to list its models.", adapter.name))
    })?;
    // The adapter opens a throwaway session to report its models; it works in an empty folder.
    let cwd = state.data_dir.join("probe");
    std::fs::create_dir_all(&cwd)
        .map_err(|e| CommandError::internal(format!("could not create {}: {e}", cwd.display())))?;
    let config = account_config(&account);
    let api_key = goni_agents::gemini::prepare(&config, &goni_agents::gemini::Keychain::default())
        .await
        .map_err(CommandError::invalid)?;
    let process = goni_agents::acp::ProcessSpec { program, args, env: config.env(), cwd: cwd.clone(), api_key };
    let models = goni_agents::pool::list_models(&process, account.provider, &cwd)
        .await
        .map_err(|e| CommandError::invalid(format!("Could not list this account's models: {e}")))?;
    if let Ok(mut cache) = state.models.lock() {
        cache.insert(account_id, models.clone());
    }
    Ok(models)
}

/// Hosts Goni may open in the browser (sign-in pages and install help).
const OPENABLE_HOSTS: &[&str] = &[
    "claude.ai",
    "claude.com",
    "console.anthropic.com",
    "platform.claude.com",
    "docs.claude.com",
    "auth.openai.com",
    "chatgpt.com",
    "aistudio.google.com",
    "nodejs.org",
];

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
        return Err(CommandError::invalid("Goni only opens Claude and ChatGPT sign-in pages."));
    }
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| CommandError::internal(format!("could not open the browser: {e}")))
}
