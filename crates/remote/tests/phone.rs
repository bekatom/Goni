//! A pretend phone against the real listener: pairing, coming back, and everything that must fail.

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use futures_util::{SinkExt, StreamExt};
    use goni_core::{Author, Message, MessageStatus};
    use goni_remote::protocol::{Answer, Ask, Event, ToPhone};
    use goni_remote::{Host, Listening, MacKey, Remote};
    use snow::{Builder, TransportState};
    use tokio::net::TcpStream;
    use tokio::time::timeout;
    use tokio_tungstenite::WebSocketStream;
    use tokio_tungstenite::tungstenite;

    const PAIR: &str = "Noise_IKpsk2_25519_ChaChaPoly_SHA256";
    const RESUME: &str = "Noise_IK_25519_ChaChaPoly_SHA256";

    /// A Mac whose person says yes or no at once.
    #[derive(Default)]
    struct Fake {
        says_no: bool,
        phones: Mutex<Vec<(String, String)>>,
        asked: Mutex<Vec<String>>,
        finished: AtomicUsize,
    }

    impl Host for Fake {
        fn mac_name(&self) -> String {
            "Test Mac".into()
        }
        async fn phone(&self, key: &str) -> Option<String> {
            self.phones.lock().unwrap().iter().find(|(_, k)| k == key).map(|(id, _)| id.clone())
        }
        async fn add(&self, name: String, key: String) -> Option<String> {
            self.asked.lock().unwrap().push(name.clone());
            if self.says_no {
                return None;
            }
            self.phones.lock().unwrap().push((name.clone(), key));
            Some(name)
        }
        async fn changed(&self, _: &str) {}
        async fn answer(&self, _: String, ask: Ask) -> Result<Answer, String> {
            match ask {
                Ask::Search { query } if query == "slow" => {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    self.finished.fetch_add(1, Ordering::SeqCst);
                    Ok(Answer::Done)
                }
                Ask::Attach { data, name, mime } => {
                    Ok(Answer::File { attachment: goni_core::Attachment { id: "f".into(), name, mime, size: 0 }, data })
                }
                Ask::Home => Ok(Answer::Done),
                _ => Err("no".into()),
            }
        }
    }

    struct Phone {
        ws: WebSocketStream<TcpStream>,
        noise: TransportState,
    }

    type Failure = Box<dyn std::error::Error>;

    struct Keys {
        private: Vec<u8>,
        public: String,
    }

    fn keys() -> Keys {
        let pair = Builder::new(RESUME.parse().unwrap()).generate_keypair().unwrap();
        Keys { private: pair.private, public: pair.public.iter().map(|b| format!("{b:02x}")).collect() }
    }

    fn unhex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
    }

    /// The Mac's key and the secret from a pairing link.
    fn scan(link: &str) -> (Vec<u8>, Vec<u8>) {
        let part = |name: &str| {
            let (_, rest) = link.split_once(&format!("&{name}=")).unwrap();
            unhex(rest.split('&').next().unwrap())
        };
        (part("k"), part("s"))
    }

    impl Phone {
        async fn socket(port: u16) -> WebSocketStream<TcpStream> {
            let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            tokio_tungstenite::client_async(format!("ws://127.0.0.1:{port}"), stream).await.unwrap().0
        }

        /// The handshake, without the hello.
        async fn handshake(port: u16, me: &Keys, mac: &[u8], secret: Option<&[u8]>) -> Result<Self, Failure> {
            let mut ws = Self::socket(port).await;
            let start = [1, u8::from(secret.is_none())];
            let secret: Option<[u8; 32]> = secret.map(|s| s.try_into().unwrap());
            let mut builder = Builder::new(if secret.is_some() { PAIR } else { RESUME }.parse()?)
                .local_private_key(&me.private)?
                .remote_public_key(mac)?
                .prologue(&start)?;
            if let Some(secret) = &secret {
                builder = builder.psk(2, secret)?;
            }
            let mut state = builder.build_initiator()?;
            let mut buffer = vec![0; 65_535];
            let length = state.write_message(&[], &mut buffer)?;
            let mut first = start.to_vec();
            first.extend_from_slice(&buffer[..length]);
            ws.send(tungstenite::Message::binary(first)).await?;
            let answer = Self::frame(&mut ws).await?;
            state.read_message(&answer, &mut buffer)?;
            Ok(Self { ws, noise: state.into_transport_mode()? })
        }

        async fn join(
            port: u16,
            me: &Keys,
            mac: &[u8],
            secret: Option<&[u8]>,
            name: &str,
        ) -> Result<(Self, ToPhone), Failure> {
            let mut phone = Self::handshake(port, me, mac, secret).await?;
            phone.say(&serde_json::json!({ "name": name }).to_string()).await?;
            let first = phone.read().await?;
            Ok((phone, first))
        }

        async fn frame(ws: &mut WebSocketStream<TcpStream>) -> Result<Vec<u8>, Failure> {
            loop {
                match timeout(Duration::from_secs(3), ws.next()).await?.ok_or("closed")?? {
                    tungstenite::Message::Binary(b) => return Ok(b.to_vec()),
                    tungstenite::Message::Close(why) => {
                        return Err(format!("closed {}", why.map_or(0, |w| u16::from(w.code))).into());
                    }
                    _ => {}
                }
            }
        }

        async fn say(&mut self, text: &str) -> Result<(), Failure> {
            let mut parts = text.as_bytes().chunks(65_000).peekable();
            let mut buffer = vec![0; 65_535];
            while let Some(part) = parts.next() {
                let mut plain = vec![u8::from(parts.peek().is_some())];
                plain.extend_from_slice(part);
                let length = self.noise.write_message(&plain, &mut buffer)?;
                self.ws.send(tungstenite::Message::binary(buffer[..length].to_vec())).await?;
            }
            Ok(())
        }

        async fn read(&mut self) -> Result<ToPhone, Failure> {
            let mut text = Vec::new();
            let mut buffer = vec![0; 65_535];
            loop {
                let frame = Self::frame(&mut self.ws).await?;
                let length = self.noise.read_message(&frame, &mut buffer)?;
                text.extend_from_slice(&buffer[1..length]);
                if buffer[0] == 0 {
                    return Ok(serde_json::from_slice(&text)?);
                }
            }
        }

        async fn ask(&mut self, ask: serde_json::Value) -> Result<ToPhone, Failure> {
            self.say(&serde_json::json!({ "id": 7, "ask": ask }).to_string()).await?;
            self.read().await
        }

        async fn is_closed(&mut self) -> bool {
            Self::frame(&mut self.ws).await.is_err_and(|e| e.to_string() != "deadline has elapsed")
        }
    }

    async fn mac(says_no: bool) -> (Arc<Remote<Fake>>, Listening) {
        let remote = Remote::new(MacKey::generate().unwrap(), Fake { says_no, ..Fake::default() });
        let listening = remote.listen(0).await.unwrap();
        (remote, listening)
    }

    /// A Mac with a paired phone.
    async fn paired() -> (Arc<Remote<Fake>>, Listening, Keys, Vec<u8>, Phone) {
        let (remote, listening) = mac(false).await;
        let (key, secret) = scan(&remote.new_code(&["mac.local".into()], listening.port).unwrap());
        let me = keys();
        let (phone, first) = Phone::join(listening.port, &me, &key, Some(&secret), "iPhone").await.unwrap();
        assert!(matches!(first, ToPhone::Welcome { mac } if mac == "Test Mac"));
        (remote, listening, me, key, phone)
    }

    fn message(id: &str, body: &str, status: MessageStatus) -> Message {
        serde_json::from_value(serde_json::json!({
            "id": id, "roomId": "r", "author": Author::Agent { id: "a".into() }, "body": body, "createdAt": 1,
            "status": status, "steps": [], "error": null, "hops": 0, "errorAction": null, "threadId": null,
            "replyCount": 0, "lastReplyAt": null, "attachments": [], "scheduleId": null, "scheduleTitle": null,
            "pinnedAt": null, "artifacts": [], "effort": null, "todos": []
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn a_phone_pairs_and_comes_back() {
        let (remote, listening, me, key, mut phone) = paired().await;
        assert!(remote.is_online("iPhone"));
        assert!(matches!(phone.ask(serde_json::json!({"op": "home"})).await.unwrap(), ToPhone::Answer { id: 7, .. }));
        drop(phone);
        let (mut again, first) = Phone::join(listening.port, &me, &key, None, "renamed").await.unwrap();
        assert!(matches!(first, ToPhone::Welcome { .. }));
        assert!(matches!(again.ask(serde_json::json!({"op": "home"})).await.unwrap(), ToPhone::Answer { .. }));
        assert_eq!(remote.host().asked.lock().unwrap().len(), 1, "I was asked only when it paired");
    }

    #[tokio::test]
    async fn a_code_works_once_and_only_with_its_secret() {
        let (remote, listening) = mac(false).await;
        let port = listening.port;
        // No code is open.
        let some_key = keys();
        assert!(Phone::join(port, &some_key, &unhex(&keys().public), Some(&[1; 32]), "x").await.is_err());

        let (key, secret) = scan(&remote.new_code(&[], port).unwrap());
        assert!(Phone::join(port, &keys(), &key, Some(&[1; 32]), "wrong secret").await.is_err());
        assert!(Phone::join(port, &keys(), &unhex(&keys().public), Some(&secret), "wrong Mac").await.is_err());
        assert!(Phone::join(port, &keys(), &key, Some(&secret), "right").await.is_ok());
        assert!(Phone::join(port, &keys(), &key, Some(&secret), "second use").await.is_err());
        assert_eq!(*remote.host().asked.lock().unwrap(), ["right"]);

        // A new code ends the one before; five wrong secrets end a code.
        let (_, old) = scan(&remote.new_code(&[], port).unwrap());
        let (_, new) = scan(&remote.new_code(&[], port).unwrap());
        assert!(Phone::join(port, &keys(), &key, Some(&old), "old code").await.is_err());
        for _ in 0..5 {
            // The phone itself notices; a cheating one says hello anyway.
            let _ = cheat(port, &key).await;
        }
        assert!(Phone::join(port, &keys(), &key, Some(&new), "too late").await.is_err());

        let (_, cancelled) = scan(&remote.new_code(&[], port).unwrap());
        remote.cancel_code();
        assert!(Phone::join(port, &keys(), &key, Some(&cancelled), "cancelled").await.is_err());
        assert_eq!(remote.host().asked.lock().unwrap().len(), 1);
    }

    /// Knows the Mac's key but not the secret, and sends nonsense as its hello.
    async fn cheat(port: u16, mac: &[u8]) -> Result<(), Failure> {
        let mut ws = Phone::socket(port).await;
        let me = keys();
        let mut state = Builder::new(PAIR.parse()?)
            .local_private_key(&me.private)?
            .remote_public_key(mac)?
            .prologue(&[1, 0])?
            .psk(2, &[9; 32])?
            .build_initiator()?;
        let mut buffer = vec![0; 65_535];
        let length = state.write_message(&[], &mut buffer)?;
        let mut first = vec![1, 0];
        first.extend_from_slice(&buffer[..length]);
        ws.send(tungstenite::Message::binary(first)).await?;
        Phone::frame(&mut ws).await?;
        ws.send(tungstenite::Message::binary(vec![0; 40])).await?;
        Phone::frame(&mut ws).await?;
        Ok(())
    }

    #[tokio::test]
    async fn i_can_say_no_on_the_mac() {
        let (remote, listening) = mac(true).await;
        let (key, secret) = scan(&remote.new_code(&[], listening.port).unwrap());
        let me = keys();
        let (mut phone, first) = Phone::join(listening.port, &me, &key, Some(&secret), "a\u{202e}b").await.unwrap();
        assert!(matches!(first, ToPhone::Declined));
        assert!(phone.is_closed().await);
        assert_eq!(*remote.host().asked.lock().unwrap(), ["ab"], "a disguised name is cleaned");
        assert!(Phone::join(listening.port, &me, &key, None, "back").await.is_err());
    }

    #[tokio::test]
    async fn a_removed_phone_is_cut_off_at_once() {
        let (remote, listening, me, key, mut phone) = paired().await;
        remote.host().phones.lock().unwrap().clear();
        remote.disconnect("iPhone");
        assert!(phone.is_closed().await);
        assert!(!remote.is_online("iPhone"));
        assert!(Phone::join(listening.port, &me, &key, None, "iPhone").await.is_err());
        // A stranger that knows the Mac's key gets no further.
        assert!(Phone::join(listening.port, &keys(), &key, None, "stranger").await.is_err());
    }

    #[tokio::test]
    async fn turning_phones_off_ends_everything() {
        let (remote, listening, _, _, mut phone) = paired().await;
        let port = listening.port;
        remote.disconnect_all();
        drop(listening);
        assert!(phone.is_closed().await);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    }

    #[tokio::test]
    async fn requests_off_the_list_are_refused() {
        let (_remote, _listening, _, _, mut phone) = paired().await;
        for op in ["deleteRoom", "createAgent", "setApiKey", "saveSettings"] {
            let reply = phone.ask(serde_json::json!({"op": op, "id": "1"})).await.unwrap();
            assert!(matches!(reply, ToPhone::Refused { id: 7, .. }), "{op}");
        }
        // It still works afterwards.
        assert!(matches!(phone.ask(serde_json::json!({"op": "home"})).await.unwrap(), ToPhone::Answer { .. }));
    }

    #[tokio::test]
    async fn broken_input_closes_the_connection() {
        let (_remote, listening, me, key, phone) = paired().await;
        drop(phone);
        let port = listening.port;
        // Before the handshake.
        for first in [vec![], vec![1], vec![1, 1], vec![1, 9, 3], vec![1, 1].into_iter().chain([7; 200]).collect()] {
            let mut ws = Phone::socket(port).await;
            ws.send(tungstenite::Message::binary(first)).await.unwrap();
            assert!(Phone::frame(&mut ws).await.is_err());
        }
        let mut ws = Phone::socket(port).await;
        ws.send(tungstenite::Message::text("hello")).await.unwrap();
        assert!(Phone::frame(&mut ws).await.is_err());
        // Another version is told so.
        let mut ws = Phone::socket(port).await;
        ws.send(tungstenite::Message::binary(vec![99, 1, 0])).await.unwrap();
        assert_eq!(Phone::frame(&mut ws).await.unwrap_err().to_string(), "closed 4001");
        // Not a WebSocket at all.
        let mut raw = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut raw, b"GET / HTTP/1.0\r\n\r\n").await.unwrap();

        // After it: noise that does not decrypt, plain text, a request that is not JSON, a frame too big.
        let bad = [
            tungstenite::Message::binary(vec![5; 100]),
            tungstenite::Message::text("{}"),
            tungstenite::Message::binary(vec![5; 70_000]),
        ];
        for frame in bad {
            let (mut phone, _) = Phone::join(port, &me, &key, None, "iPhone").await.unwrap();
            let _ = phone.ws.send(frame).await;
            assert!(phone.is_closed().await);
        }
        let (mut phone, _) = Phone::join(port, &me, &key, None, "iPhone").await.unwrap();
        phone.say("not json").await.unwrap();
        assert!(phone.is_closed().await);
        // An endless hello.
        let mut phone = Phone::handshake(port, &me, &key, None).await.unwrap();
        let _ = phone.say(&"x".repeat(10_000)).await;
        assert!(phone.is_closed().await);
        // And a good phone still gets in.
        assert!(Phone::join(port, &me, &key, None, "iPhone").await.is_ok());
    }

    #[tokio::test]
    async fn a_recording_of_a_phone_is_useless() {
        let (remote, listening, me, key, phone) = paired().await;
        drop(phone);
        tokio::time::sleep(Duration::from_millis(100)).await;
        // The recorded first message gets the Mac's half of a handshake, but no one to finish it.
        let start = [1, 1];
        let mut state = Builder::new(RESUME.parse().unwrap())
            .local_private_key(&me.private)
            .unwrap()
            .remote_public_key(&key)
            .unwrap()
            .prologue(&start)
            .unwrap()
            .build_initiator()
            .unwrap();
        let mut buffer = vec![0; 65_535];
        let length = state.write_message(&[], &mut buffer).unwrap();
        let recorded: Vec<u8> = start.into_iter().chain(buffer[..length].to_vec()).collect();
        for _ in 0..2 {
            let mut ws = Phone::socket(listening.port).await;
            ws.send(tungstenite::Message::binary(recorded.clone())).await.unwrap();
            Phone::frame(&mut ws).await.unwrap();
            assert!(!remote.is_online("iPhone"));
            ws.send(tungstenite::Message::binary(vec![1; 60])).await.unwrap();
            assert!(Phone::frame(&mut ws).await.is_err());
        }
    }

    #[tokio::test]
    async fn long_messages_go_both_ways_in_parts() {
        let (_remote, _listening, _, _, mut phone) = paired().await;
        let data = "a".repeat(3_000_000);
        let reply =
            phone.ask(serde_json::json!({"op": "attach", "name": "n", "mime": "m", "data": data})).await.unwrap();
        let ToPhone::Answer { answer, .. } = reply else { panic!("refused") };
        assert!(matches!(*answer, Answer::File { data: back, .. } if back == data));
    }

    #[tokio::test]
    async fn streaming_text_is_thinned_and_ends_right() {
        let (remote, _listening, _, _, mut phone) = paired().await;
        for i in 0..100 {
            remote.send(Event::Message { message: message("m", &"x".repeat(i), MessageStatus::Streaming) });
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        remote.send(Event::Message { message: message("m", "done", MessageStatus::Complete) });
        let mut seen = Vec::new();
        loop {
            let ToPhone::Event { event } = phone.read().await.unwrap() else { panic!("not an event") };
            let Event::Message { message } = *event else { panic!("not a message") };
            seen.push(message.body.len());
            if message.status == MessageStatus::Complete {
                assert_eq!(message.body, "done");
                break;
            }
        }
        assert!((2..=8).contains(&seen.len()), "sent {} times", seen.len());
        // Nothing old comes after the finished message.
        assert!(timeout(Duration::from_millis(400), phone.read()).await.is_err());
    }

    #[tokio::test]
    async fn a_request_is_finished_even_if_the_phone_leaves() {
        let (remote, _listening, _, _, mut phone) = paired().await;
        phone.say(r#"{"id":1,"ask":{"op":"search","query":"slow"}}"#).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        remote.disconnect("iPhone");
        drop(phone);
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(remote.host().finished.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_new_connection_replaces_the_old_one() {
        let (remote, listening, me, key, mut old) = paired().await;
        let (mut new, _) = Phone::join(listening.port, &me, &key, None, "iPhone").await.unwrap();
        assert!(old.is_closed().await);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(remote.is_online("iPhone"));
        assert!(matches!(new.ask(serde_json::json!({"op": "home"})).await.unwrap(), ToPhone::Answer { .. }));
    }
}
