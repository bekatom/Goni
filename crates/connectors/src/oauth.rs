//! Signing in: my browser opens the app's own page, which sends a code back to a local address
//! Goni listens on for that one sign-in (OAuth with PKCE).

use std::time::Duration;

use goni_core::App;
use reqwest::Url;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::ConnectError;
use crate::secrets::Tokens;

/// How long I have to finish signing in.
const SIGN_IN_WAIT: Duration = Duration::from_secs(10 * 60);
/// Slack only sends the code to an address listed in the Slack app, so its port is fixed.
pub(crate) const SLACK_PORT: u16 = 41779;

/// The registered app Goni signs in as.
#[derive(Clone)]
pub struct Client {
    pub id: String,
    /// Google gives desktop apps one; Slack needs none with PKCE.
    pub secret: Option<String>,
}

impl Client {
    /// The Google client this build of Goni has.
    pub fn google() -> Result<Self, ConnectError> {
        let (id, secret) = goni_core::google_client()
            .ok_or_else(|| ConnectError::Invalid("This build of Goni has no Google client.".into()))?;
        Ok(Self { id: id.to_owned(), secret: Some(secret.to_owned()) })
    }

    /// A Slack app I registered.
    pub fn slack(id: &str) -> Result<Self, ConnectError> {
        let id = id.trim();
        if id.is_empty() || id.len() > 300 || !id.chars().all(|c| c.is_ascii_graphic()) {
            return Err(ConnectError::Invalid("Paste the client ID as it is on the app's page.".into()));
        }
        Ok(Self { id: id.to_owned(), secret: None })
    }
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Client").field("id", &self.id).finish_non_exhaustive()
    }
}

/// Where an app's sign-in lives.
#[derive(Debug, Clone)]
pub(crate) struct Provider {
    pub authorize: String,
    pub token: String,
    pub revoke: String,
    pub scopes: &'static [&'static str],
}

const GMAIL_SCOPES: &[&str] = &[
    "openid",
    "email",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.compose",
    "https://www.googleapis.com/auth/gmail.modify",
];
const CALENDAR_SCOPES: &[&str] = &[
    "openid",
    "email",
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events.freebusy",
    "https://www.googleapis.com/auth/calendar.events.readonly",
];
pub(crate) const SLACK_SCOPES: &[&str] = &[
    "search:read.public",
    "search:read.private",
    "search:read.mpim",
    "search:read.im",
    "search:read.files",
    "search:read.users",
    "channels:history",
    "groups:history",
    "mpim:history",
    "im:history",
    "channels:read",
    "groups:read",
    "mpim:read",
    "im:read",
    "users:read",
    "files:read",
    "reactions:read",
    "reactions:write",
    "canvases:read",
    "canvases:write",
    "chat:write",
];

pub(crate) fn provider(app: App) -> Option<Provider> {
    let google = |scopes| Provider {
        authorize: "https://accounts.google.com/o/oauth2/v2/auth".into(),
        token: "https://oauth2.googleapis.com/token".into(),
        revoke: "https://oauth2.googleapis.com/revoke".into(),
        scopes,
    };
    match app {
        App::Gmail => Some(google(GMAIL_SCOPES)),
        App::Calendar => Some(google(CALENDAR_SCOPES)),
        App::Slack => Some(Provider {
            authorize: "https://slack.com/oauth/v2_user/authorize".into(),
            token: "https://slack.com/api/oauth.v2.user.access".into(),
            revoke: "https://slack.com/api/auth.revoke".into(),
            scopes: SLACK_SCOPES,
        }),
        App::Obsidian => None,
    }
}

/// 64 random letters and digits (two random UUIDs).
fn random() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

fn base64url(bytes: &[u8]) -> String {
    goni_core::base64_encode(bytes).replace('+', "-").replace('/', "_").trim_end_matches('=').to_owned()
}

pub(crate) fn from_base64url(text: &str) -> Option<Vec<u8>> {
    goni_core::base64_decode(&text.replace('-', "+").replace('_', "/"))
}

fn challenge(verifier: &str) -> String {
    base64url(&Sha256::digest(verifier.as_bytes()))
}

/// What a finished sign-in gives.
pub(crate) struct SignedIn {
    pub tokens: Tokens,
    /// Whose it is, if the app said.
    pub label: Option<String>,
}

