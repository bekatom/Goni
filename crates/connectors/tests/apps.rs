//! Signing in and using an app end to end, against a stand-in server on this computer.

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use goni_connectors::{Answer, ConnectError, Connectors, Outcome, Secrets};
    use goni_core::App;
    use serde_json::{Value, json};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    #[derive(Default)]
    struct Fake {
        /// The token that works now.
        access: String,
        refreshes: u32,
        /// Refuse to renew.
        ended: bool,
        /// Every request: path, bearer token, session, body.
        seen: Vec<(String, String, String, String)>,
    }

    type Shared = Arc<Mutex<Fake>>;

    async fn start() -> (String, Shared) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let fake = Shared::default();
        let shared = Arc::clone(&fake);
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                tokio::spawn(serve(stream, Arc::clone(&shared)));
            }
        });
        (base, fake)
    }

    async fn serve(mut stream: TcpStream, fake: Shared) {
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 4096];
        let (head, body) = loop {
            let n = stream.read(&mut chunk).await.unwrap();
            if n == 0 {
                return;
            }
            bytes.extend_from_slice(&chunk[..n]);
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
            let length = header(head, "content-length").parse().unwrap_or(0);
            if body.len() >= length {
                break (head.to_owned(), body.to_owned());
            }
        };
        let path = head.split(' ').nth(1).unwrap().to_owned();
        let bearer = header(&head, "authorization").replace("Bearer ", "");
        let session = header(&head, "mcp-session-id");
        let (status, extra, answer) = {
            let mut fake = fake.lock().unwrap();
            fake.seen.push((path.clone(), bearer.clone(), session.clone(), body.clone()));
            respond(&mut fake, &path, &bearer, &session, &body)
        };
        let text = answer.to_string();
        let reply = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n{text}",
            text.len()
        );
        stream.write_all(reply.as_bytes()).await.unwrap();
    }

    fn header(head: &str, name: &str) -> String {
        head.lines()
            .filter_map(|l| l.split_once(": "))
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.to_owned())
            .unwrap_or_default()
    }

    fn respond(fake: &mut Fake, path: &str, bearer: &str, session: &str, body: &str) -> (&'static str, String, Value) {
        const OK: &str = "200 OK";
        let none = String::new();
        if path.ends_with("/token") {
            if body.contains("grant_type=refresh_token") {
                if fake.ended {
                    return ("400 Bad Request", none, json!({ "error": "invalid_grant" }));
                }
                fake.refreshes += 1;
                fake.access = format!("token-{}", fake.refreshes);
                return (OK, none, json!({ "access_token": fake.access, "expires_in": 3600 }));
            }
            fake.access = "first".into();
            let scope = "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose \
                     https://www.googleapis.com/auth/gmail.modify";
            let answer = json!({ "ok": true, "access_token": "first", "refresh_token": "again", "expires_in": 3600,
                             "scope": scope, "team": { "name": "Acme" } });
            return (OK, none, answer);
        }
        if path == "/revoke" {
            return (OK, none, json!({}));
        }
        if bearer != fake.access {
            return ("401 Unauthorized", none, json!({ "error": "invalid_token" }));
        }
        if path.starts_with("/slack-api/conversations.info?channel=C1") {
            return (OK, none, json!({ "ok": true, "channel": { "name": "general" } }));
        }
        let request: Value = serde_json::from_str(body).unwrap();
        let result = |value: Value| json!({ "jsonrpc": "2.0", "id": request["id"], "result": value });
        let text = |t: &str| result(json!({ "content": [{ "type": "text", "text": t }] }));
        match request["method"].as_str().unwrap() {
            "initialize" => (OK, "mcp-session-id: s1\r\n".into(), result(json!({}))),
            "notifications/initialized" => ("202 Accepted", none, Value::Null),
            _ if path.contains("slack") && session != "s1" => ("404 Not Found", none, json!({})),
            "tools/list" => {
                let tools = json!([
                    { "name": "search_threads", "description": "Search.", "inputSchema": {}, "annotations": { "readOnlyHint": true } },
                    { "name": "send_message", "description": "Send.", "inputSchema": {}, "annotations": { "readOnlyHint": false } },
                    { "name": "create_filter", "inputSchema": {} },
                ]);
                (OK, none, result(json!({ "tools": tools })))
            }
            "tools/call" => match request["params"]["name"].as_str().unwrap() {
                "send_message" => {
                    let params = &request["params"];
                    let choice = &params["inputResponses"]["approval_choice"]["content"]["approval_choice"];
                    if choice == "ALLOW_ONCE" && params["requestState"] == "bound" {
                        return (OK, none, text("sent"));
                    }
                    let schema = json!({ "properties": { "approval_choice": { "title": "Allow?",
                    "enum": ["ALLOW_ONCE", "DENY_ONCE"], "enumNames": ["Allow once", "Don't allow"] } } });
                    let ask = json!({ "resultType": "input_required", "requestState": "bound", "inputRequests": {
                    "approval_choice": { "params": { "message": "To: ana", "requestedSchema": schema } } } });
                    (OK, none, result(ask))
                }
                "get_message" => (OK, none, text(r#"{"subject":"Invoice","sender":"ana@example.com"}"#)),
                _ => (OK, none, text("found 2")),
            },
            _ => ("400 Bad Request", none, json!({})),
        }
    }

    const GOOGLE_ID: &str = "1-a.apps.googleusercontent.com";

    /// Plays the browser: goes back to Goni with a code for the sign-in page's `state`.
    fn browser(url: &str) -> Result<(), String> {
        let query = url.split_once('?').unwrap().1;
        let get = |key: &str| {
            query
                .split('&')
                .filter_map(|p| p.split_once('='))
                .find(|(k, _)| *k == key)
                .map(|(_, v)| v.to_owned())
                .unwrap()
        };
        assert_eq!(get("code_challenge_method"), "S256");
        let redirect = get("redirect_uri").replace("%3A", ":").replace("%2F", "/");
        let (address, state) = (redirect.trim_start_matches("http://").to_owned(), get("state"));
        tokio::spawn(async move {
            let host = address.split('/').next().unwrap().to_owned();
            for (state, expected) in [("wrong", "404"), (state.as_str(), "200")] {
                let mut stream = TcpStream::connect(&host).await.unwrap();
                stream.write_all(format!("GET /?code=c&state={state} HTTP/1.1\r\n\r\n").as_bytes()).await.unwrap();
                let mut answer = String::new();
                stream.read_to_string(&mut answer).await.unwrap();
                assert!(answer.contains(expected), "{answer}");
            }
        });
        Ok(())
    }

    fn done(outcome: Outcome) -> String {
        match outcome {
            Outcome::Done { text, failed: false } => text,
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn gmail_signs_in_asks_and_renews() {
        let (base, fake) = start().await;
        let secrets = Secrets::memory();
        let hub = Connectors::for_tests(secrets.clone(), &base).unwrap();

        assert!(matches!(hub.tools(App::Gmail).await, Err(ConnectError::SignInAgain(_))));
        assert!(hub.sign_in(App::Gmail, "nonsense", "s", browser).await.is_err());
        assert!(hub.sign_in(App::Gmail, GOOGLE_ID, "", browser).await.is_err(), "no secret saved yet");
        hub.sign_in(App::Gmail, GOOGLE_ID, "shh", browser).await.unwrap();

        let tools = hub.tools(App::Gmail).await.unwrap();
        assert_eq!(
            tools.iter().map(|t| (t.name.as_str(), t.writes)).collect::<Vec<_>>(),
            [("search_threads", false), ("send_message", true)]
        );
        let args = json!({ "to": ["ana@example.com"] });
        assert_eq!(done(hub.call(App::Gmail, None, "search_threads", &args, None).await.unwrap()), "found 2");

        let Outcome::Ask(approval) = hub.call(App::Gmail, None, "send_message", &args, None).await.unwrap() else {
            panic!("it should ask")
        };
        assert_eq!((approval.message.as_str(), approval.choices.len()), ("To: ana", 2));
        let answer = Answer { approval, choice: "ALLOW_ONCE".into() };
        assert_eq!(done(hub.call(App::Gmail, None, "send_message", &args, Some(&answer)).await.unwrap()), "sent");

        let about = hub.describe(App::Gmail, &json!({ "messageId": "m1" })).await;
        assert_eq!(
            about,
            [("About the email".into(), "Invoice".into()), ("From".into(), "ana@example.com".to_owned())]
        );

        // The token stops working: renewed once, and the new one is kept for the next launch.
        fake.lock().unwrap().access = "other".into();
        assert_eq!(done(hub.call(App::Gmail, None, "search_threads", &args, None).await.unwrap()), "found 2");
        assert_eq!(fake.lock().unwrap().refreshes, 1);
        let next = Connectors::for_tests(secrets.clone(), &base).unwrap();
        assert_eq!(done(next.call(App::Gmail, None, "search_threads", &args, None).await.unwrap()), "found 2");
        assert_eq!(fake.lock().unwrap().refreshes, 1);

        // Renewing is refused: I have to sign in again.
        {
            let mut fake = fake.lock().unwrap();
            fake.access = "other".into();
            fake.ended = true;
        }
        let refused = hub.call(App::Gmail, None, "search_threads", &args, None).await;
        assert!(matches!(refused, Err(ConnectError::SignInAgain(App::Gmail))));

        hub.sign_out(App::Gmail, true).await.unwrap();
        assert_eq!(secrets.read("gmail").await.unwrap(), None);
        assert!(fake.lock().unwrap().seen.iter().any(|(path, ..)| path == "/revoke"));
    }

    #[tokio::test]
    async fn slack_keeps_a_session_and_names_channels() {
        let (base, fake) = start().await;
        let hub = Connectors::for_tests(Secrets::memory(), &base).unwrap();
        let label = hub.sign_in(App::Slack, "123.456", "", browser).await.unwrap();
        assert_eq!(label.as_deref(), Some("Acme"));
        assert_eq!(done(hub.call(App::Slack, None, "slack_read_channel", &json!({}), None).await.unwrap()), "found 2");
        assert_eq!(done(hub.call(App::Slack, None, "slack_read_channel", &json!({}), None).await.unwrap()), "found 2");
        let started = fake.lock().unwrap().seen.iter().filter(|(.., body)| body.contains("\"initialize\"")).count();
        assert_eq!(started, 1);
        let to = hub.describe(App::Slack, &json!({ "channel_id": "C1" })).await;
        assert_eq!(to, [("To".to_owned(), "#general".to_owned())]);
        assert!(hub.describe(App::Slack, &json!({ "channel_id": "../x" })).await.is_empty());
    }

    /// Goni keeps a sign-in in the real Keychain. Ignored by default: it touches the login Keychain.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore]
    async fn the_keychain_keeps_secrets() {
        let secrets = Secrets::Keychain;
        let entry = format!("goni-test-{}", std::process::id());
        assert_eq!(secrets.read(&entry).await.unwrap(), None);
        secrets.save(&entry, "one".into()).await.unwrap();
        secrets.save(&entry, "two".into()).await.unwrap();
        assert_eq!(secrets.read(&entry).await.unwrap().as_deref(), Some("two"));
        secrets.delete(&entry).await.unwrap();
        secrets.delete(&entry).await.unwrap();
        assert_eq!(secrets.read(&entry).await.unwrap(), None);
    }
}
