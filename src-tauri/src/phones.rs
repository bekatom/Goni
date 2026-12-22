//! Goni on the phone: Settings → Phones, and what the Mac does for a paired phone. `goni_remote` has
//! the connection and the list of what a phone may ask; here each request goes to the function the
//! Mac's own screens use. Nothing listens until I turn phones on.

use std::net::{Ipv4Addr, UdpSocket};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use goni_connectors::Secrets;
use goni_core::{Message, PermissionRequest, TimestampMs};
use goni_remote::protocol::{Answer, Ask, Event, Home, PhoneAgent, PhoneRoom};
use goni_remote::{Host, Listening, MacKey, PAIRING_TIME, Remote, qr_svg};
use goni_store::PhoneSettings;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, EventId, Listener, Manager, State};
use tauri_specta::Event as _;
use tokio::process::{Child, Command};
use tokio::sync::oneshot;

use crate::error::CommandError;
use crate::events::{
    MessageChanged, MessageDeleted, MessagesRead, PermissionClosed, PermissionRequested, PhonesChanged, RoomChanged,
    RunsChanged,
};
use crate::runner::{self, Conv};
use crate::state::{AppState, with_store};
use crate::{artifacts, attachments, commands, todos};

/// Where phones find Goni. Fixed, because they remember it.
const PORT: u16 = 4517;
/// The Keychain entry with the key this Mac proves itself with.
const KEY_ENTRY: &str = "phones-mac-key";
/// Messages in one answer.
const PAGE: u32 = 100;

/// Settings → Phones.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PhonesState {
    pub on: bool,
    pub keep_awake: bool,
    /// Why phones can't connect although they are on.
    pub error: Option<String>,
    pub phones: Vec<PairedPhone>,
    /// A phone that scanned the code and waits for my yes.
    pub asking: Option<PhoneAsking>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PairedPhone {
    pub id: String,
    pub name: String,
    #[specta(type = specta_typescript::Number)]
    pub added_at: TimestampMs,
    #[specta(type = specta_typescript::Number)]
    pub last_seen_at: TimestampMs,
    pub connected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PhoneAsking {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PairingQr {
    /// For [`cancel_pairing`].
    pub id: String,
    /// The QR code as an SVG picture.
    pub svg: String,
    #[specta(type = specta_typescript::Number)]
    pub until: TimestampMs,
}

#[derive(Default)]
pub struct Phones {
    /// Held while turning phones on or off, so that two clicks can't cross.
    running: tokio::sync::Mutex<Option<Running>>,
    remote: Mutex<Option<Arc<Remote<Mac>>>>,
    /// The pairing code that works now.
    code: Mutex<Option<String>>,
    asking: Mutex<Option<(PhoneAsking, oneshot::Sender<bool>)>>,
    error: Mutex<Option<String>>,
}

/// Everything that is only there while phones are on.
struct Running {
    listening: Listening,
    listeners: Vec<EventId>,
    /// Keeps the Mac awake; stopped when dropped.
    awake: Option<Child>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Phones {
    /// Tells connected phones about a change.
    pub fn tell(&self, event: Event) {
        if let Some(remote) = lock(&self.remote).as_ref() {
            remote.send(event);
        }
    }

    fn remote(&self) -> Result<Arc<Remote<Mac>>, CommandError> {
        lock(&self.remote).clone().ok_or_else(|| CommandError::invalid("Turn on phones first."))
    }
}

/// Turns phones on at startup if I left them on.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        match with_store(&state.store, goni_store::Store::phone_settings).await {
            Ok(settings) if settings.on => apply(&app, settings).await,
            _ => {}
        }
    });
}

/// Starts or stops listening, and keeping awake, to match the settings.
async fn apply(app: &AppHandle, settings: PhoneSettings) {
    let phones = &app.state::<AppState>().phones;
    let mut running = phones.running.lock().await;
    if settings.on && running.is_none() {
        let started = turn_on(app).await;
        *lock(&phones.error) = started.as_ref().err().cloned();
        *running = started.ok();
    } else if !settings.on {
        *lock(&phones.asking) = None;
        *lock(&phones.error) = None;
        if let Some(remote) = lock(&phones.remote).take() {
            remote.disconnect_all();
        }
        for id in running.take().map(|r| r.listeners).unwrap_or_default() {
            app.unlisten(id);
        }
    }
    if let Some(running) = running.as_mut() {
        if !settings.keep_awake {
            running.awake = None;
        } else if running.awake.is_none() {
            running.awake = keep_awake();
        }
    }
    let _ = PhonesChanged.emit(app);
}

