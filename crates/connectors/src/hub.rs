//! Every connected app behind one door: signing in and out, and using its tools.

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use goni_core::App;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::oauth::{self, Client, Provider, TokenError};
use crate::remote::{Answer, Outcome, Remote, RpcError};
use crate::secrets::{Secrets, Tokens};
use crate::{ConnectError, Tool, obsidian};

/// Gmail and Calendar sign in as the same Google client.
const GOOGLE_CLIENT: &str = "google-client";
/// A token this close to its end is renewed first.
const RENEW_BEFORE_MS: i64 = 60_000;

/// What the Keychain holds for a signed-in app.
#[derive(Clone, Serialize, Deserialize)]
struct Saved {
    client_id: String,
    client_secret: Option<String>,
    tokens: Tokens,
}

#[derive(Serialize, Deserialize)]
struct SavedClient {
    id: String,
    secret: String,
}

struct Service {
    remote: Remote,
    provider: Provider,
    /// Held while a token is renewed, so two calls never renew it twice.
    saved: Mutex<Option<Saved>>,
    tools: Mutex<Option<Vec<Tool>>>,
}

pub struct Connectors {
    http: reqwest::Client,
    secrets: Secrets,
    services: HashMap<App, Service>,
    /// Slack's Web API, to turn a channel's id into its name.
    slack_api: String,
}

impl Connectors {
    pub fn new(secrets: Secrets) -> Result<Self, ConnectError> {
        let mut services = HashMap::new();
        for (app, url) in [
            (App::Gmail, "https://gmailmcp.googleapis.com/mcp/v1"),
            (App::Calendar, "https://calendarmcp.googleapis.com/mcp/v1"),
            (App::Slack, "https://mcp.slack.com/mcp"),
        ] {
            if let Some(provider) = oauth::provider(app) {
                services.insert(app, Service::new(app, url, provider));
            }
        }
        // No redirects: a token goes to the address it is meant for and nowhere else.
        let http = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .user_agent("Goni")
            .build()
            .map_err(|e| ConnectError::Invalid(e.to_string()))?;
        Ok(Self { http, secrets, services, slack_api: "https://slack.com/api".into() })
    }

    /// Sends every app's requests to a server on this computer, for tests.
    pub fn for_tests(secrets: Secrets, base: &str) -> Result<Self, ConnectError> {
        let mut hub = Self::new(secrets)?;
        hub.http = reqwest::Client::builder().build().map_err(|e| ConnectError::Invalid(e.to_string()))?;
        hub.slack_api = format!("{base}/slack-api");
        for (app, service) in &mut hub.services {
            service.remote.url = format!("{base}/{}/mcp", app.as_str());
            service.provider.authorize = format!("{base}/authorize");
            service.provider.token = format!("{base}/{}/token", app.as_str());
            service.provider.revoke = format!("{base}/revoke");
        }
        Ok(hub)
    }

    fn service(&self, app: App) -> Result<&Service, ConnectError> {
        self.services.get(&app).ok_or(ConnectError::NotConnected(app))
    }

