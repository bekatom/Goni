//! The app side: a localhost socket that takes tool calls from MCP server processes.
//!
//! One JSON line each way per connection. Only calls with a token the app handed out are served,
//! and a token only ever acts for its own agent and room.

use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

/// Longest request or reply line: an artifact is at most 1 MB, which JSON escaping can double.
const MAX_LINE: u64 = 4 * 1024 * 1024;

/// A tool call from an agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "call", rename_all = "snake_case")]
pub enum Call {
    /// Post `text` to the room; agents it @mentions start working.
    Post { text: String },
    /// The latest `limit` messages.
    Read { limit: Option<u32> },
    /// The agents I have, with their accounts and models.
    Members,
    /// Approved memories the agent may see that match `query`.
    MemorySearch { query: String, limit: Option<u32> },
    /// A new memory for everyone ("global"), this room ("room") or only this agent ("agent").
    MemoryAdd { text: String, scope: Option<String>, tags: Option<Vec<String>> },
    /// New text (and tags) for a memory.
    MemoryUpdate { id: String, text: String, tags: Option<Vec<String>> },
    /// Delete a memory.
    MemoryForget { id: String },
    /// A new artifact in the room.
    ArtifactCreate {
        title: String,
        description: Option<String>,
        #[serde(rename = "type")]
        kind: String,
        format: Option<String>,
        language: Option<String>,
        filename: Option<String>,
        content: String,
    },
    /// Changes to an artifact that is still at `base_version`.
    ArtifactUpdate {
        id: String,
        base_version: u32,
        title: Option<String>,
        description: Option<String>,
        language: Option<String>,
        filename: Option<String>,
        content: Option<String>,
    },
    /// An artifact's content (the current version, or `version`).
    ArtifactGet { id: String, version: Option<u32> },
    /// The room's artifacts, optionally of one type or matching words in the title.
    ArtifactList {
        #[serde(rename = "type")]
        kind: Option<String>,
        query: Option<String>,
    },
    /// Todos from Markdown files in the agent's working folder, shown under its reply to tick.
    TodosShow { title: Option<String>, items: Vec<TodoArg> },
    /// The connected apps the agent may use, one app's tools, or one tool in full.
    AppTools { app: Option<String>, tool: Option<String> },
    /// Use a connected app; changes wait for me. `arguments` is a JSON object as text.
    AppCall { app: String, tool: String, arguments: Option<String>, reason: Option<String> },
    /// The result of an `AppCall` that was still going.
    AppWait { id: String },
}

/// One todo as an agent names it: where it is and what it says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub struct TodoArg {
    /// The file, relative to your working folder, for example "Inbox.md" or "Projects/Goni.md".
    pub file: String,
    /// The task's line in that file, counted from 1.
    pub line: u32,
    /// The task's text as it is in the file, without the "- [ ]" box.
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct Request {
    token: String,
    call: Call,
}

#[derive(Debug, Serialize, Deserialize)]
struct Reply {
    ok: bool,
    text: String,
}

/// Who is calling: the agent and room of the session the token was made for.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Session {
    pub agent_id: String,
    pub room_id: String,
    /// Set when the agent works in a thread of the room.
    pub thread_id: Option<String>,
}

impl Session {
    pub fn new(agent_id: &str, room_id: &str, thread_id: Option<&str>) -> Self {
        Self { agent_id: agent_id.to_owned(), room_id: room_id.to_owned(), thread_id: thread_id.map(str::to_owned) }
    }
}

/// What the app does with a call. `Ok` and `Err` both go back to the agent as text.
pub trait RoomHost: Send + Sync + 'static {
    fn handle(&self, session: Session, call: Call) -> impl Future<Output = Result<String, String>> + Send;
}

#[derive(Default)]
struct Tokens {
    by_token: HashMap<String, Session>,
    by_session: HashMap<Session, String>,
}

/// The app's end. Keep it alive for as long as agents run.
pub struct Bridge {
    addr: SocketAddr,
    tokens: Arc<Mutex<Tokens>>,
}