/// The Keychain; debug builds can keep the key in memory instead, so that tests leave no trace.
fn secrets() -> Secrets {
    if cfg!(debug_assertions) && std::env::var_os("GONI_TEST_SECRETS").is_some() {
        return Secrets::memory();
    }
    Secrets::Keychain
}

async fn turn_on(app: &AppHandle) -> Result<Running, String> {
    let secrets = secrets();
    let kept = secrets.read(KEY_ENTRY).await.map_err(|e| e.to_string())?;
    let key = match kept.as_deref().and_then(MacKey::from_secret) {
        Some(key) => key,
        None => {
            let key = MacKey::generate().map_err(|e| e.to_string())?;
            secrets.save(KEY_ENTRY, key.to_secret()).await.map_err(|e| e.to_string())?;
            key
        }
    };
    let remote = Remote::new(key, Mac { name: mac_name().await, app: app.clone() });
    let listening = remote.listen(PORT).await.map_err(|error| {
        tracing::warn!(%error, "phones can't connect");
        format!("Goni can't listen for phones: another program, or a second Goni, may be using port {PORT}.")
    })?;
    *lock(&app.state::<AppState>().phones.remote) = Some(Arc::clone(&remote));
    Ok(Running { listening, listeners: forward(app, &remote), awake: None })
}

/// Sends the Mac's changes to phones. Temporary chats stay on the Mac.
fn forward(app: &AppHandle, remote: &Arc<Remote<Mac>>) -> Vec<EventId> {
    let on = || (app.clone(), Arc::clone(remote));
    let mut ids = Vec::new();
    let (a, r) = on();
    ids.push(MessageChanged::listen_any(app, move |e| {
        if !is_temporary(&a, &Conv::of(&e.payload.0)) {
            r.send(Event::Message { message: e.payload.0 });
        }
    }));
    let (_, r) = on();
    ids.push(MessageDeleted::listen_any(app, move |e| {
        let MessageDeleted { id, room_id, thread_id } = e.payload;
        r.send(Event::MessageDeleted { id, room_id, thread_id });
    }));
    let (a, r) = on();
    ids.push(PermissionRequested::listen_any(app, move |e| {
        if let Some(request) = for_phone(&a, e.payload.0) {
            r.send(Event::Asked { request });
        }
    }));
    let (_, r) = on();
    ids.push(PermissionClosed::listen_any(app, move |e| r.send(Event::AskClosed { id: e.payload.id })));
    let (a, r) = on();
    ids.push(RunsChanged::listen_any(app, move |e| r.send(Event::Runs { active: kept_runs(&a, e.payload.active) })));
    let (_, r) = on();
    ids.push(RoomChanged::listen_any(app, move |e| r.send(Event::Room { room: e.payload.0.into() })));
    let (_, r) = on();
    ids.push(MessagesRead::listen_any(app, move |e| r.send(Event::Read { message_ids: e.payload.message_ids })));
    ids
}

fn is_temporary(app: &AppHandle, conv: &Conv) -> bool {
    app.state::<AppState>().temporary.has(conv)
}

fn kept_runs(app: &AppHandle, active: Vec<goni_core::ActiveRun>) -> Vec<goni_core::ActiveRun> {
    active.into_iter().filter(|r| !is_temporary(app, &Conv::new(&r.room_id, r.thread_id.as_deref()))).collect()
}

/// A permission card as phones get it: "always" is answered on the Mac only.
fn for_phone(app: &AppHandle, request: PermissionRequest) -> Option<PermissionRequest> {
    if is_temporary(app, &Conv::new(&request.room_id, request.thread_id.as_deref())) {
        return None;
    }
    Some(only_once(request))
}

fn only_once(mut request: PermissionRequest) -> PermissionRequest {
    request.options.retain(|o| o.kind == "allow_once" || o.kind == "reject_once");
    request
}

/// The option a phone's yes or no stands for. `Ok(None)` declines a card that has no "no".
fn choice(request: &PermissionRequest, allow: bool) -> Result<Option<String>, String> {
    let kind = if allow { "allow_once" } else { "reject_once" };
    match request.options.iter().find(|o| o.kind == kind) {
        Some(option) => Ok(Some(option.id.clone())),
        None if allow => Err("This can only be allowed on your Mac.".into()),
        None => Ok(None),
    }
}

