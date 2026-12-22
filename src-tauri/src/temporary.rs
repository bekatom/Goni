//! Temporary chats: private conversations with an agent that are kept in memory only. They never
//! reach the database, so nothing that reads it (chats, search, activity, memory) can show them,
//! and quitting Goni forgets them.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use goni_core::{Author, Message, MessageStatus, ToolStep};
use goni_store::{AttachmentFile, Store, StoreError};
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::attachments;
use crate::error::CommandError;
use crate::events::MessageChanged;
use crate::runner::{self, Conv};
use crate::state::{AppState, with_store};

/// Longest chat id the UI may give (it sends a UUID).
const ID_MAX: usize = 64;
/// How long quitting waits for the agents to delete their own records of temporary chats.
const EXIT_WAIT: Duration = Duration::from_secs(3);

struct TemporaryChat {
    room_id: String,
    agent_id: String,
    /// Oldest first.
    messages: Vec<Message>,
    /// The files attached to my messages, by message id. They stay staged: never "sent".
    files: HashMap<String, Vec<AttachmentFile>>,
}

/// The temporary chats open now, by id. The id is also the `thread_id` of every message in it.
#[derive(Default)]
pub struct TemporaryChats(Mutex<HashMap<String, TemporaryChat>>);

/// What an agent answers in a temporary chat, and what was said there before.
pub struct Turn {
    pub context: Vec<Message>,
    pub earlier: Vec<Message>,
    pub files: Vec<AttachmentFile>,
}

/// A chat that ended: what is left to clean up.
struct Ended {
    agent_id: String,
    conv: Conv,
    file_ids: Vec<String>,
}

fn blank(room_id: &str, chat_id: &str, author: Author) -> Message {
    Message {
        id: goni_store::new_id(),
        room_id: room_id.to_owned(),
        author,
        body: String::new(),
        created_at: goni_store::now_ms(),
        status: MessageStatus::Complete,
        steps: Vec::new(),
        error: None,
        hops: 0,
        error_action: None,
        thread_id: Some(chat_id.to_owned()),
        reply_count: 0,
        last_reply_at: None,
        attachments: Vec::new(),
        schedule_id: None,
        schedule_title: None,
        pinned_at: None,
        artifacts: Vec::new(),
        effort: None,
        todos: Vec::new(),
    }
}

impl TemporaryChats {
    fn with<T>(&self, f: impl FnOnce(&mut HashMap<String, TemporaryChat>) -> T) -> Option<T> {
        self.0.lock().ok().map(|mut chats| f(&mut chats))
    }

    pub fn has(&self, conv: &Conv) -> bool {
        let Some(id) = conv.thread_id.as_deref() else { return false };
        self.with(|chats| chats.contains_key(id)).unwrap_or(false)
    }

    /// Adds my message, starting the chat with the first one.
    fn post(
        &self,
        chat_id: &str,
        room_id: &str,
        agent_id: &str,
        body: &str,
        files: Vec<AttachmentFile>,
        effort: Option<String>,
    ) -> Option<Message> {
        self.with(|chats| {
            let chat = chats.entry(chat_id.to_owned()).or_insert_with(|| TemporaryChat {
                room_id: room_id.to_owned(),
                agent_id: agent_id.to_owned(),
                messages: Vec::new(),
                files: HashMap::new(),
            });
            let message = Message {
                body: body.to_owned(),
                effort,
                attachments: files.iter().map(|f| f.attachment.clone()).collect(),
                ..blank(&chat.room_id, chat_id, Author::Me)
            };
            chat.files.insert(message.id.clone(), files);
            chat.messages.push(message.clone());
            message
        })
    }

    /// What the agent answers next: everything after its last reply that did not fail.
    pub fn turn(&self, conv: &Conv) -> Option<Turn> {
        let id = conv.thread_id.as_deref()?;
        self.with(|chats| {
            let chat = chats.get(id)?;
            let answered = chat
                .messages
                .iter()
                .rposition(|m| m.author != Author::Me && m.status != MessageStatus::Failed)
                .map_or(0, |i| i + 1);
            let (earlier, new) = chat.messages.split_at(answered);
            let context: Vec<Message> = new.iter().filter(|m| m.author == Author::Me).cloned().collect();
            let files = context.iter().filter_map(|m| chat.files.get(&m.id)).flatten().cloned().collect();
            Some(Turn { context, earlier: earlier.to_vec(), files })
        })?
    }

