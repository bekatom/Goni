//! Listens for phones. A connection goes: WebSocket, Noise handshake, the phone's [`Hello`], and only
//! then anything about chats. Whatever goes wrong before that, the stranger just sees it close.

use std::collections::HashMap;
use std::future::Future;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use goni_core::{Message, MessageStatus};
use snow::{Builder, TransportState};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Semaphore, broadcast, mpsc, oneshot};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::{interval, timeout};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::{self, Bytes, protocol::WebSocketConfig};

use crate::keys::{MacKey, PAIR, PairingCode, RESUME, hex};
use crate::protocol::{Answer, Ask, Event, Hello, Request, ToPhone, VERSION};

/// One encrypted message: Noise allows 65,535 bytes, 16 of them its seal. Longer ones go in parts,
/// each starting with a byte that says whether more follow.
const PART: usize = 65_000;
const FRAME: usize = 65_535;
/// The longest a phone may send in all: a 20 MB file as base64, and a little more.
const LONGEST: usize = 28 * 1024 * 1024;
const HELLO_LONGEST: usize = 4096;
/// How long a stranger has to prove itself.
const PROVE_TIME: Duration = Duration::from_secs(8);
/// Connections that have not proved themselves yet.
const STRANGERS: usize = 8;
/// How long the person has to answer on the Mac.
const CONFIRM_TIME: Duration = Duration::from_secs(60);
const SEND_TIME: Duration = Duration::from_secs(30);
const PING: Duration = Duration::from_secs(20);
/// Silence after which a phone is gone.
const GONE: Duration = Duration::from_secs(60);
/// How often the text an agent is writing goes to a phone.
const STREAMING: Duration = Duration::from_millis(250);
/// Requests of one phone worked on at a time.
const AT_ONCE: usize = 8;
/// Wrong secrets after which a pairing code stops working.
const WRONG_TRIES: u8 = 5;
const NAME_LONGEST: usize = 60;