/// macOS's own tool: `-s` works only while plugged in, and `-w` ends it with Goni.
fn keep_awake() -> Option<Child> {
    Command::new("/usr/bin/caffeinate")
        .args(["-s", "-w", &std::process::id().to_string()])
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| tracing::warn!(%error, "can't keep the Mac awake"))
        .ok()
}

/// One of macOS's names for this Mac.
async fn scutil(which: &str) -> Option<String> {
    let output = Command::new("/usr/sbin/scutil").args(["--get", which]).output().await.ok()?;
    let name = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (output.status.success() && !name.is_empty()).then_some(name)
}

async fn mac_name() -> String {
    scutil("ComputerName").await.unwrap_or_else(|| "Your Mac".into())
}

/// Where a phone on my network can reach this Mac: its name, which stays, and its address now.
async fn hosts() -> Vec<String> {
    let mut hosts = Vec::new();
    if let Some(name) = scutil("LocalHostName").await {
        hosts.push(format!("{name}.local"));
    }
    // Asks the system which address it would use, Wi-Fi or cable; nothing is sent.
    let address = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        .and_then(|socket| socket.connect(("192.0.2.1", 9)).and_then(|()| socket.local_addr()));
    if let Ok(address) = address {
        hosts.push(address.ip().to_string());
    }
    hosts
}

/// This Mac, for phones.
struct Mac {
    name: String,
    app: AppHandle,
}

impl Host for Mac {
    fn mac_name(&self) -> String {
        self.name.clone()
    }

    async fn phone(&self, key: &str) -> Option<String> {
        let key = key.to_owned();
        with_store(&self.app.state::<AppState>().store, move |s| s.phone_with_key(&key)).await.ok()?
    }

    async fn add(&self, name: String, key: String) -> Option<String> {
        let state = self.app.state::<AppState>();
        let id = goni_store::new_id();
        let (answer, said) = oneshot::channel();
        *lock(&state.phones.asking) = Some((PhoneAsking { id: id.clone(), name: name.clone() }, answer));
        let forget = Forget { app: self.app.clone(), id };
        let _ = PhonesChanged.emit(&self.app);
        let yes = said.await.unwrap_or(false);
        drop(forget);
        if !yes {
            return None;
        }
        with_store(&state.store, move |s| s.add_phone(&name, &key)).await.ok()
    }

    async fn changed(&self, phone_id: &str) {
        let id = phone_id.to_owned();
        let _ = with_store(&self.app.state::<AppState>().store, move |s| s.phone_seen(&id)).await;
        let _ = PhonesChanged.emit(&self.app);
    }

    async fn answer(&self, phone_id: String, ask: Ask) -> Result<Answer, String> {
        answer(&self.app, phone_id, ask).await.map_err(|e| e.message)
    }
}

/// Takes the question off my screen, also when the phone gave up or I took too long.
struct Forget {
    app: AppHandle,
    id: String,
}

impl Drop for Forget {
    fn drop(&mut self) {
        let state = self.app.state::<AppState>();
        let mut asking = lock(&state.phones.asking);
        if asking.as_ref().is_some_and(|(a, _)| a.id == self.id) {
            *asking = None;
        }
        drop(asking);
        let _ = PhonesChanged.emit(&self.app);
    }
}

