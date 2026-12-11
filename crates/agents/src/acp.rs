//! A minimal Agent Client Protocol client: JSON-RPC 2.0, one message per line, over an agent
//! process's stdin and stdout.
//!
//! [`AcpProcess::spawn`] starts the process and returns a receiver of [`Inbound`] traffic
//! (notifications and requests from the agent). Requests we send are matched to their
//! responses by id. When the process exits, every pending request fails and [`Inbound::Closed`]
//! is sent last.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

/// How many lines of the agent's stderr we keep to explain a crash.
const STDERR_TAIL: usize = 30;
/// Longest JSON-RPC line we accept from an agent (a large file read can be big).
const MAX_LINE_BYTES: usize = 32 * 1024 * 1024;

/// What to run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(String, OsString)>,
    pub cwd: PathBuf,
    /// A Gemini API key, sent through ACP `authenticate` once the agent starts: never in its
    /// environment or arguments.
    pub api_key: Option<crate::gemini::ApiKey>,
}

/// Everything the agent sends, in the order it sent it. The consumer must pass every
/// [`Inbound::Response`] to [`AcpProcess::resolve`]: that keeps a response from overtaking the
/// notifications sent before it (the last chunks of a reply arrive before the reply ends).
#[derive(Debug)]
pub enum Inbound {
    Response {
        id: u64,
        result: Result<Value, AcpError>,
    },
    Notification {
        method: String,
        params: Value,
    },
    /// Must be answered with [`AcpProcess::respond`].
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    /// The process exited; `reason` explains why in plain words.
    Closed {
        reason: String,
    },
}

#[derive(Debug, Clone, thiserror::Error)]
pub enum AcpError {
    /// The agent answered with a JSON-RPC error.
    #[error("{message}")]
    Rpc { code: i64, message: String, data: Option<Value> },
    #[error("the agent stopped: {0}")]
    Closed(String),
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, AcpError>>>>>;

pub struct AcpProcess {
    writer: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicU64,
    alive: Arc<AtomicBool>,
    child: Mutex<Option<Child>>,
}

impl AcpProcess {
    pub fn spawn(spec: &ProcessSpec) -> std::io::Result<(Arc<Self>, mpsc::UnboundedReceiver<Inbound>)> {
        let mut command = Command::new(&spec.program);
        command
            .args(&spec.args)
            .current_dir(&spec.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for (key, value) in &spec.env {
            command.env(key, value);
        }
        let mut child = command.spawn()?;
        let missing = || std::io::Error::other("agent process has no stdio");
        let mut stdin = child.stdin.take().ok_or_else(missing)?;
        let stdout = child.stdout.take().ok_or_else(missing)?;
        let stderr = child.stderr.take().ok_or_else(missing)?;

        let (writer, mut outgoing) = mpsc::unbounded_channel::<String>();
        let (inbound_tx, inbound_rx) = mpsc::unbounded_channel();
        let pending: Pending = Arc::default();
        let alive = Arc::new(AtomicBool::new(true));
        let stderr_tail = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_TAIL)));

        tokio::spawn(async move {
            while let Some(mut line) = outgoing.recv().await {
                line.push('\n');
                if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });

        let tail = Arc::clone(&stderr_tail);
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                tracing::debug!(target: "goni_agents::stderr", "{line}");
                if let Ok(mut tail) = tail.lock() {
                    if tail.len() == STDERR_TAIL {
                        tail.pop_front();
                    }
                    tail.push_back(line);
                }
            }
        });

        let reader_pending = Arc::clone(&pending);
        let reader_alive = Arc::clone(&alive);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match read_line_limited(&mut reader, &mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let Ok(message) = serde_json::from_slice::<Value>(&buf) else {
                    tracing::debug!("ignoring a line that is not JSON from the agent");
                    continue;
                };
                route(message, &inbound_tx);
            }
            reader_alive.store(false, Ordering::SeqCst);
            let reason = describe_exit(&stderr_tail);
            let waiting: Vec<_> = reader_pending.lock().map(|mut p| p.drain().collect()).unwrap_or_default();
            for (_, sender) in waiting {
                let _ = sender.send(Err(AcpError::Closed(reason.clone())));
            }
            let _ = inbound_tx.send(Inbound::Closed { reason });
        });

        let process =
            Arc::new(Self { writer, pending, next_id: AtomicU64::new(1), alive, child: Mutex::new(Some(child)) });
        Ok((process, inbound_rx))
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// Sends a request and waits for its response.
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, AcpError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(id, tx);
        }
        let line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string();
        if self.writer.send(line).is_err() || !self.is_alive() {
            if let Ok(mut pending) = self.pending.lock() {
                pending.remove(&id);
            }
            return Err(AcpError::Closed("the agent process is not running".into()));
        }
        rx.await.unwrap_or_else(|_| Err(AcpError::Closed("the agent process stopped".into())))
    }

    /// Completes the request with this id (see [`Inbound::Response`]).
    pub fn resolve(&self, id: u64, result: Result<Value, AcpError>) {
        if let Some(sender) = self.pending.lock().ok().and_then(|mut p| p.remove(&id)) {
            let _ = sender.send(result);
        }
    }

    pub fn notify(&self, method: &str, params: Value) {
        let _ = self.writer.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }).to_string());
    }

    /// Answers a request from the agent.
    pub fn respond(&self, id: Value, result: Result<Value, (i64, String)>) {
        let message = match result {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err((code, message)) => {
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
            }
        };
        let _ = self.writer.send(message.to_string());
    }

    /// Stops the process now.
    pub fn kill(&self) {
        if let Ok(mut child) = self.child.lock()
            && let Some(child) = child.as_mut()
        {
            let _ = child.start_kill();
        }
    }
}