    /// Starts the agent's reply; `None` if the chat has ended.
    pub fn start_reply(&self, conv: &Conv) -> Option<Message> {
        let id = conv.thread_id.as_deref()?;
        self.with(|chats| {
            let chat = chats.get_mut(id)?;
            let reply = Message {
                status: MessageStatus::Streaming,
                ..blank(&chat.room_id, id, Author::Agent { id: chat.agent_id.clone() })
            };
            chat.messages.push(reply.clone());
            Some(reply)
        })?
    }

    /// Completes a reply; `None` if it is in no open temporary chat.
    /// A picture the agent made, kept with its reply until the chat ends.
    pub fn add_attachment(&self, message_id: &str, attachment: goni_core::Attachment) {
        let _ = self.with(|chats| {
            if let Some(message) = chats.values_mut().flat_map(|c| c.messages.iter_mut()).find(|m| m.id == message_id) {
                message.attachments.push(attachment);
            }
        });
    }

    pub fn finish_reply(
        &self,
        message_id: &str,
        body: &str,
        steps: &[ToolStep],
        status: MessageStatus,
        error: Option<&str>,
    ) -> Option<Message> {
        self.with(|chats| {
            let message = chats.values_mut().flat_map(|c| c.messages.iter_mut()).find(|m| m.id == message_id)?;
            message.body = body.to_owned();
            message.steps = steps.to_vec();
            message.status = status;
            message.error = error.map(str::to_owned);
            message.error_action = error.filter(|_| status == MessageStatus::Failed).map(goni_core::error_action);
            Some(message.clone())
        })?
    }

    /// Takes out a failed reply so that it can be tried again.
    pub fn take_failed(&self, message_id: &str) -> Option<(String, Message)> {
        self.with(|chats| {
            chats.values_mut().find_map(|chat| {
                let at = chat.messages.iter().position(|m| m.id == message_id && m.status == MessageStatus::Failed)?;
                Some((chat.agent_id.clone(), chat.messages.remove(at)))
            })
        })?
    }

    /// Forgets one chat, or all of them.
    fn take(&self, id: Option<&str>) -> Vec<Ended> {
        self.with(|chats| {
            let gone: Vec<(String, TemporaryChat)> = match id {
                Some(id) => chats.remove_entry(id).into_iter().collect(),
                None => chats.drain().collect(),
            };
            gone.into_iter()
                .map(|(id, chat)| Ended {
                    agent_id: chat.agent_id,
                    conv: Conv::new(&chat.room_id, Some(&id)),
                    file_ids: chat.files.into_values().flatten().map(|f| f.attachment.id).collect(),
                })
                .collect()
        })
        .unwrap_or_default()
    }
}

/// My message's text: it may be empty only with files.
fn checked_body(body: &str, files: usize) -> Result<String, StoreError> {
    if files > goni_core::ATTACHMENTS_PER_MESSAGE {
        return Err(StoreError::Conflict(format!(
            "A message can have at most {} files.",
            goni_core::ATTACHMENTS_PER_MESSAGE
        )));
    }
    if body.trim().is_empty() && files > 0 { Ok(String::new()) } else { Ok(goni_core::message_body(body)?) }
}

/// Writes in a temporary chat with a direct message's agent, which answers there. The first
/// message starts the chat.
#[tauri::command]
#[specta::specta]
pub async fn post_temporary_message(
    app: AppHandle,
    state: State<'_, AppState>,
    room_id: String,
    chat_id: String,
    body: String,
    attachment_ids: Vec<String>,
    effort: Option<String>,
) -> Result<Message, CommandError> {
    if chat_id.is_empty() || chat_id.len() > ID_MAX {
        return Err(CommandError::invalid("This temporary chat could not be started."));
    }
    let (room, body, files, effort) = with_store(&state.store, move |s: &Store| {
        let room = s.get_room(&room_id)?;
        let body = checked_body(&body, attachment_ids.len())?;
        let effort = goni_core::agent_effort(effort.as_deref().unwrap_or_default())?;
        let files = attachment_ids.iter().map(|id| s.get_attachment(id)).collect::<Result<Vec<_>, _>>()?;
        Ok((room, body, files, effort))
    })
    .await?;
    let Some(agent_id) = room.dm_agent_id else {
        return Err(CommandError::invalid("Temporary chats are for direct messages."));
    };
    let message = state
        .temporary
        .post(&chat_id, &room.id, &agent_id, &body, files, effort)
        .ok_or_else(|| CommandError::internal("temporary chats are unavailable"))?;
    let _ = MessageChanged(message.clone()).emit(&app);
    runner::start(app, agent_id, Conv::of(&message), 0);
    Ok(message)
}