async fn answer(app: &AppHandle, phone_id: String, ask: Ask) -> Result<Answer, CommandError> {
    let state = || app.state::<AppState>();
    let store = &state().store;
    Ok(match ask {
        Ask::Home => Answer::Home { home: home(app).await? },
        Ask::Messages { room_id, before, limit } => Answer::Messages {
            messages: commands::list_messages(state(), room_id, before, limit.clamp(1, PAGE)).await?,
        },
        Ask::Thread { thread_id } => Answer::Messages { messages: commands::list_thread(state(), thread_id).await? },
        Ask::Chats { room_id } => Answer::Chats { chats: commands::list_chats(state(), room_id).await? },
        Ask::OpenDm { agent_id } => {
            let room = commands::open_dm(state(), agent_id).await?;
            let _ = RoomChanged(room.clone()).emit(app);
            Answer::Room { room: room.into() }
        }
        Ask::Post { post_id, room_id, thread_id, body, attachment_ids } => {
            let (message, new) = with_store(store, move |s| {
                s.post_from_phone(&phone_id, &post_id, &room_id, thread_id.as_deref(), &body, &attachment_ids)
            })
            .await?;
            if new {
                let _ = MessageChanged(message.clone()).emit(app);
                runner::on_my_message(app, &message).await;
            }
            Answer::Message { message }
        }
        Ask::Attach { name, mime, data } => {
            Answer::Attachment { attachment: attachments::stage_attachment(state(), name, mime, data).await? }
        }
        Ask::MarkRead { message_ids } => {
            commands::mark_read(app.clone(), state(), message_ids).await?;
            Answer::Done
        }
        Ask::Retry { message_id } => {
            kept(app, &message_id).await?;
            commands::retry_message(app.clone(), state(), message_id).await?;
            Answer::Done
        }
        Ask::Stop { message_id } => {
            kept(app, &message_id).await?;
            commands::stop_message(app.clone(), message_id).await?;
            Answer::Done
        }
        Ask::Respond { permission_id, allow } => {
            let gone = || CommandError::invalid("This was already answered.");
            let request = waiting(app).await?.into_iter().find(|r| r.id == permission_id).ok_or_else(gone)?;
            let option = choice(&request, allow).map_err(CommandError::invalid)?;
            if !runner::respond_permission(app, &permission_id, option.as_deref()) {
                return Err(gone());
            }
            Answer::Done
        }
        Ask::File { attachment_id } => {
            let file = with_store(store, move |s| s.get_attachment(&attachment_id)).await?;
            let bytes = tokio::fs::read(&file.path)
                .await
                .map_err(|_| CommandError::invalid(format!("{} is no longer on your Mac.", file.attachment.name)))?;
            Answer::File { attachment: file.attachment, data: goni_core::base64_encode(&bytes) }
        }
        Ask::Artifact { id, version } => {
            Answer::Artifact { content: artifacts::artifact_content(state(), id, version).await? }
        }
        Ask::Search { query } => Answer::Found { hits: commands::search_messages(state(), query).await? },
        Ask::TickTodo { list_id, index, done } => {
            Answer::Message { message: todos::set_todo_done(app.clone(), state(), list_id, index, done).await? }
        }
    })
}

/// The message, if it is in a room and not in a temporary chat.
async fn kept(app: &AppHandle, message_id: &str) -> Result<Message, CommandError> {
    let id = message_id.to_owned();
    with_store(&app.state::<AppState>().store, move |s| s.get_message(&id)).await
}

/// What waits for me, as phones see it.
async fn waiting(app: &AppHandle) -> Result<Vec<PermissionRequest>, CommandError> {
    let all = commands::list_permissions(app.state()).await?;
    Ok(all.into_iter().filter_map(|r| for_phone(app, r)).collect())
}

async fn home(app: &AppHandle) -> Result<Home, CommandError> {
    let state = app.state::<AppState>();
    let (rooms, agents, unread) = with_store(&state.store, |s| {
        let accounts = s.list_accounts()?;
        let agents = s.list_agents()?.into_iter().filter_map(|agent| {
            let provider = accounts.iter().find(|a| a.id == agent.account_id)?.provider;
            Some(PhoneAgent::new(agent, provider))
        });
        let rooms = s.list_rooms()?.into_iter().filter(|r| r.archived_at.is_none()).map(PhoneRoom::from);
        Ok((rooms.collect(), agents.collect(), s.list_unread()?))
    })
    .await?;
    Ok(Home { rooms, agents, unread, active: kept_runs(app, state.runs.active()), waiting: waiting(app).await? })
}

// ---------------------------------------------------------------------------------------------
// Settings → Phones

#[tauri::command]
#[specta::specta]
pub async fn list_phones(state: State<'_, AppState>) -> Result<PhonesState, CommandError> {
    let (settings, rows) = with_store(&state.store, |s| Ok((s.phone_settings()?, s.phones()?))).await?;
    let remote = lock(&state.phones.remote).clone();
    let phones = rows
        .into_iter()
        .map(|p| PairedPhone {
            connected: remote.as_ref().is_some_and(|r| r.is_online(&p.id)),
            id: p.id,
            name: p.name,
            added_at: p.added_at,
            last_seen_at: p.last_seen_at,
        })
        .collect();
    Ok(PhonesState {
        on: settings.on,
        keep_awake: settings.keep_awake,
        error: lock(&state.phones.error).clone(),
        phones,
        asking: lock(&state.phones.asking).as_ref().map(|(a, _)| a.clone()),
    })
}

