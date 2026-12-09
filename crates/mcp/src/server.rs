//! The MCP side: the tools agents see, each forwarded to the app through the bridge.

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig};
use rmcp::{ErrorData, ServerHandler, schemars, tool, tool_handler, tool_router};
use serde::Deserialize;

use crate::bridge::{Call, call};

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct PostArgs {
    /// The message, in Markdown. @mention agents (for example @gpt) to hand them work.
    pub text: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ReadArgs {
    /// How many of the latest messages to read (default 20, at most 50).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct MemorySearchArgs {
    /// Words to look for, for example "deploy staging" or "coding style".
    pub query: String,
    /// Most results (default 10, at most 50).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct MemoryAddArgs {
    /// One lasting fact, preference or decision, in a full sentence ("Beka wants commit messages in English").
    pub text: String,
    /// Who it is for: "global" (every agent, the default), "room" (this room) or "agent" (only you).
    pub scope: Option<String>,
    /// A few short topic tags, for example ["coding", "goni"].
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct MemoryUpdateArgs {
    /// The memory's id, from memory_search or your prompt.
    pub id: String,
    /// The corrected text.
    pub text: String,
    /// New tags; leave out to keep the current ones.
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct MemoryForgetArgs {
    /// The memory's id, from memory_search or your prompt.
    pub id: String,
}

#[derive(Debug, Clone)]
pub struct RoomServer {
    addr: String,
    token: String,
    tool_router: ToolRouter<Self>,
}

impl RoomServer {
    pub fn new(addr: impl Into<String>, token: impl Into<String>) -> Self {
        Self { addr: addr.into(), token: token.into(), tool_router: Self::tool_router() }
    }

    /// Leaves out the room tools or the memory tools.
    pub fn with_groups(mut self, room: bool, memory: bool) -> Self {
        if !room {
            for name in ["room_post", "room_read", "room_members"] {
                self.tool_router.remove_route(name);
            }
        }
        if !memory {
            for name in ["memory_search", "memory_add", "memory_update", "memory_forget"] {
                self.tool_router.remove_route(name);
            }
        }
        self
    }

    async fn forward(&self, request: Call) -> Result<CallToolResult, ErrorData> {
        Ok(match call(&self.addr, &self.token, request).await {
            Ok(text) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Err(text) => CallToolResult::error(vec![ContentBlock::text(text)]),
        })
    }
}

#[tool_router]
impl RoomServer {
    #[tool(description = "Post a message in your Goni room, separate from your reply. To hand work to another \
                       agent, @mention it in the message (for example \"@gpt please review this\"): it starts \
                       working when you post. Mentions in your normal reply do not start anyone.")]
    async fn room_post(
        &self,
        Parameters(PostArgs { text }): Parameters<PostArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::Post { text }).await
    }

    #[tool(description = "Read the latest messages in your Goni room, oldest first.")]
    async fn room_read(
        &self,
        Parameters(ReadArgs { limit }): Parameters<ReadArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::Read { limit }).await
    }

    #[tool(description = "List the agents you can hand work to, with their provider, model and instructions.")]
    async fn room_members(&self) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::Members).await
    }

    #[tool(description = "Search Goni's shared memory: what you and the other agents (Claude and ChatGPT) know \
                       about the person, their preferences and their projects. Search before asking the \
                       person something they may have told an agent already.")]
    async fn memory_search(
        &self,
        Parameters(MemorySearchArgs { query, limit }): Parameters<MemorySearchArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::MemorySearch { query, limit }).await
    }

    #[tool(description = "Save a lasting fact, preference or decision to Goni's shared memory, so every agent \
                       knows it next time. The person usually approves it first. One fact per call; never \
                       save passwords, keys or other secrets, or things only true for this conversation.")]
    async fn memory_add(
        &self,
        Parameters(MemoryAddArgs { text, scope, tags }): Parameters<MemoryAddArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::MemoryAdd { text, scope, tags }).await
    }

    #[tool(description = "Correct a memory in Goni's shared memory when it is out of date or wrong.")]
    async fn memory_update(
        &self,
        Parameters(MemoryUpdateArgs { id, text, tags }): Parameters<MemoryUpdateArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::MemoryUpdate { id, text, tags }).await
    }

    #[tool(
        description = "Remove a memory from Goni's shared memory, for example when the person asks you to forget it."
    )]
    async fn memory_forget(
        &self,
        Parameters(MemoryForgetArgs { id }): Parameters<MemoryForgetArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::MemoryForget { id }).await
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for RoomServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(crate::SERVER_NAME, env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Tools for the Goni room you are working in (post to it, read it, see the other agents) and \
                 for the memory Goni shares between all agents (search, add, update, forget).",
            )
    }
}