/// Ends a temporary chat (all of them without an id): its messages, files and the agent's session go.
#[tauri::command]
#[specta::specta]
pub async fn end_temporary_chat(
    app: AppHandle,
    state: State<'_, AppState>,
    chat_id: Option<String>,
) -> Result<(), CommandError> {
    for ended in state.temporary.take(chat_id.as_deref()) {
        // A run that is still going drops the session itself once it has stopped.
        if state.runs.hops(&ended.agent_id, &ended.conv).is_some() {
            runner::cancel_conv(&app, &ended.agent_id, &ended.conv).await;
        } else {
            forget_session(&app, &ended.agent_id, &ended.conv);
        }
        discard_files(&state.store, ended.file_ids).await;
    }
    Ok(())
}

/// Has the agent drop its session of a chat that ended, in the background.
pub fn forget_session(app: &AppHandle, agent_id: &str, conv: &Conv) {
    let pool = Arc::clone(&app.state::<AppState>().pool);
    let (agent_id, key) = (agent_id.to_owned(), conv.session_key());
    tauri::async_runtime::spawn(async move { pool.forget_session(&agent_id, &key).await });
}

async fn discard_files(store: &Arc<Mutex<Store>>, ids: Vec<String>) {
    for id in ids {
        let path: Result<Option<PathBuf>, _> = with_store(store, move |s| s.discard_attachment(&id)).await;
        if let Ok(Some(path)) = path {
            attachments::remove_folder_of(&path).await;
        }
    }
}

/// Ends every temporary chat as Goni quits, before the agents are stopped.
pub async fn end_all(state: &AppState) {
    let all = state.temporary.take(None);
    let _ = tokio::time::timeout(EXIT_WAIT, async {
        for ended in &all {
            let key = ended.conv.session_key();
            state.pool.cancel(&ended.agent_id, &key).await;
            state.pool.forget_session(&ended.agent_id, &key).await;
        }
    })
    .await;
    for ended in all {
        discard_files(&state.store, ended.file_ids).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn say(chats: &TemporaryChats, body: &str) -> Message {
        chats.post("t1", "r1", "a1", body, Vec::new(), None).unwrap()
    }

    #[test]
    fn a_turn_holds_what_the_agent_has_not_answered() {
        let chats = TemporaryChats::default();
        let first = say(&chats, "Remember 42");
        let conv = Conv::of(&first);
        assert_eq!(conv.thread_id.as_deref(), Some("t1"), "every message is in the chat, the first too");
        assert!(chats.has(&conv) && !chats.has(&Conv::new("r1", None)));

        let reply = chats.start_reply(&conv).unwrap();
        chats.finish_reply(&reply.id, "Ok", &[], MessageStatus::Complete, None).unwrap();
        say(&chats, "Which number?");
        let turn = chats.turn(&conv).unwrap();
        assert_eq!(turn.context.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["Which number?"]);
        assert_eq!(turn.earlier.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["Remember 42", "Ok"]);

        // A failed reply answered nothing, and can be taken out to try again.
        let failed = chats.start_reply(&conv).unwrap();
        assert!(chats.take_failed(&failed.id).is_none(), "still being written");
        let failed = chats.finish_reply(&failed.id, "", &[], MessageStatus::Failed, Some("boom")).unwrap();
        assert!(failed.error_action.is_some());
        assert_eq!(chats.turn(&conv).unwrap().context.len(), 1);
        assert_eq!(chats.take_failed(&failed.id).unwrap().0, "a1");
        assert!(chats.take_failed(&failed.id).is_none());
    }

    #[test]
    fn nothing_is_left_of_a_chat_that_ended() {
        let chats = TemporaryChats::default();
        let conv = Conv::of(&say(&chats, "Secret"));
        let reply = chats.start_reply(&conv).unwrap();
        assert_eq!(chats.take(Some("t1")).len(), 1);
        assert!(!chats.has(&conv));
        assert!(chats.turn(&conv).is_none() && chats.start_reply(&conv).is_none());
        // Its run ends later: the reply has nowhere to go.
        assert!(chats.finish_reply(&reply.id, "Late", &[], MessageStatus::Complete, None).is_none());
        assert!(chats.take(None).is_empty());
    }

    #[test]
    fn a_message_needs_text_or_a_file() {
        assert!(checked_body("  ", 0).is_err());
        assert_eq!(checked_body("  ", 1).unwrap(), "");
        assert!(checked_body("hi", goni_core::ATTACHMENTS_PER_MESSAGE + 1).is_err());
    }
}