/// Lets phones connect or not, and keeps the Mac awake for them or not.
#[tauri::command]
#[specta::specta]
pub async fn set_phones(
    app: AppHandle,
    state: State<'_, AppState>,
    on: bool,
    keep_awake: bool,
) -> Result<PhonesState, CommandError> {
    let settings = PhoneSettings { on, keep_awake };
    with_store(&state.store, move |s| s.save_phone_settings(settings)).await?;
    apply(&app, settings).await;
    list_phones(state).await
}

/// A new QR code for one phone; the code before stops working.
#[tauri::command]
#[specta::specta]
pub async fn pair_phone(state: State<'_, AppState>) -> Result<PairingQr, CommandError> {
    let remote = state.phones.remote()?;
    let port = state.phones.running.lock().await.as_ref().map_or(PORT, |r| r.listening.port);
    let until = goni_store::now_ms() + i64::try_from(PAIRING_TIME.as_millis()).unwrap_or_default();
    let (hosts, id) = (hosts().await, goni_store::new_id());
    let link = {
        // Held for both, so that the id is always the one of the code that works.
        let mut code = lock(&state.phones.code);
        *code = Some(id.clone());
        remote.new_code(&hosts, port).map_err(|e| CommandError::internal(e.to_string()))?
    };
    let svg = qr_svg(&link).map_err(|e| CommandError::internal(e.to_string()))?;
    Ok(PairingQr { id, svg, until })
}

/// A code that is no longer on screen stops working; a newer one still does.
#[tauri::command]
#[specta::specta]
pub async fn cancel_pairing(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let mut code = lock(&state.phones.code);
    if code.as_deref() == Some(id.as_str()) {
        *code = None;
        if let Ok(remote) = state.phones.remote() {
            remote.cancel_code();
        }
    }
    Ok(())
}

/// My answer about the phone that scanned the code. False if it is no longer waiting.
#[tauri::command]
#[specta::specta]
pub async fn answer_phone(state: State<'_, AppState>, id: String, allow: bool) -> Result<bool, CommandError> {
    let mut asking = lock(&state.phones.asking);
    if asking.as_ref().is_none_or(|(a, _)| a.id != id) {
        return Ok(false);
    }
    Ok(asking.take().is_some_and(|(_, answer)| answer.send(allow).is_ok()))
}

/// Cuts a phone off at once; it can only come back by pairing again.
#[tauri::command]
#[specta::specta]
pub async fn remove_phone(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<PhonesState, CommandError> {
    with_store(&state.store, {
        let id = id.clone();
        move |s| s.remove_phone(&id)
    })
    .await?;
    if let Ok(remote) = state.phones.remote() {
        remote.disconnect(&id);
    }
    let _ = PhonesChanged.emit(&app);
    list_phones(state).await
}

#[cfg(test)]
mod tests {
    use goni_core::PermissionOption;

    use super::*;

    fn card(kinds: &[&str]) -> PermissionRequest {
        let options =
            kinds.iter().map(|k| PermissionOption { id: format!("id-{k}"), name: "x".into(), kind: (*k).into() });
        PermissionRequest {
            id: "p".into(),
            message_id: "m".into(),
            room_id: "r".into(),
            agent_id: None,
            thread_id: None,
            title: "Run a command".into(),
            details: Vec::new(),
            options: options.collect(),
        }
    }

    #[test]
    fn a_phone_allows_once_or_declines_and_never_always() {
        let all = only_once(card(&["allow_always", "allow_once", "reject_once", "reject_always"]));
        assert_eq!(all.options.len(), 2);
        assert_eq!(choice(&all, true).unwrap().as_deref(), Some("id-allow_once"));
        assert_eq!(choice(&all, false).unwrap().as_deref(), Some("id-reject_once"));
        let always = only_once(card(&["allow_always"]));
        assert!(choice(&always, true).is_err());
        assert_eq!(choice(&always, false).unwrap(), None);
    }

    #[tokio::test]
    async fn the_mac_says_where_it_is() {
        let hosts = hosts().await;
        assert!(hosts.iter().all(|h| !h.is_empty() && !h.contains([',', '&', ' '])), "{hosts:?}");
    }
}