#[derive(Debug, thiserror::Error)]
pub enum RemoteError {
    #[error("could not listen for phones: {0}")]
    Listen(std::io::Error),
    #[error("the encryption failed: {0}")]
    Noise(#[from] snow::Error),
    #[error("the connection failed: {0}")]
    Socket(#[from] tungstenite::Error),
    #[error("the Mac's key could not be made")]
    Key,
    #[error("the QR code could not be made")]
    Qr,
    #[error("the phone did not follow the rules: {0}")]
    Refused(&'static str),
}

/// What the app does for phones.
pub trait Host: Send + Sync + 'static {
    /// What this Mac is called.
    fn mac_name(&self) -> String;
    /// The id of the paired phone with this public key.
    fn phone(&self, key: &str) -> impl Future<Output = Option<String>> + Send;
    /// Asks the person at the Mac whether to add a phone that knew the code, and keeps it.
    fn add(&self, name: String, key: String) -> impl Future<Output = Option<String>> + Send;
    /// A phone came or went.
    fn changed(&self, phone_id: &str) -> impl Future<Output = ()> + Send;
    /// Does what a phone asks; the error is a sentence for the person.
    fn answer(&self, phone_id: String, ask: Ask) -> impl Future<Output = Result<Answer, String>> + Send;
}

pub struct Remote<H> {
    key: MacKey,
    host: H,
    code: Mutex<Option<PairingCode>>,
    /// Phone id → its one connection. Dropping the sender ends it.
    online: Mutex<HashMap<String, (u64, oneshot::Sender<()>)>>,
    counter: std::sync::atomic::AtomicU64,
    events: broadcast::Sender<Event>,
    strangers: Semaphore,
}

/// Phones can connect while this exists.
pub struct Listening {
    pub port: u16,
    task: JoinHandle<()>,
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<H: Host> Remote<H> {
    pub fn new(key: MacKey, host: H) -> Arc<Self> {
        Arc::new(Self {
            key,
            host,
            code: Mutex::default(),
            online: Mutex::default(),
            counter: std::sync::atomic::AtomicU64::default(),
            events: broadcast::channel(512).0,
            strangers: Semaphore::new(STRANGERS),
        })
    }

    pub fn host(&self) -> &H {
        &self.host
    }

    /// Starts listening, for IPv4 and IPv6 alike: a Mac's `.local` name gives both.
    pub async fn listen(self: &Arc<Self>, port: u16) -> Result<Listening, RemoteError> {
        let listener = match TcpListener::bind((Ipv6Addr::UNSPECIFIED, port)).await {
            Err(e) if e.kind() != std::io::ErrorKind::AddrInUse => TcpListener::bind(("0.0.0.0", port)).await,
            bound => bound,
        }
        .map_err(RemoteError::Listen)?;
        let port = listener.local_addr().map_err(RemoteError::Listen)?.port();
        let remote = Arc::clone(self);
        let task = tokio::spawn(async move {
            // Dropped with this task, which ends every connection.
            let mut connections = JoinSet::new();
            loop {
                tokio::select! {
                    accepted = listener.accept() => match accepted {
                        Ok((stream, from)) => {
                            let remote = Arc::clone(&remote);
                            connections.spawn(async move { remote.serve(stream, from).await });
                        }
                        // Out of file handles, say: try again a little later.
                        Err(_) => tokio::time::sleep(Duration::from_millis(500)).await,
                    },
                    Some(_) = connections.join_next(), if !connections.is_empty() => {}
                }
            }
        });
        Ok(Listening { port, task })
    }

    /// Makes a new pairing code (the one before stops working) and returns what its QR code says.
    pub fn new_code(&self, hosts: &[String], port: u16) -> Result<String, RemoteError> {
        let code = PairingCode::new()?;
        let link = code.link(&self.key, hosts, port);
        *lock(&self.code) = Some(code);
        Ok(link)
    }

    pub fn cancel_code(&self) {
        *lock(&self.code) = None;
    }

    pub fn is_online(&self, phone_id: &str) -> bool {
        lock(&self.online).contains_key(phone_id)
    }

    /// Ends a phone's connection.
    pub fn disconnect(&self, phone_id: &str) {
        lock(&self.online).remove(phone_id);
    }

    /// Ends every connection, when phones are turned off.
    pub fn disconnect_all(&self) {
        self.cancel_code();
        lock(&self.online).clear();
    }

    /// Tells every connected phone.
    pub fn send(&self, event: Event) {
        // No phone is connected: fine.
        let _ = self.events.send(event);
    }

    async fn serve(self: Arc<Self>, stream: TcpStream, from: SocketAddr) {
        if !stream.local_addr().is_ok_and(|to| is_near(from.ip(), to.ip())) {
            return;
        }
        // Why a stranger failed is no use to anyone, and goes nowhere but the debug log.
        if let Err(error) = self.talk(stream).await {
            tracing::debug!(%error, "a phone's connection ended");
        }
    }

    async fn talk(self: &Arc<Self>, stream: TcpStream) -> Result<(), RemoteError> {
        let (mut line, key, pairing, hello) = {
            let _place = self.strangers.try_acquire().map_err(|_| RemoteError::Refused("too many strangers"))?;
            timeout(PROVE_TIME, self.prove(stream)).await.map_err(|_| RemoteError::Refused("too slow"))??
        };
        let phone_id = if pairing {
            let name = clean_name(&hello.name);
            match timeout(CONFIRM_TIME, self.host.add(name, key.clone())).await {
                Ok(Some(id)) => id,
                _ => return line.send(&ToPhone::Declined).await,
            }
        } else {
            self.host.phone(&key).await.ok_or(RemoteError::Refused("unknown phone"))?
        };
        let number = self.counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (stay, mut leave) = oneshot::channel();
        // A phone that comes back before its old connection was noticed as gone replaces it.
        lock(&self.online).insert(phone_id.clone(), (number, stay));
        // Removed while it was connecting? Whoever removes it from here on finds it in `online`.
        let result = if self.host.phone(&key).await.as_ref() == Some(&phone_id) {
            self.host.changed(&phone_id).await;
            tokio::select! {
                result = self.session(&mut line, &phone_id) => result,
                _ = &mut leave => Ok(()),
            }
        } else {
            Err(RemoteError::Refused("removed"))
        };
        {
            let mut online = lock(&self.online);
            if online.get(&phone_id).is_some_and(|(n, _)| *n == number) {
                online.remove(&phone_id);
            }
        }
        self.host.changed(&phone_id).await;
        let _ = timeout(Duration::from_secs(1), line.ws.close(None)).await;
        result
    }

    /// The handshake and the phone's first message, which proves that it holds its private key now
    /// (and is no recording) and, for a new phone, that it knows the code's secret.
    async fn prove(&self, stream: TcpStream) -> Result<(Line, String, bool, Hello), RemoteError> {
        let limits = WebSocketConfig::default().max_message_size(Some(FRAME + 2)).max_frame_size(Some(FRAME + 2));
        let mut ws = tokio_tungstenite::accept_async_with_config(stream, Some(limits)).await?;
        let first = next_frame(&mut ws).await?.ok_or(RemoteError::Refused("left"))?;
        let [version, kind, handshake @ ..] = first.as_ref() else { return Err(RemoteError::Refused("empty")) };
        if *version != VERSION {
            // The one thing a stranger is told, so that an old app can say "Update Goni".
            let frame = tungstenite::protocol::CloseFrame { code: 4001.into(), reason: "version".into() };
            let _ = ws.close(Some(frame)).await;
            return Err(RemoteError::Refused("another version"));
        }
        let pairing = match kind {
            0 => true,
            1 => false,
            _ => return Err(RemoteError::Refused("unknown kind")),
        };
        let secret = if pairing { Some(self.open_secret().ok_or(RemoteError::Refused("no code"))?) } else { None };
        let mut handshake_state = {
            let prologue = [*version, *kind];
            let name = if pairing { PAIR } else { RESUME };
            let mut builder = Builder::new(name.parse()?).local_private_key(&self.key.private)?.prologue(&prologue)?;
            if let Some(secret) = &secret {
                builder = builder.psk(2, secret)?;
            }
            builder.build_responder()?
        };
        let mut buffer = vec![0; FRAME];
        handshake_state.read_message(handshake, &mut buffer)?;
        let key = hex(handshake_state.get_remote_static().ok_or(RemoteError::Refused("no key"))?);
        if !pairing && self.host.phone(&key).await.is_none() {
            return Err(RemoteError::Refused("unknown phone"));
        }
        let length = handshake_state.write_message(&[], &mut buffer)?;
        ws.send(tungstenite::Message::binary(buffer[..length].to_vec())).await?;
        let mut line = Line { ws, noise: handshake_state.into_transport_mode()?, buffer, partial: Vec::new() };
        let hello = line.hello().await;
        if let Some(secret) = secret {
            self.use_code(&secret, hello.is_ok())?;
        }
        Ok((line, key, pairing, hello?))
    }

    fn open_secret(&self) -> Option<[u8; 32]> {
        lock(&self.code).as_ref().filter(|c| Instant::now() < c.until).map(|c| c.secret)
    }

    /// Uses the code up when its secret was right, and counts the try when it was not.
    fn use_code(&self, secret: &[u8; 32], right: bool) -> Result<(), RemoteError> {
        let mut code = lock(&self.code);
        // Gone when another phone used it meanwhile, or when I made a new one.
        let open = code.as_mut().filter(|c| c.secret == *secret).ok_or(RemoteError::Refused("used code"))?;
        if !right {
            open.failed += 1;
            if open.failed < WRONG_TRIES {
                return Ok(());
            }
        }
        *code = None;
        Ok(())
    }

    /// Requests, answers and events, until the phone goes.
    async fn session(self: &Arc<Self>, line: &mut Line, phone_id: &str) -> Result<(), RemoteError> {
        let mut events = self.events.subscribe();
        line.send(&ToPhone::Welcome { mac: self.host.mac_name() }).await?;
        let (done, mut answers) = mpsc::channel(AT_ONCE);
        let mut working = 0;
        let mut writing: HashMap<String, Message> = HashMap::new();
        let mut flush = interval(STREAMING);
        flush.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut ping = interval(PING);
        let mut heard = Instant::now();
        loop {
            tokio::select! {
                frame = line.ws.next(), if working < AT_ONCE => {
                    heard = Instant::now();
                    let frame = match frame {
                        Some(Ok(tungstenite::Message::Binary(frame))) => frame,
                        Some(Ok(tungstenite::Message::Ping(_) | tungstenite::Message::Pong(_))) => continue,
                        None | Some(Ok(tungstenite::Message::Close(_))) => return Ok(()),
                        Some(Ok(_)) => return Err(RemoteError::Refused("not encrypted")),
                        Some(Err(error)) => return Err(error.into()),
                    };
                    let Some(text) = line.open(&frame, LONGEST)? else { continue };
                    let Request { id, ask } = match serde_json::from_slice(&text) {
                        Ok(request) => request,
                        // A newer app may ask for something this Mac doesn't know.
                        Err(_) => {
                            let id = serde_json::from_slice::<OnlyId>(&text)
                                .map_err(|_| RemoteError::Refused("not a request"))?
                                .id;
                            let message = "The Goni on your Mac can't do that from a phone.".into();
                            line.send(&ToPhone::Refused { id, message }).await?;
                            continue;
                        }
                    };
                    working += 1;
                    let (remote, done, phone_id) = (Arc::clone(self), done.clone(), phone_id.to_owned());
                    // On its own, so that losing the connection never stops it halfway.
                    tokio::spawn(async move {
                        let reply = match remote.host.answer(phone_id, ask).await {
                            Ok(answer) => ToPhone::Answer { id, answer: Box::new(answer) },
                            Err(message) => ToPhone::Refused { id, message },
                        };
                        let _ = done.send(reply).await;
                    });
                }
                Some(reply) = answers.recv() => {
                    working -= 1;
                    line.send(&reply).await?;
                }
                event = events.recv() => match event {
                    Ok(Event::Message { message }) if message.status == MessageStatus::Streaming => {
                        writing.insert(message.id.clone(), message);
                    }
                    Ok(event) => {
                        // The finished message, or its end, makes what was waiting old.
                        match &event {
                            Event::Message { message } => { writing.remove(&message.id); }
                            Event::MessageDeleted { id, .. } => { writing.remove(id); }
                            _ => {}
                        }
                        line.send(&ToPhone::Event { event: Box::new(event) }).await?;
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        writing.clear();
                        line.send(&ToPhone::Event { event: Box::new(Event::Reload) }).await?;
                    }
                    Err(broadcast::error::RecvError::Closed) => return Ok(()),
                },
                _ = flush.tick(), if !writing.is_empty() => {
                    for (_, message) in writing.drain() {
                        line.send(&ToPhone::Event { event: Box::new(Event::Message { message }) }).await?;
                    }
                }
                _ = ping.tick() => {
                    if working < AT_ONCE && heard.elapsed() > GONE {
                        return Err(RemoteError::Refused("silent"));
                    }
                    timeout(SEND_TIME, line.ws.send(tungstenite::Message::Ping(Bytes::new())))
                        .await
                        .map_err(|_| RemoteError::Refused("stuck"))??;
                }
            }
        }
    }
}

#[derive(serde::Deserialize)]
struct OnlyId {
    id: u32,
}

async fn next_frame(ws: &mut WebSocketStream<TcpStream>) -> Result<Option<Bytes>, RemoteError> {
    loop {
        match ws.next().await {
            Some(Ok(tungstenite::Message::Binary(bytes))) => return Ok(Some(bytes)),
            Some(Ok(tungstenite::Message::Ping(_) | tungstenite::Message::Pong(_))) => {}
            None | Some(Ok(tungstenite::Message::Close(_))) => return Ok(None),
            Some(Ok(_)) => return Err(RemoteError::Refused("not encrypted")),
            Some(Err(error)) => return Err(error.into()),
        }
    }
}

/// An encrypted connection.
struct Line {
    ws: WebSocketStream<TcpStream>,
    noise: TransportState,
    buffer: Vec<u8>,
    /// The parts so far of a long message.
    partial: Vec<u8>,
}

impl Line {
    async fn hello(&mut self) -> Result<Hello, RemoteError> {
        loop {
            let frame = next_frame(&mut self.ws).await?.ok_or(RemoteError::Refused("left"))?;
            if let Some(text) = self.open(&frame, HELLO_LONGEST)? {
                return serde_json::from_slice(&text).map_err(|_| RemoteError::Refused("no hello"));
            }
        }
    }

    /// Decrypts a part; the whole message once its last part is in.
    fn open(&mut self, frame: &[u8], longest: usize) -> Result<Option<Vec<u8>>, RemoteError> {
        let length = self.noise.read_message(frame, &mut self.buffer)?;
        let (more, part) = self.buffer[..length].split_first().ok_or(RemoteError::Refused("empty"))?;
        if self.partial.len() + part.len() > longest {
            return Err(RemoteError::Refused("too long"));
        }
        self.partial.extend_from_slice(part);
        Ok(if *more == 0 { Some(std::mem::take(&mut self.partial)) } else { None })
    }

    async fn send(&mut self, message: &ToPhone) -> Result<(), RemoteError> {
        let text = serde_json::to_vec(message).map_err(|_| RemoteError::Refused("could not be written"))?;
        let mut parts = text.chunks(PART).peekable();
        while let Some(part) = parts.next() {
            let mut plain = Vec::with_capacity(part.len() + 1);
            plain.push(u8::from(parts.peek().is_some()));
            plain.extend_from_slice(part);
            let length = self.noise.write_message(&plain, &mut self.buffer)?;
            let frame = tungstenite::Message::binary(self.buffer[..length].to_vec());
            timeout(SEND_TIME, self.ws.send(frame)).await.map_err(|_| RemoteError::Refused("stuck"))??;
        }
        Ok(())
    }
}

/// Whether the other side is on this Mac's own network (or a private one such as Tailscale), so that a
/// Mac with a public address does not answer the whole internet.
fn is_near(from: IpAddr, to: IpAddr) -> bool {
    match (from.to_canonical(), to.to_canonical()) {
        (IpAddr::V4(from), _) => {
            let shared = from.octets()[0] == 100 && (64..128).contains(&from.octets()[1]);
            from.is_private() || from.is_loopback() || from.is_link_local() || shared
        }
        (IpAddr::V6(from), IpAddr::V6(to)) => {
            from.is_loopback()
                || from.is_unicast_link_local()
                || from.is_unique_local()
                || from.segments()[..4] == to.segments()[..4]
        }
        (IpAddr::V6(_), IpAddr::V4(_)) => false,
    }
}

/// A phone's name for my eyes: one short line, without characters that could disguise it.
fn clean_name(name: &str) -> String {
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
    };
    let name: String = name.chars().filter(|c| !hidden(*c)).take(NAME_LONGEST).collect();
    let name = name.trim();
    if name.is_empty() { "Phone".into() } else { name.into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_near_addresses_are_answered() {
        let near = |from: &str, to: &str| is_near(from.parse().unwrap(), to.parse().unwrap());
        for from in ["192.168.1.5", "10.0.0.2", "172.16.3.4", "127.0.0.1", "169.254.1.1", "100.100.1.1"] {
            assert!(near(from, "192.168.1.2"), "{from}");
            assert!(near(&format!("::ffff:{from}"), "::ffff:192.168.1.2"), "{from}");
        }
        assert!(near("fe80::1", "fe80::2") && near("fd00::1", "fd00:1::2") && near("::1", "::1"));
        assert!(near("2a0d:1:2:3::5", "2a0d:1:2:3:9::7"), "the same home network");
        for from in ["8.8.8.8", "::ffff:8.8.8.8", "100.128.0.1", "172.32.0.1"] {
            assert!(!near(from, "192.168.1.2"), "{from}");
        }
        assert!(!near("2a0d:1:2:4::5", "2a0d:1:2:3::7"), "another network");
    }

    #[test]
    fn names_are_short_and_plain() {
        assert_eq!(clean_name("  Beka's iPhone \n"), "Beka's iPhone");
        assert_eq!(clean_name("a\u{202e}b\u{0}c"), "abc");
        assert_eq!(clean_name("\u{200b} "), "Phone");
        assert_eq!(clean_name(&"é".repeat(500)).chars().count(), NAME_LONGEST);
    }
}