impl Bridge {
    /// Listens on a free localhost port and serves calls with `host`. Call from within a tokio
    /// runtime; the accept loop runs on it.
    pub async fn start<H: RoomHost>(host: Arc<H>) -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let addr = listener.local_addr()?;
        let tokens = Arc::new(Mutex::new(Tokens::default()));
        let accept_tokens = Arc::clone(&tokens);
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { continue };
                let (host, tokens) = (Arc::clone(&host), Arc::clone(&accept_tokens));
                tokio::spawn(async move {
                    if let Err(error) = serve_one(stream, host, tokens).await {
                        tracing::debug!("room bridge connection failed: {error}");
                    }
                });
            }
        });
        Ok(Self { addr, tokens })
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    /// The token for an agent's session in a room (or a thread of it): the same one each time
    /// while the app runs.
    pub fn token(&self, session: Session) -> String {
        let Ok(mut tokens) = self.tokens.lock() else { return String::new() };
        if let Some(token) = tokens.by_session.get(&session) {
            return token.clone();
        }
        let token = uuid::Uuid::new_v4().simple().to_string();
        tokens.by_token.insert(token.clone(), session.clone());
        tokens.by_session.insert(session, token.clone());
        token
    }

    /// Forgets an agent's tokens (after it is deleted).
    pub fn forget_agent(&self, agent_id: &str) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.by_session.retain(|session, _| session.agent_id != agent_id);
            tokens.by_token.retain(|_, session| session.agent_id != agent_id);
        }
    }

    /// The environment for the MCP server process of that session.
    pub fn server_env(&self, session: Session) -> Vec<(String, String)> {
        vec![(crate::ADDR_ENV.to_owned(), self.addr.to_string()), (crate::TOKEN_ENV.to_owned(), self.token(session))]
    }
}

async fn serve_one<H: RoomHost>(stream: TcpStream, host: Arc<H>, tokens: Arc<Mutex<Tokens>>) -> std::io::Result<()> {
    let (read, mut write) = stream.into_split();
    let reply = match read_line(read).await {
        Ok(line) => match serde_json::from_str::<Request>(&line) {
            Ok(request) => {
                let session = tokens.lock().ok().and_then(|t| t.by_token.get(&request.token).cloned());
                match session {
                    Some(session) => host.handle(session, request.call).await,
                    None => Err("This session is no longer known to Goni.".to_owned()),
                }
            }
            Err(_) => Err("Goni could not read the request.".to_owned()),
        },
        Err(error) => Err(format!("Goni could not read the request: {error}")),
    };
    let reply = match reply {
        Ok(text) => Reply { ok: true, text },
        Err(text) => Reply { ok: false, text },
    };
    let mut line = serde_json::to_string(&reply).unwrap_or_else(|_| r#"{"ok":false,"text":"internal error"}"#.into());
    line.push('\n');
    write.write_all(line.as_bytes()).await?;
    write.shutdown().await
}

async fn read_line(read: impl AsyncRead + Unpin) -> std::io::Result<String> {
    let mut line = String::new();
    let mut reader = BufReader::new(read.take(MAX_LINE));
    reader.read_line(&mut line).await?;
    if !line.ends_with('\n') {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "line too long or cut off"));
    }
    Ok(line)
}

/// The MCP server's end: sends one call and waits for the answer.
pub(crate) async fn call(addr: &str, token: &str, call: Call) -> Result<String, String> {
    let unreachable = |e: std::io::Error| format!("Goni is not reachable ({e}). Is the app still running?");
    let stream = TcpStream::connect(addr).await.map_err(unreachable)?;
    let (read, mut write) = stream.into_split();
    let mut line = serde_json::to_string(&Request { token: token.to_owned(), call }).map_err(|e| e.to_string())?;
    line.push('\n');
    write.write_all(line.as_bytes()).await.map_err(unreachable)?;
    let answer = read_line(read).await.map_err(unreachable)?;
    let reply: Reply = serde_json::from_str(&answer).map_err(|_| "Goni sent an unreadable answer.".to_owned())?;
    if reply.ok { Ok(reply.text) } else { Err(reply.text) }
}
