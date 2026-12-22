//! The MCP side: the tools agents see, each forwarded to the app through the bridge.

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig};
use rmcp::{ErrorData, ServerHandler, schemars, tool, tool_handler, tool_router};
use serde::Deserialize;

use crate::bridge::{Call, TodoArg, call};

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

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ArtifactCreateArgs {
    /// A short, meaningful title, for example "Q4 launch plan".
    pub title: String,
    /// One sentence on what it is.
    pub description: Option<String>,
    /// "document" (Markdown), "code" (one source file), "website" (a standalone HTML page with its CSS
    /// and JavaScript) or "diagram" (Mermaid).
    #[serde(rename = "type")]
    pub kind: String,
    /// Optional; must match the type: markdown, text, html or mermaid.
    pub format: Option<String>,
    /// For code: the programming language, for example "python" or "typescript".
    pub language: Option<String>,
    /// Optional name to download it as, for example "fetch_users.py".
    pub filename: Option<String>,
    /// The complete content. Websites must be self-contained: no external scripts, styles, fonts or requests.
    pub content: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ArtifactUpdateArgs {
    /// The artifact's id, from artifact_create, artifact_list or your prompt.
    pub id: String,
    /// The version your change is based on (from artifact_get or artifact_list). If someone changed the
    /// artifact since, the update is refused: read it again and redo your change.
    pub base_version: u32,
    /// The complete new content (not a diff); saved as a new version. Leave out to change only details.
    pub content: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub language: Option<String>,
    pub filename: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ArtifactGetArgs {
    /// The artifact's id.
    pub id: String,
    /// An older version to read; leave out for the current one.
    pub version: Option<u32>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ArtifactListArgs {
    /// Only this type: document, code, website or diagram.
    #[serde(rename = "type")]
    pub kind: Option<String>,
    /// Only artifacts whose title contains these words.
    pub query: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct TodosShowArgs {
    /// A short heading, for example "Due this week"; leave out for none.
    pub title: Option<String>,
    /// The todos, in the order to show them.
    pub items: Vec<TodoArg>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct AppToolsArgs {
    /// The app, for example slack. Leave out to list the apps you may use.
    pub app: Option<String>,
    /// One of the app's tools, to see everything about it: what it does and its arguments' JSON Schema.
    pub tool: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct AppCallArgs {
    /// The app's id, from app_tools.
    pub app: String,
    /// The tool's name, from app_tools.
    pub tool: String,
    /// The tool's arguments as a JSON object written as text, for example "{\"query\":\"budget\"}".
    pub arguments: Option<String>,
    /// For a change: in one short sentence, what it does and why. The person sees it when they are asked.
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct AppWaitArgs {
    /// The id app_call gave you.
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

    /// Leaves out the room tools, the memory tools or the artifact tools.
    pub fn with_groups(mut self, room: bool, memory: bool, artifacts: bool) -> Self {
        if !artifacts {
            for name in ["artifact_create", "artifact_update", "artifact_get", "artifact_list", "todos_show"] {
                self.tool_router.remove_route(name);
            }
        }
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

    /// Leaves out the tools for connected apps.
    pub fn without_apps(mut self) -> Self {
        for name in ["app_tools", "app_call", "app_wait"] {
            self.tool_router.remove_route(name);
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

    #[tool(description = "Create a Goni artifact in this room: a Markdown document, a source file, an interactive \
                       website (standalone HTML/CSS/JS, run in a sandbox with no network) or a Mermaid diagram. \
                       It appears as a card under your reply that the person opens beside the chat. Use it for \
                       documents, complete files, apps and diagrams instead of pasting long content into chat.")]
    async fn artifact_create(
        &self,
        Parameters(args): Parameters<ArtifactCreateArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let ArtifactCreateArgs { title, description, kind, format, language, filename, content } = args;
        self.forward(Call::ArtifactCreate { title, description, kind, format, language, filename, content }).await
    }

    #[tool(description = "Change an existing Goni artifact instead of creating a duplicate. Send the complete new \
                       content; it becomes a new version and older versions are kept.")]
    async fn artifact_update(
        &self,
        Parameters(args): Parameters<ArtifactUpdateArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let ArtifactUpdateArgs { id, base_version, content, title, description, language, filename } = args;
        self.forward(Call::ArtifactUpdate { id, base_version, title, description, language, filename, content }).await
    }

    #[tool(description = "Read a Goni artifact in this room: its details and full content.")]
    async fn artifact_get(
        &self,
        Parameters(ArtifactGetArgs { id, version }): Parameters<ArtifactGetArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::ArtifactGet { id, version }).await
    }

    #[tool(description = "List the Goni artifacts in this room, most recently changed first.")]
    async fn artifact_list(
        &self,
        Parameters(ArtifactListArgs { kind, query }): Parameters<ArtifactListArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::ArtifactList { kind, query }).await
    }

    #[tool(description = "Show the person todos from Markdown files in your working folder (task lines like \
                       \"- [ ] Call the bank\") as a list under your reply that they can tick: Goni then marks \
                       the task done in its file. Use it whenever you list todos from files, with each item's \
                       file, line and text as they are in the file, instead of listing them in your reply. \
                       Goni checks each item against its file and tells you which it could not find.")]
    async fn todos_show(
        &self,
        Parameters(TodosShowArgs { title, items }): Parameters<TodosShowArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::TodosShow { title, items }).await
    }

    #[tool(
        description = "See what you can do in the person's connected apps (their email, calendar, notes or chat, if connected). Without arguments: the apps you may use. With an app: its tools. With an app and a \
                       tool: that tool in full, with its arguments. Look a tool up before you first use it."
    )]
    async fn app_tools(
        &self,
        Parameters(AppToolsArgs { app, tool }): Parameters<AppToolsArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::AppTools { app, tool }).await
    }

    #[tool(description = "Use one of a connected app's tools. Reading runs at once. Anything that sends, creates, \
                       changes or deletes first shows the person exactly what it would do, and runs only if they \
                       allow it: so call the tool that does what they asked, and don't ask them again in chat.")]
    async fn app_call(
        &self,
        Parameters(AppCallArgs { app, tool, arguments, reason }): Parameters<AppCallArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::AppCall { app, tool, arguments, reason }).await
    }

    #[tool(description = "Wait for an app_call that is still going, or still waiting for the person to allow it.")]
    async fn app_wait(
        &self,
        Parameters(AppWaitArgs { id }): Parameters<AppWaitArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        self.forward(Call::AppWait { id }).await
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for RoomServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(crate::SERVER_NAME, env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Tools for the Goni room you are working in (post to it, read it, see the other agents), \
                 for the memory Goni shares between all agents (search, add, update, forget), and for the \
                 room's artifacts (create, update, read and list documents, code, websites and diagrams), \
                 for showing todos from Markdown files as a list the person can tick, and for the person's \
                 connected apps if you may use any.",
            )
    }
}
