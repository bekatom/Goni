//! Everything a phone and the Mac say to each other. `mobile/src/protocol.ts` is made from these
//! types: `cargo test -p goni-remote export_protocol`.

use goni_core::{
    ActiveRun, Agent, ArtifactContent, Attachment, Chat, Message, PermissionRequest, Provider, Room, SearchHit,
    TimestampMs, UnreadMessage,
};
use serde::{Deserialize, Serialize};
use specta::Type;

/// Raised when an older phone app could no longer understand the Mac, or the other way round.
pub const VERSION: u8 = 1;

/// The phone's first message once the connection is encrypted.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    /// What the phone calls itself, shown on the Mac.
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// Chosen by the phone; the answer carries it back.
    pub id: u32,
    pub ask: Ask,
}

/// All a phone may ask for. Whatever is not here, the Mac refuses: accounts, agent setup, connected
/// apps, settings, deleting, and "always allow" stay on the Mac.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Ask {
    /// Rooms, agents, unread messages, who is working and what waits for me.
    Home,
    Messages {
        room_id: String,
        /// The id of the oldest message I have, for the ones before it.
        before: Option<String>,
        limit: u32,
    },
    /// The message that started a thread or chat, then its replies.
    Thread {
        thread_id: String,
    },
    /// The separate chats of an agent that has them.
    Chats {
        room_id: String,
    },
    OpenDm {
        agent_id: String,
    },
    Post {
        /// Made by the phone, so that sending again after a lost connection never posts twice.
        post_id: String,
        room_id: String,
        thread_id: Option<String>,
        body: String,
        attachment_ids: Vec<String>,
    },
    /// Keeps a file until the message it goes with is posted.
    Attach {
        name: String,
        mime: String,
        /// Base64.
        data: String,
    },
    MarkRead {
        message_ids: Vec<String>,
    },
    /// Tries a failed reply again.
    Retry {
        message_id: String,
    },
    Stop {
        message_id: String,
    },
    /// Allows once, or declines.
    Respond {
        permission_id: String,
        allow: bool,
    },
    /// The content of a file in a message.
    File {
        attachment_id: String,
    },
    Artifact {
        id: String,
        version: Option<u32>,
    },
    Search {
        query: String,
    },
    TickTodo {
        list_id: String,
        index: u32,
        done: bool,
    },
}

/// What the Mac sends.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ToPhone {
    /// The phone is in.
    Welcome {
        mac: String,
    },
    /// I said no on the Mac.
    Declined,
    Answer {
        id: u32,
        answer: Box<Answer>,
    },
    Refused {
        id: u32,
        message: String,
    },
    Event {
        event: Box<Event>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Answer {
    Done,
    Home { home: Home },
    Messages { messages: Vec<Message> },
    Message { message: Message },
    Chats { chats: Vec<Chat> },
    Room { room: PhoneRoom },
    Attachment { attachment: Attachment },
    File { attachment: Attachment, data: String },
    Artifact { content: ArtifactContent },
    Found { hits: Vec<SearchHit> },
}

/// Something changed on the Mac.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Event {
    /// New or changed. While an agent writes, only its newest text is sent, a few times a second.
    Message {
        message: Message,
    },
    MessageDeleted {
        id: String,
        room_id: String,
        thread_id: Option<String>,
    },
    Runs {
        active: Vec<ActiveRun>,
    },
    Asked {
        request: PermissionRequest,
    },
    AskClosed {
        id: String,
    },
    Room {
        room: PhoneRoom,
    },
    /// I saw these messages, on the Mac or on another phone.
    Read {
        message_ids: Vec<String>,
    },
    /// Some changes were missed: load everything again.
    Reload,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Home {
    pub rooms: Vec<PhoneRoom>,
    pub agents: Vec<PhoneAgent>,
    pub unread: Vec<UnreadMessage>,
    pub active: Vec<ActiveRun>,
    pub waiting: Vec<PermissionRequest>,
}

/// A room, without its folder and instructions, which the phone has no use for.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PhoneRoom {
    pub id: String,
    pub name: String,
    pub topic: String,
    #[specta(type = specta_typescript::Number)]
    pub last_activity_at: TimestampMs,
    /// Set for direct messages: the agent.
    pub dm_agent_id: Option<String>,
    pub agent_ids: Vec<String>,
    pub archived: bool,
}

impl From<Room> for PhoneRoom {
    fn from(r: Room) -> Self {
        Self {
            id: r.id,
            name: r.name,
            topic: r.topic,
            last_activity_at: r.last_activity_at,
            dm_agent_id: r.dm_agent_id,
            agent_ids: r.agent_ids,
            archived: r.archived_at.is_some(),
        }
    }
}

/// An agent as the phone shows it, without its instructions, folder, account and tools.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PhoneAgent {
    pub id: String,
    pub name: String,
    pub provider: Provider,
    pub avatar: Option<String>,
    pub color: Option<String>,
    /// Its direct messages are separate chats.
    pub threaded: bool,
}

impl PhoneAgent {
    pub fn new(agent: Agent, provider: Provider) -> Self {
        Self {
            id: agent.id,
            name: agent.name,
            provider,
            avatar: agent.avatar,
            color: agent.color,
            threaded: agent.threaded,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_is_listed_can_be_asked() {
        let ask = |text: &str| serde_json::from_str::<Request>(text).map(|r| r.ask);
        assert_eq!(ask(r#"{"id":1,"ask":{"op":"home"}}"#).unwrap(), Ask::Home);
        assert_eq!(
            ask(r#"{"id":1,"ask":{"op":"respond","permissionId":"p","allow":true}}"#).unwrap(),
            Ask::Respond { permission_id: "p".into(), allow: true }
        );
        for refused in ["deleteRoom", "createAgent", "updateAgent", "setApiKey", "saveSettings", "connectApp", ""] {
            assert!(ask(&format!(r#"{{"id":1,"ask":{{"op":"{refused}"}}}}"#)).is_err(), "{refused}");
        }
        // Nothing extra can ride along.
        assert!(ask(r#"{"id":1,"ask":{"op":"respond","permissionId":"p","allow":true,"always":true}}"#).is_err());
    }

    /// `cargo test -p goni-remote export_protocol` writes the phone app's types.
    #[test]
    fn export_protocol() {
        let types = specta::Types::default().register::<Hello>().register::<Request>().register::<ToPhone>();
        specta_typescript::Typescript::default()
            .header("/* biome-ignore-all lint: generated */")
            .export_to(
                concat!(env!("CARGO_MANIFEST_DIR"), "/../../mobile/src/protocol.ts"),
                &types,
                specta_serde::PhasesFormat,
            )
            .unwrap();
    }
}