/// Runs a whole sign-in: `open` shows the page in my browser. Dropping it stops listening.
pub(crate) async fn sign_in(
    http: &reqwest::Client,
    app: App,
    provider: &Provider,
    client: &Client,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<SignedIn, ConnectError> {
    let slack = app == App::Slack;
    let busy = |e: std::io::Error| ConnectError::SignIn(format!("Goni could not listen for the sign-in: {e}"));
    let v4 = TcpListener::bind(("127.0.0.1", if slack { SLACK_PORT } else { 0 })).await.map_err(busy)?;
    let port = v4.local_addr().map_err(busy)?.port();
    // Browsers may read "localhost" as the IPv6 address first.
    let v6 = if slack { TcpListener::bind(("::1", port)).await.ok() } else { None };
    let redirect = if slack { format!("http://localhost:{port}/callback") } else { format!("http://127.0.0.1:{port}") };

    let (state, verifier) = (random(), random());
    let scopes = provider.scopes.join(" ");
    let challenge = challenge(&verifier);
    let mut params = vec![
        ("client_id", client.id.as_str()),
        ("redirect_uri", redirect.as_str()),
        ("response_type", "code"),
        ("scope", scopes.as_str()),
        ("state", state.as_str()),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
    ];
    if !slack {
        // Without these Google gives no refresh token, and the sign-in ends after an hour.
        params.extend([("access_type", "offline"), ("prompt", "consent")]);
    }
    let url = Url::parse_with_params(&provider.authorize, &params).map_err(|e| ConnectError::SignIn(e.to_string()))?;
    open(url.as_str()).map_err(ConnectError::SignIn)?;

    let code = tokio::time::timeout(SIGN_IN_WAIT, wait_for_code(app, v4, v6, &state))
        .await
        .map_err(|_| ConnectError::SignIn("The sign-in was not finished in time. Try again.".into()))??;
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", redirect.as_str()),
        ("client_id", client.id.as_str()),
        ("code_verifier", verifier.as_str()),
    ];
    if let Some(secret) = &client.secret {
        form.push(("client_secret", secret));
    }
    let answer = token_request(http, app, provider, &form).await.map_err(|e| match e {
        TokenError::Network(e) => ConnectError::network(app, e),
        TokenError::Refused(code) => ConnectError::SignIn(refused(app, &code)),
    })?;
    if !slack && let Some(granted) = answer["scope"].as_str() {
        // Google lets people untick single permissions.
        let granted: Vec<&str> = granted.split_whitespace().collect();
        let missing = provider.scopes.iter().any(|s| s.starts_with("https://") && !granted.contains(s));
        if missing {
            return Err(ConnectError::SignIn(
                "Some permissions were left unticked on Google's page. Connect again and tick all of them.".into(),
            ));
        }
    }
    let label = label(app, &answer);
    let tokens = tokens(&answer, None).ok_or_else(|| ConnectError::SignIn(refused(app, "no token in the answer")))?;
    Ok(SignedIn { tokens, label })
}

pub(crate) enum TokenError {
    Network(String),
    /// The app's error code, for example `invalid_grant`.
    Refused(String),
}

/// Asks for tokens and returns the answer, if it isn't an error.
pub(crate) async fn token_request(
    http: &reqwest::Client,
    app: App,
    provider: &Provider,
    form: &[(&str, &str)],
) -> Result<Value, TokenError> {
    // `without_url`: errors must not carry anything that was sent.
    let network = |e: reqwest::Error| TokenError::Network(e.without_url().to_string());
    let response = http.post(&provider.token).form(form).send().await.map_err(network)?;
    let status = response.status();
    let answer: Value =
        response.bytes().await.map_err(network).map(|bytes| serde_json::from_slice(&bytes).unwrap_or_default())?;
    // Slack answers errors with 200 and `ok: false`.
    let failed = !status.is_success() || (app == App::Slack && answer["ok"] == Value::Bool(false));
    if !failed {
        return Ok(answer);
    }
    if status.is_server_error() {
        return Err(TokenError::Network(format!("it answered {status}")));
    }
    let code = answer["error"].as_str().unwrap_or("unknown error");
    Err(TokenError::Refused(code.chars().take(100).collect()))
}

fn refused(app: App, code: &str) -> String {
    let hint = match code {
        "invalid_client" | "invalid_client_id" | "bad_client_secret" | "unauthorized_client" => {
            if app == App::Slack {
                " Check the client ID you pasted."
            } else {
                " This build of Goni has a Google client that no longer works."
            }
        }
        _ => "",
    };
    format!("{} did not accept the sign-in ({code}).{hint}", app.name())
}

/// The tokens in an answer. A refresh may leave out the refresh token: then `old` stays.
pub(crate) fn tokens(answer: &Value, old: Option<&Tokens>) -> Option<Tokens> {
    // Slack has put a person's token inside `authed_user`.
    let from = if answer["access_token"].is_string() { answer } else { &answer["authed_user"] };
    let text = |key: &str| from[key].as_str().filter(|t| !t.is_empty()).map(str::to_owned);
    Some(Tokens {
        access: text("access_token")?,
        refresh: text("refresh_token").or_else(|| old.and_then(|o| o.refresh.clone())),
        expires_at: from["expires_in"].as_i64().map(|s| now_ms() + s * 1000),
    })
}

