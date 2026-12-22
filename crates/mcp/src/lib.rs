//! The `room` tools every agent session gets, so agents can post to their room and hand work to
//! other agents.
//!
//! An adapter starts MCP servers as child processes over stdio, so the server cannot reach the
//! app directly. Goni runs its own executable in MCP mode ([`serve_stdio_from_env`]); that
//! process forwards each tool call over a localhost socket to the [`Bridge`] in the running app,
//! with a secret token that names the agent and room the session belongs to.

mod bridge;
mod server;

pub use bridge::{Bridge, Call, RoomHost, Session, TodoArg};
pub use server::RoomServer;

/// The bridge's address (`127.0.0.1:port`), in the MCP server's environment.
pub const ADDR_ENV: &str = "GONI_ROOM_ADDR";
/// The session's token, in the MCP server's environment.
pub const TOKEN_ENV: &str = "GONI_ROOM_TOKEN";
/// Which groups of tools to offer: a comma-separated list of [`ROOM_TOOLS`], [`MEMORY_TOOLS`],
/// [`ARTIFACT_TOOLS`] and [`APP_TOOLS`]. Unset offers all.
pub const TOOLS_ENV: &str = "GONI_TOOLS";
pub const ROOM_TOOLS: &str = "room";
pub const MEMORY_TOOLS: &str = "memory";
pub const ARTIFACT_TOOLS: &str = "artifacts";
pub const APP_TOOLS: &str = "apps";
/// The MCP server's name as agents see it: tools show up as `room_post` on server `goni`.
pub const SERVER_NAME: &str = "goni";

#[derive(Debug, thiserror::Error)]
pub enum McpError {
    #[error("{0} is not set; Goni starts this MCP server for its agents")]
    MissingEnv(&'static str),
    #[error("MCP server failed: {0}")]
    Serve(String),
}

/// Serves the room tools on stdin/stdout until the agent closes them, forwarding to the bridge
/// named in the environment.
pub async fn serve_stdio_from_env() -> Result<(), McpError> {
    use rmcp::ServiceExt;
    let addr = std::env::var(ADDR_ENV).map_err(|_| McpError::MissingEnv(ADDR_ENV))?;
    let token = std::env::var(TOKEN_ENV).map_err(|_| McpError::MissingEnv(TOKEN_ENV))?;
    let groups = std::env::var(TOOLS_ENV).ok();
    let has = |group: &str| groups.as_deref().is_none_or(|list| list.split(',').any(|g| g.trim() == group));
    let mut server = RoomServer::new(addr, token).with_groups(has(ROOM_TOOLS), has(MEMORY_TOOLS), has(ARTIFACT_TOOLS));
    if !has(APP_TOOLS) {
        server = server.without_apps();
    }
    let running = server.serve(rmcp::transport::stdio()).await.map_err(|e| McpError::Serve(e.to_string()))?;
    running.waiting().await.map_err(|e| McpError::Serve(e.to_string()))?;
    Ok(())
}