    /// Signs in through my browser and keeps the sign-in. Returns whose it is, if the app said.
    /// A blank Google secret means the one saved for the same client.
    pub async fn sign_in(
        &self,
        app: App,
        id: &str,
        secret: &str,
        open: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<Option<String>, ConnectError> {
        let service = self.service(app)?;
        let client = self.client(app, id, secret).await?;
        let done = oauth::sign_in(&self.http, app, &service.provider, &client, open).await?;
        if let Some(secret) = &client.secret {
            let saved = SavedClient { id: client.id.clone(), secret: secret.clone() };
            self.secrets.save(GOOGLE_CLIENT, to_json(&saved)?).await?;
        }
        let saved = Saved { client_id: client.id, client_secret: client.secret, tokens: done.tokens };
        self.secrets.save(app.as_str(), to_json(&saved)?).await?;
        *service.saved.lock().await = Some(saved);
        *service.tools.lock().await = None;
        service.remote.reset();
        Ok(done.label)
    }

    async fn client(&self, app: App, id: &str, secret: &str) -> Result<Client, ConnectError> {
        let (id, secret) = (id.trim(), secret.trim());
        let plain = |text: &str| text.len() <= 300 && text.chars().all(|c| c.is_ascii_graphic());
        if id.is_empty() || !plain(id) || !plain(secret) {
            return Err(ConnectError::Invalid("Paste the client ID as it is on the app's page.".into()));
        }
        if app == App::Slack {
            return Ok(Client { id: id.to_owned(), secret: None });
        }
        if !id.ends_with(".apps.googleusercontent.com") {
            return Err(ConnectError::Invalid("A Google client ID ends in .apps.googleusercontent.com.".into()));
        }
        if !secret.is_empty() {
            return Ok(Client { id: id.to_owned(), secret: Some(secret.to_owned()) });
        }
        let saved = self.secrets.read(GOOGLE_CLIENT).await?;
        let saved = saved.and_then(|text| serde_json::from_str::<SavedClient>(&text).ok()).filter(|c| c.id == id);
        match saved {
            Some(saved) => Ok(Client { id: saved.id, secret: Some(saved.secret) }),
            None => Err(ConnectError::Invalid("Paste the client secret too.".into())),
        }
    }

    /// Forgets the sign-in. `revoke` also ends it at the app; Google ends Gmail's and
    /// Calendar's together, so not while the other is still connected.
    pub async fn sign_out(&self, app: App, revoke: bool) -> Result<(), ConnectError> {
        let Ok(service) = self.service(app) else { return Ok(()) };
        if revoke && let Ok(saved) = self.saved(service, app).await {
            let token = saved.tokens.refresh.as_deref().unwrap_or(&saved.tokens.access);
            let request = match app {
                App::Slack => self.http.post(&service.provider.revoke).bearer_auth(&saved.tokens.access),
                _ => self.http.post(&service.provider.revoke).form(&[("token", token)]),
            };
            // Signing out here works even if the app can't be reached.
            if request.send().await.is_err() {
                tracing::warn!(app = app.as_str(), "could not end the sign-in at the app");
            }
        }
        self.secrets.delete(app.as_str()).await?;
        *service.saved.lock().await = None;
        *service.tools.lock().await = None;
        service.remote.reset();
        Ok(())
    }

    async fn saved(&self, service: &Service, app: App) -> Result<Saved, ConnectError> {
        let mut slot = service.saved.lock().await;
        self.load(&mut slot, app).await
    }

    async fn load(&self, slot: &mut Option<Saved>, app: App) -> Result<Saved, ConnectError> {
        if let Some(saved) = slot.as_ref() {
            return Ok(saved.clone());
        }
        let text = self.secrets.read(app.as_str()).await?.ok_or(ConnectError::SignInAgain(app))?;
        let saved: Saved = serde_json::from_str(&text).map_err(|_| ConnectError::SignInAgain(app))?;
        *slot = Some(saved.clone());
        Ok(saved)
    }

    /// A token that works now. `refused` is one the app just turned down: it is renewed, unless
    /// another call already did.
    async fn token(&self, app: App, refused: Option<&str>) -> Result<String, ConnectError> {
        let service = self.service(app)?;
        let mut slot = service.saved.lock().await;
        let saved = self.load(&mut slot, app).await?;
        let ending = saved.tokens.expires_at.is_some_and(|at| at - RENEW_BEFORE_MS < oauth::now_ms());
        if !ending && refused != Some(saved.tokens.access.as_str()) {
            return Ok(saved.tokens.access);
        }
        let refresh = saved.tokens.refresh.as_deref().ok_or(ConnectError::SignInAgain(app))?;
        let mut form =
            vec![("grant_type", "refresh_token"), ("refresh_token", refresh), ("client_id", &saved.client_id)];
        if let Some(secret) = &saved.client_secret {
            form.push(("client_secret", secret));
        }
        let answer = oauth::token_request(&self.http, app, &service.provider, &form).await.map_err(|e| match e {
            TokenError::Network(e) => ConnectError::network(app, e),
            TokenError::Refused(code) => {
                tracing::warn!(app = app.as_str(), %code, "the sign-in could not be renewed");
                ConnectError::SignInAgain(app)
            }
        })?;
        let tokens = oauth::tokens(&answer, Some(&saved.tokens)).ok_or(ConnectError::SignInAgain(app))?;
        let access = tokens.access.clone();
        let saved = Saved { tokens, ..saved };
        // Kept in memory first: Slack's old refresh token is already spent.
        *slot = Some(saved.clone());
        self.secrets.save(app.as_str(), to_json(&saved)?).await?;
        Ok(access)
    }

    /// What the app can do. `vault` is Obsidian's folder.
    pub async fn tools(&self, app: App) -> Result<Vec<Tool>, ConnectError> {
        if app == App::Obsidian {
            return Ok(obsidian::tools());
        }
        let service = self.service(app)?;
        let mut cached = service.tools.lock().await;
        if let Some(tools) = cached.as_ref() {
            return Ok(tools.clone());
        }
        let mut token = self.token(app, None).await?;
        let mut result = service.remote.tools(&self.http, &token).await;
        if matches!(result, Err(RpcError::Unauthorized)) {
            token = self.token(app, Some(&token)).await?;
            result = service.remote.tools(&self.http, &token).await;
        }
        let tools = result.map_err(|e| flatten(app, e))?;
        *cached = Some(tools.clone());
        Ok(tools)
    }

    /// Uses one of the app's tools. `vault` is Obsidian's folder; `answer` is my answer to the
    /// question the same call came back with.
    pub async fn call(
        &self,
        app: App,
        vault: Option<&Path>,
        tool: &str,
        arguments: &Value,
        answer: Option<&Answer>,
    ) -> Result<Outcome, ConnectError> {
        if app == App::Obsidian {
            let vault = vault.ok_or(ConnectError::NotConnected(app))?.to_owned();
            let (tool, arguments) = (tool.to_owned(), arguments.clone());
            let result = tokio::task::spawn_blocking(move || obsidian::call(&vault, &tool, &arguments))
                .await
                .map_err(|e| ConnectError::Invalid(e.to_string()))?;
            return Ok(match result {
                Ok(text) => Outcome::Done { text, failed: false },
                Err(text) => Outcome::Done { text, failed: true },
            });
        }
        let service = self.service(app)?;
        let mut token = self.token(app, None).await?;
        let mut result = service.remote.call(&self.http, &token, tool, arguments, answer).await;
        // The app turned the token down before doing anything, so calling again is safe.
        if matches!(result, Err(RpcError::Unauthorized)) {
            token = self.token(app, Some(&token)).await?;
            result = service.remote.call(&self.http, &token, tool, arguments, answer).await;
        }
        result.map_err(|e| flatten(app, e))
    }

    /// In plain words, what the ids in `arguments` stand for: a channel's name, an email's
    /// subject, an event's title. Empty when there is nothing to add or it can't be looked up.
    pub async fn describe(&self, app: App, arguments: &Value) -> Vec<(String, String)> {
        let text = |keys: &[&str]| keys.iter().find_map(|k| arguments[*k].as_str()).map(str::to_owned);
        match app {
            App::Slack => {
                let Some(id) = text(&["channel_id", "channel", "conversation_id"]) else { return Vec::new() };
                self.slack_name(&id).await.map(|name| vec![("To".to_owned(), name)]).unwrap_or_default()
            }
            App::Gmail => {
                let (tool, args) = if let Some(id) = text(&["messageId", "replyToMessageId"]) {
                    ("get_message", json!({ "messageId": id, "messageFormat": "MINIMAL" }))
                } else if let Some(id) = text(&["threadId", "replyThreadId"]) {
                    ("get_thread", json!({ "threadId": id, "messageFormat": "MINIMAL" }))
                } else {
                    return Vec::new();
                };
                self.look_up(app, tool, args, &[("subject", "About the email"), ("sender", "From")]).await
            }
            App::Calendar => {
                let Some(id) = text(&["eventId"]) else { return Vec::new() };
                let mut args = json!({ "eventId": id });
                if let Some(calendar) = text(&["calendarId"]) {
                    args["calendarId"] = calendar.into();
                }
                self.look_up(app, "get_event", args, &[("summary", "Event now")]).await
            }
            App::Obsidian => Vec::new(),
        }
    }

    async fn look_up(&self, app: App, tool: &str, args: Value, wanted: &[(&str, &str)]) -> Vec<(String, String)> {
        let Ok(Outcome::Done { text, failed: false }) = self.call(app, None, tool, &args, None).await else {
            return Vec::new();
        };
        let Ok(found) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
        wanted
            .iter()
            .filter_map(|(key, label)| Some(((*label).to_owned(), find_text(&found, key)?.to_owned())))
            .collect()
    }

    async fn slack_name(&self, id: &str) -> Option<String> {
        if !id.chars().all(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        let person = |user: String| async move {
            let found = self.slack_get("users.info", "user", &user).await?;
            let name = [&found["user"]["profile"]["real_name"], &found["user"]["real_name"], &found["user"]["name"]];
            name.into_iter().find_map(|n| n.as_str().filter(|n| !n.is_empty()).map(str::to_owned))
        };
        if id.starts_with('U') || id.starts_with('W') {
            return person(id.to_owned()).await;
        }
        let found = self.slack_get("conversations.info", "channel", id).await?;
        let channel = &found["channel"];
        if let Some(user) = channel["user"].as_str() {
            return person(user.to_owned()).await;
        }
        let name = channel["name"].as_str()?;
        Some(if channel["is_mpim"] == Value::Bool(true) { name.to_owned() } else { format!("#{name}") })
    }

    async fn slack_get(&self, method: &str, key: &str, id: &str) -> Option<Value> {
        let token = self.token(App::Slack, None).await.ok()?;
        let url = reqwest::Url::parse_with_params(&format!("{}/{method}", self.slack_api), [(key, id)]).ok()?;
        let bytes = self.http.get(url).bearer_auth(token).send().await.ok()?.bytes().await.ok()?;
        serde_json::from_slice::<Value>(&bytes).ok().filter(|v| v["ok"] == Value::Bool(true))
    }
}

impl Service {
    fn new(app: App, url: &str, provider: Provider) -> Self {
        Self { remote: Remote::new(app, url), provider, saved: Mutex::default(), tools: Mutex::default() }
    }
}

fn flatten(app: App, error: RpcError) -> ConnectError {
    match error {
        RpcError::Unauthorized => ConnectError::SignInAgain(app),
        RpcError::SessionGone => ConnectError::refused(app, "it ended the session"),
        RpcError::Connect(e) => e,
    }
}

fn to_json(value: &impl Serialize) -> Result<String, ConnectError> {
    serde_json::to_string(value).map_err(|e| ConnectError::Invalid(e.to_string()))
}

/// The first text under `key`, however deep.
fn find_text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    match value {
        Value::Object(map) => map
            .get(key)
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
            .or_else(|| map.values().find_map(|v| find_text(v, key))),
        Value::Array(items) => items.iter().find_map(|v| find_text(v, key)),
        _ => None,
    }
}

/// The page where I make the client Goni signs in as.
pub fn setup_page(app: App) -> Option<String> {
    match app {
        App::Gmail | App::Calendar => Some(
            "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp&clientType=desktop&isAgent=true"
                .into(),
        ),
        App::Slack => {
            let manifest = json!({
                "display_information": { "name": "Goni", "description": "Your Goni agents, acting as you" },
                "oauth_config": {
                    "redirect_urls": [format!("http://localhost:{}/callback", oauth::SLACK_PORT)],
                    "scopes": { "user": oauth::SLACK_SCOPES },
                    "pkce_enabled": true,
                },
                "settings": {
                    "org_deploy_enabled": false,
                    "socket_mode_enabled": false,
                    "token_rotation_enabled": true,
                    "is_mcp_enabled": true,
                },
            });
            let manifest = manifest.to_string();
            reqwest::Url::parse_with_params(
                "https://api.slack.com/apps",
                [("new_app", "1"), ("manifest_json", manifest.as_str())],
            )
            .ok()
            .map(String::from)
        }
        App::Obsidian => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_pages_open_the_right_form() {
        assert!(setup_page(App::Gmail).unwrap().contains("clientType=desktop"));
        let slack = setup_page(App::Slack).unwrap();
        assert!(slack.starts_with("https://api.slack.com/apps?new_app=1&manifest_json=%7B") && slack.len() < 4096);
        assert!(setup_page(App::Obsidian).is_none());
    }

    #[test]
    fn text_is_found_at_any_depth() {
        let found = json!({ "messages": [{ "id": "1", "subject": "" }, { "subject": "Invoice" }] });
        assert_eq!(find_text(&found, "subject"), Some("Invoice"));
        assert_eq!(find_text(&found, "sender"), None);
    }
}