/// The email address in Google's answer, or the workspace's name in Slack's.
fn label(app: App, answer: &Value) -> Option<String> {
    if app == App::Slack {
        return answer["team"]["name"].as_str().map(str::to_owned);
    }
    // The answer came straight from Google over HTTPS, so its signature needs no check.
    let payload = answer["id_token"].as_str()?.split('.').nth(1)?;
    let claims: Value = serde_json::from_slice(&from_base64url(payload)?).ok()?;
    claims["email"].as_str().map(str::to_owned)
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

async fn wait_for_code(
    app: App,
    v4: TcpListener,
    v6: Option<TcpListener>,
    state: &str,
) -> Result<String, ConnectError> {
    loop {
        let accepted = match &v6 {
            Some(v6) => tokio::select! { a = v4.accept() => a, b = v6.accept() => b },
            None => v4.accept().await,
        };
        let Ok((stream, _)) = accepted else { continue };
        // One silent visitor must not hold up the sign-in.
        let visit = tokio::time::timeout(Duration::from_secs(5), answer_visit(app, stream, state)).await;
        if let Ok(Some(result)) = visit {
            return result;
        }
    }
}

/// Answers one browser request; `Some` when it was the end of this sign-in.
async fn answer_visit(app: App, mut stream: TcpStream, state: &str) -> Option<Result<String, ConnectError>> {
    let mut buffer = vec![0u8; 16 * 1024];
    let mut filled = 0;
    while filled < buffer.len() {
        let n = stream.read(&mut buffer[filled..]).await.ok()?;
        filled += n;
        if n == 0 || buffer[..filled].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let request = String::from_utf8_lossy(&buffer[..filled]);
    let outcome =
        request.strip_prefix("GET ").and_then(|r| r.split(' ').next()).and_then(|path| read_answer(app, path, state));
    let (status, text) = match &outcome {
        Some(Ok(_)) => ("200 OK", "You are signed in. Close this tab and go back to Goni."),
        Some(Err(_)) => ("200 OK", "The sign-in did not finish. Close this tab and go back to Goni."),
        None => ("404 Not Found", "Nothing here."),
    };
    let page = format!(
        "<!doctype html><meta charset=utf-8><title>Goni</title><body style=\"font:16px -apple-system;\
         display:grid;place-items:center;height:90vh\"><p>{text}</p>"
    );
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Referrer-Policy: no-referrer\r\nConnection: close\r\n\r\n",
        page.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(page.as_bytes()).await;
    let _ = stream.shutdown().await;
    outcome
}

/// The code (or refusal) in the address the browser asked for. `None` if it isn't from this
/// sign-in: anything else on this computer can also visit the port.
fn read_answer(app: App, path: &str, state: &str) -> Option<Result<String, ConnectError>> {
    let url = Url::parse("http://localhost").ok()?.join(path).ok()?;
    let get = |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    if get("state").as_deref() != Some(state) {
        return None;
    }
    if let Some(code) = get("code") {
        return Some(Ok(code));
    }
    let error: String = get("error")?.chars().take(100).collect();
    Some(Err(ConnectError::SignIn(match error.as_str() {
        "access_denied" => format!("You did not allow Goni to use {}.", app.name()),
        _ => refused(app, &error),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_challenge_is_the_rfc_7636_one() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert_eq!(random().len(), 64);
        assert_ne!(random(), random());
    }

    #[test]
    fn only_this_sign_ins_answer_counts() {
        assert!(read_answer(App::Gmail, "/favicon.ico", "s").is_none());
        assert!(read_answer(App::Gmail, "/?code=evil&state=other", "s").is_none());
        assert_eq!(read_answer(App::Gmail, "/?state=s&code=4%2Fab", "s").unwrap().unwrap(), "4/ab");
        let denied = read_answer(App::Slack, "/callback?error=access_denied&state=s", "s").unwrap();
        assert!(denied.unwrap_err().to_string().contains("did not allow"));
    }

    #[test]
    fn tokens_are_read_from_either_shape_and_keep_the_old_refresh_token() {
        let google = tokens(&json!({ "access_token": "a", "refresh_token": "r", "expires_in": 3600 }), None).unwrap();
        assert_eq!((google.access.as_str(), google.refresh.as_deref()), ("a", Some("r")));
        assert!(google.expires_at.unwrap() > now_ms() + 3_500_000);
        let again = tokens(&json!({ "access_token": "b", "expires_in": 3600 }), Some(&google)).unwrap();
        assert_eq!(again.refresh.as_deref(), Some("r"));
        let slack = tokens(&json!({ "ok": true, "authed_user": { "access_token": "xoxp" } }), None).unwrap();
        assert_eq!((slack.access.as_str(), slack.expires_at), ("xoxp", None));
        assert!(tokens(&json!({ "ok": true }), None).is_none());
        assert_eq!(format!("{slack:?}"), "Tokens(hidden)");
    }

    #[test]
    fn labels_say_whose_it_is() {
        let claims = base64url(br#"{"email":"me@example.com"}"#);
        assert_eq!(
            label(App::Gmail, &json!({ "id_token": format!("h.{claims}.s") })).as_deref(),
            Some("me@example.com")
        );
        assert_eq!(label(App::Slack, &json!({ "team": { "name": "Acme" } })).as_deref(), Some("Acme"));
        assert_eq!(label(App::Gmail, &json!({})), None);
    }
}