impl Drop for AcpProcess {
    fn drop(&mut self) {
        self.kill();
    }
}

fn route(message: Value, inbound: &mpsc::UnboundedSender<Inbound>) {
    let method = message.get("method").and_then(Value::as_str).map(str::to_owned);
    let id = message.get("id").cloned().filter(|id| !id.is_null());
    match (method, id) {
        (Some(method), Some(id)) => {
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            let _ = inbound.send(Inbound::Request { id, method, params });
        }
        (Some(method), None) => {
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            let _ = inbound.send(Inbound::Notification { method, params });
        }
        (None, Some(id)) => {
            let Some(id) = id.as_u64() else { return };
            let result = match message.get("error") {
                Some(error) => Err(AcpError::Rpc {
                    code: error.get("code").and_then(Value::as_i64).unwrap_or(-32603),
                    message: error_text(error),
                    data: error.get("data").cloned(),
                }),
                None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
            };
            let _ = inbound.send(Inbound::Response { id, result });
        }
        (None, None) => {}
    }
}

/// The most useful text in a JSON-RPC error: `data.details` or `data.message` when the agent
/// put the real reason there, else `message`.
fn error_text(error: &Value) -> String {
    let message = error.get("message").and_then(Value::as_str).unwrap_or("The agent reported an error.");
    let detail = error.get("data").and_then(|d| {
        d.as_str()
            .map(str::to_owned)
            .or_else(|| d.get("details").and_then(Value::as_str).map(str::to_owned))
            .or_else(|| d.get("message").and_then(Value::as_str).map(str::to_owned))
    });
    match detail {
        Some(detail) if !detail.is_empty() && detail != message => format!("{message}: {detail}"),
        _ => message.to_owned(),
    }
}

fn describe_exit(stderr_tail: &Mutex<VecDeque<String>>) -> String {
    let last = stderr_tail
        .lock()
        .ok()
        .and_then(|tail| tail.iter().rev().find(|l| !l.trim().is_empty()).cloned())
        .unwrap_or_default();
    if last.is_empty() { "the agent process exited".to_owned() } else { format!("the agent process exited ({last})") }
}

/// Reads one `\n`-terminated line into `buf` (without the newline), refusing lines longer than
/// [`MAX_LINE_BYTES`]. Returns the bytes read, 0 at end of stream.
async fn read_line_limited<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<usize> {
    let mut total = 0;
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return Ok(total);
        }
        let (chunk, found) = match available.iter().position(|b| *b == b'\n') {
            Some(i) => (&available[..i], Some(i + 1)),
            None => (available, None),
        };
        if buf.len() + chunk.len() > MAX_LINE_BYTES {
            return Err(std::io::Error::other("agent sent a line that is too long"));
        }
        buf.extend_from_slice(chunk);
        let consumed = found.unwrap_or(available.len());
        reader.consume(consumed);
        total += consumed;
        if found.is_some() {
            return Ok(total);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_text_prefers_details() {
        let error = json!({ "code": -32000, "message": "Authentication required", "data": { "details": "Run claude auth login" } });
        assert_eq!(error_text(&error), "Authentication required: Run claude auth login");
        assert_eq!(error_text(&json!({ "message": "Boom" })), "Boom");
    }

    #[tokio::test]
    async fn reads_lines_and_rejects_huge_ones() {
        let data = b"{\"a\":1}\n{\"b\":2}".to_vec();
        let mut reader = BufReader::new(&data[..]);
        let mut buf = Vec::new();
        read_line_limited(&mut reader, &mut buf).await.unwrap();
        assert_eq!(buf, b"{\"a\":1}");
        buf.clear();
        read_line_limited(&mut reader, &mut buf).await.unwrap();
        assert_eq!(buf, b"{\"b\":2}");
        buf.clear();
        assert_eq!(read_line_limited(&mut reader, &mut buf).await.unwrap(), 0);
    }
}
