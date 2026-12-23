//! Artifacts in the app: what agents' artifact tools do, the commands behind the artifact panel
//! and library, and the separate origin interactive websites run on.
//!
//! Agents act only in their session's room (their token names it) and only while they are working
//! on a request there; everything they send is checked like my own input.

use std::collections::BTreeMap;

use goni_core::{
    Artifact, ArtifactChanges, ArtifactContent, ArtifactInput, ArtifactKind, ArtifactRef, ArtifactVersion, Author,
};
use goni_mcp::Session;
use goni_store::ArtifactPlace;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::runner::Conv;
use crate::state::{AppState, with_store};

/// The URI scheme websites are served on: an origin of their own, with no access to Goni's.
pub const SCHEME: &str = "goni-artifact";

/// What a website may do: run its own inline code and draw. No network, no navigation, no
/// frames, no forms that leave the page. Repeated by the `sandbox` attribute on the iframe.
const WEBSITE_CSP: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; \
     style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data:; media-src data: blob:; \
     worker-src blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; form-action 'none'; \
     base-uri 'none'; sandbox allow-scripts allow-forms allow-modals";

/// Most artifacts an agent's list shows.
const AGENT_LIST_MAX: usize = 50;

/// What happened to an artifact, for the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactChange {
    /// `artifact.created`
    Created,
    /// Its details changed (title, description, language, filename) without a new version.
    Updated,
    /// `artifact.version.created`: new content, or an old version restored.
    VersionCreated,
    /// `artifact.archived`
    Archived,
    Unarchived,
}

/// An artifact was created, changed or archived.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactChanged {
    pub artifact: Artifact,
    pub change: ArtifactChange,
}

fn emit(app: &AppHandle, artifact: &Artifact, change: ArtifactChange) {
    // Audit trail in the app log: who did what to which artifact, never its content.
    tracing::info!(artifact = %artifact.id, version = artifact.current_version, ?change, by = ?artifact.updated_by, "artifact changed");
    let _ = ArtifactChanged { artifact: artifact.clone(), change }.emit(app);
}

fn reference(artifact: &Artifact) -> ArtifactRef {
    ArtifactRef {
        id: artifact.id.clone(),
        kind: artifact.kind,
        title: artifact.title.clone(),
        description: artifact.description.clone(),
        version: artifact.current_version,
    }
}

// ---------------------------------------------------------------------------------------------
// Agents' tools

/// The agent may use the room's artifacts: it is a member (or the DM's agent).
pub(crate) async fn check_member(app: &AppHandle, session: &Session) -> Result<(), String> {
    let state = app.state::<AppState>();
    let (room_id, agent_id) = (session.room_id.clone(), session.agent_id.clone());
    let room = with_store(&state.store, move |s| {
        s.get_agent(&agent_id)?;
        s.get_room(&room_id)
    })
    .await
    .map_err(|e| e.message)?;
    if room.has_agent(&session.agent_id) { Ok(()) } else { Err("You are not a member of this room.".to_owned()) }
}

/// The agent may write now: it is working on a request in this conversation and has writes left.
/// Returns its reply, which the artifact belongs to.
async fn begin_write(app: &AppHandle, session: &Session) -> Result<Option<String>, String> {
    check_member(app, session).await?;
    let state = app.state::<AppState>();
    let conv = Conv::new(&session.room_id, session.thread_id.as_deref());
    if state.runs.hops(&session.agent_id, &conv).is_none() {
        return Err("You can change artifacts only while you are working on a request in this room.".to_owned());
    }
    if !state.runs.count_artifact_write(&session.agent_id, &conv) {
        return Err(format!(
            "You have reached the limit of {} artifact changes in one reply.",
            goni_core::ARTIFACT_WRITES_PER_RUN
        ));
    }
    Ok(state.runs.message_id(&session.agent_id, &conv))
}

/// The artifact, if it is in the session's room. Others do not exist as far as the agent knows.
async fn artifact_in_room(app: &AppHandle, session: &Session, id: String) -> Result<Artifact, String> {
    let state = app.state::<AppState>();
    let artifact = with_store(&state.store, move |s| s.get_artifact(&id)).await.map_err(|e| e.message)?;
    if artifact.room_id == session.room_id { Ok(artifact) } else { Err("No artifact with that id here.".to_owned()) }
}

fn after_write(app: &AppHandle, session: &Session, artifact: &Artifact, change: ArtifactChange) {
    let state = app.state::<AppState>();
    let conv = Conv::new(&session.room_id, session.thread_id.as_deref());
    state.runs.note_artifact(&session.agent_id, &conv, reference(artifact));
    emit(app, artifact, change);
}

pub struct CreateArgs {
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub format: Option<String>,
    pub language: Option<String>,
    pub filename: Option<String>,
    pub content: String,
}

pub async fn agent_create(app: &AppHandle, session: &Session, args: CreateArgs) -> Result<String, String> {
    let kind = ArtifactKind::parse(&args.kind)
        .ok_or_else(|| format!("Unknown type \"{}\": use document, code, website or diagram.", args.kind))?;
    if let Some(format) = args.format.as_deref().map(str::trim).filter(|f| !f.is_empty())
        && !format.eq_ignore_ascii_case(kind.format())
    {
        return Err(format!("A {} artifact's format is {}, not {format}.", kind.as_str(), kind.format()));
    }
    let message_id = begin_write(app, session).await?;
    let input = ArtifactInput {
        kind,
        title: args.title,
        description: args.description.unwrap_or_default(),
        language: args.language,
        filename: args.filename,
        content: args.content,
    };
    let state = app.state::<AppState>();
    let (session_owned, message) = (session.clone(), message_id.clone());
    let artifact = with_store(&state.store, move |s| {
        let place = ArtifactPlace {
            room_id: &session_owned.room_id,
            thread_id: session_owned.thread_id.as_deref(),
            message_id: message.as_deref(),
        };
        let by = Author::Agent { id: session_owned.agent_id.clone() };
        s.create_artifact(&place, &by, &input, BTreeMap::new())
    })
    .await
    .map_err(|e| e.message)?;
    after_write(app, session, &artifact, ArtifactChange::Created);
    Ok(format!(
        "Created artifact {id} \"{title}\" ({kind}, version 1). Reference: goni-artifact:{id}@1. It shows as a \
         card under your reply; do not repeat its content in chat. To change it later, call artifact_update with \
         id {id} and base_version 1.",
        id = artifact.id,
        title = artifact.title,
        kind = artifact.kind.as_str(),
    ))
}

pub struct UpdateArgs {
    pub id: String,
    pub base_version: u32,
    pub changes: ArtifactChanges,
}

pub async fn agent_update(app: &AppHandle, session: &Session, args: UpdateArgs) -> Result<String, String> {
    artifact_in_room(app, session, args.id.clone()).await?;
    let message_id = begin_write(app, session).await?;
    let state = app.state::<AppState>();
    let by = Author::Agent { id: session.agent_id.clone() };
    let UpdateArgs { id, base_version, changes } = args;
    let (artifact, versioned) =
        with_store(&state.store, move |s| s.update_artifact(&id, base_version, &by, &changes, message_id.as_deref()))
            .await
            .map_err(|e| e.message)?;
    if versioned {
        after_write(app, session, &artifact, ArtifactChange::VersionCreated);
        Ok(format!(
            "Updated artifact {} \"{}\" to version {}. Reference: goni-artifact:{}@{}.",
            artifact.id, artifact.title, artifact.current_version, artifact.id, artifact.current_version
        ))
    } else {
        after_write(app, session, &artifact, ArtifactChange::Updated);
        Ok(format!(
            "Artifact {} is still at version {}: its content did not change (any new details were saved).",
            artifact.id, artifact.current_version
        ))
    }
}

pub async fn agent_get(app: &AppHandle, session: &Session, id: String, version: Option<u32>) -> Result<String, String> {
    check_member(app, session).await?;
    artifact_in_room(app, session, id.clone()).await?;
    let state = app.state::<AppState>();
    let content = with_store(&state.store, move |s| s.artifact_content(&id, version)).await.map_err(|e| e.message)?;
    let names = agent_names(app).await;
    let a = &content.artifact;
    let mut text = format!(
        "Artifact {} \"{}\": {} ({}), version {} of {}, last changed by {}.",
        a.id,
        a.title,
        a.kind.as_str(),
        a.format,
        content.version,
        a.current_version,
        who(&a.updated_by, &names)
    );
    if a.archived_at.is_some() {
        text.push_str(" It is archived: it cannot be changed until the person unarchives it.");
    }
    if !a.description.is_empty() {
        text.push_str(&format!("\nDescription: {}", a.description));
    }
    if let Some(language) = &a.language {
        text.push_str(&format!("\nLanguage: {language}"));
    }
    if let Some(filename) = &a.filename {
        text.push_str(&format!("\nFilename: {filename}"));
    }
    text.push_str("\n\n");
    text.push_str(&content.content);
    Ok(text)
}

pub async fn agent_list(
    app: &AppHandle,
    session: &Session,
    kind: Option<String>,
    query: Option<String>,
) -> Result<String, String> {
    check_member(app, session).await?;
    let kind = match kind.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        Some(k) => Some(ArtifactKind::parse(k).ok_or_else(|| format!("Unknown type \"{k}\"."))?),
        None => None,
    };
    let state = app.state::<AppState>();
    let room_id = session.room_id.clone();
    let all = with_store(&state.store, move |s| s.list_artifacts(&room_id, false)).await.map_err(|e| e.message)?;
    let words: Vec<String> = query.unwrap_or_default().to_lowercase().split_whitespace().map(str::to_owned).collect();
    let shown: Vec<&Artifact> = all
        .iter()
        .filter(|a| kind.is_none_or(|k| a.kind == k))
        .filter(|a| words.iter().all(|w| a.title.to_lowercase().contains(w)))
        .take(AGENT_LIST_MAX)
        .collect();
    if shown.is_empty() {
        return Ok("No artifacts match in this room.".to_owned());
    }
    let names = agent_names(app).await;
    let mut text = String::from("Artifacts in this room, most recently changed first (artifact_get reads one):");
    for a in shown {
        text.push_str(&format!(
            "\n- [{}] \"{}\" — {}, v{}, last changed by {}",
            a.id,
            a.title,
            a.kind.as_str(),
            a.current_version,
            who(&a.updated_by, &names)
        ));
    }
    Ok(text)
}

async fn agent_names(app: &AppHandle) -> BTreeMap<String, String> {
    let state = app.state::<AppState>();
    with_store(&state.store, |s| s.list_agents())
        .await
        .map(|agents| agents.into_iter().map(|a| (a.id, a.name)).collect())
        .unwrap_or_default()
}

fn who(author: &Author, names: &BTreeMap<String, String>) -> String {
    match author {
        Author::Me => "the person".to_owned(),
        Author::Agent { id } => format!("@{}", names.get(id).map_or("agent", String::as_str)),
    }
}

// ---------------------------------------------------------------------------------------------
// Commands for the panel and library

#[tauri::command]
#[specta::specta]
pub async fn list_artifacts(
    state: State<'_, AppState>,
    room_id: String,
    include_archived: bool,
) -> Result<Vec<Artifact>, CommandError> {
    with_store(&state.store, move |s| s.list_artifacts(&room_id, include_archived)).await
}

/// Every artifact in Goni, for the Artifacts page.
#[tauri::command]
#[specta::specta]
pub async fn list_all_artifacts(state: State<'_, AppState>) -> Result<Vec<Artifact>, CommandError> {
    with_store(&state.store, |s| s.list_all_artifacts(true)).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_artifact(state: State<'_, AppState>, id: String) -> Result<Artifact, CommandError> {
    with_store(&state.store, move |s| s.get_artifact(&id)).await
}

/// The artifact with the content of a version (the current one when none is given).
#[tauri::command]
#[specta::specta]
pub async fn artifact_content(
    state: State<'_, AppState>,
    id: String,
    version: Option<u32>,
) -> Result<ArtifactContent, CommandError> {
    with_store(&state.store, move |s| s.artifact_content(&id, version)).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_artifact_versions(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<ArtifactVersion>, CommandError> {
    with_store(&state.store, move |s| s.list_artifact_versions(&id)).await
}

/// An artifact I make myself, in a room (or a thread of it).
#[tauri::command]
#[specta::specta]
pub async fn create_artifact(
    app: AppHandle,
    state: State<'_, AppState>,
    room_id: String,
    thread_id: Option<String>,
    input: ArtifactInput,
) -> Result<Artifact, CommandError> {
    let artifact = with_store(&state.store, move |s| {
        let place = ArtifactPlace { room_id: &room_id, thread_id: thread_id.as_deref(), message_id: None };
        s.create_artifact(&place, &Author::Me, &input, BTreeMap::new())
    })
    .await?;
    emit(&app, &artifact, ArtifactChange::Created);
    Ok(artifact)
}

/// My edit or rename of an artifact still at `base_version`.
#[tauri::command]
#[specta::specta]
pub async fn update_artifact(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    base_version: u32,
    changes: ArtifactChanges,
) -> Result<Artifact, CommandError> {
    let (artifact, versioned) =
        with_store(&state.store, move |s| s.update_artifact(&id, base_version, &Author::Me, &changes, None)).await?;
    emit(&app, &artifact, if versioned { ArtifactChange::VersionCreated } else { ArtifactChange::Updated });
    Ok(artifact)
}

/// Brings back an old version as a new one.
#[tauri::command]
#[specta::specta]
pub async fn restore_artifact_version(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    version: u32,
    base_version: u32,
) -> Result<Artifact, CommandError> {
    let artifact =
        with_store(&state.store, move |s| s.restore_artifact_version(&id, version, base_version, &Author::Me, None))
            .await?;
    emit(&app, &artifact, ArtifactChange::VersionCreated);
    Ok(artifact)
}

#[tauri::command]
#[specta::specta]
pub async fn duplicate_artifact(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Artifact, CommandError> {
    let artifact = with_store(&state.store, move |s| s.duplicate_artifact(&id, &Author::Me)).await?;
    emit(&app, &artifact, ArtifactChange::Created);
    Ok(artifact)
}

#[tauri::command]
#[specta::specta]
pub async fn archive_artifact(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    archived: bool,
) -> Result<Artifact, CommandError> {
    let artifact = with_store(&state.store, move |s| s.set_artifact_archived(&id, archived)).await?;
    emit(&app, &artifact, if archived { ArtifactChange::Archived } else { ArtifactChange::Unarchived });
    Ok(artifact)
}

/// Deletes an artifact and all its versions for good.
#[tauri::command]
#[specta::specta]
pub async fn delete_artifact(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    with_store(&state.store, {
        let id = id.clone();
        move |s| s.delete_artifact(&id)
    })
    .await?;
    tracing::info!(artifact = %id, "artifact deleted");
    Ok(())
}

/// Saves a download (an artifact's file, or a diagram as SVG or PNG; sent as base64) in Downloads
/// under a new name, never over a file that is there, shows it in Finder, and returns its path.
#[tauri::command]
#[specta::specta]
pub async fn save_download(name: String, data: String) -> Result<String, CommandError> {
    let bytes = goni_core::base64_decode(&data).ok_or_else(|| CommandError::invalid("The file could not be read."))?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err(CommandError::invalid("The file is too large to save."));
    }
    let name = goni_core::artifact_filename(&name)
        .map_err(|e| CommandError::invalid(e.to_string()))?
        .unwrap_or_else(|| "artifact.txt".to_owned());
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_owned(), format!(".{ext}")),
        _ => (name.clone(), String::new()),
    };
    let home = std::env::var_os("HOME").ok_or_else(|| CommandError::invalid("Could not find your home folder."))?;
    let dir = std::path::PathBuf::from(home).join("Downloads");
    let path = tokio::task::spawn_blocking(move || -> std::io::Result<std::path::PathBuf> {
        std::fs::create_dir_all(&dir)?;
        for n in 1..1000 {
            let file = if n == 1 { format!("{stem}{ext}") } else { format!("{stem} {n}{ext}") };
            let path = dir.join(file);
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut f) => {
                    std::io::Write::write_all(&mut f, &bytes)?;
                    return Ok(path);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(std::io::Error::other("too many files with this name"))
    })
    .await
    .map_err(|_| CommandError::invalid("Could not save the file."))?
    .map_err(|e| {
        tracing::warn!(error = %e, "download failed");
        CommandError::invalid("Could not save the file in Downloads.")
    })?;
    let _ = std::process::Command::new("open").arg("-R").arg(&path).spawn();
    Ok(path.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------------------------
// The website origin

/// `<id>/<version>` from a request path such as `/<id>/<version>` or `/<id>%2F<version>`.
pub fn parse_website_path(path: &str) -> Option<(String, u32)> {
    let decoded = path.trim_start_matches('/').replace("%2F", "/").replace("%2f", "/");
    let (id, version) = decoded.split_once('/')?;
    let valid_id = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    let version = version.trim_end_matches('/').parse().ok()?;
    valid_id.then(|| (id.to_owned(), version))
}

/// Serves a website artifact's version with its own locked-down policy. Anything else is 404.
pub async fn serve_website(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let refuse = |status, why: &str| {
        Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(why.as_bytes().to_vec())
            .unwrap_or_default()
    };
    let not_found = || refuse(StatusCode::NOT_FOUND, "Not found");
    if !crate::window::is_offline() {
        let why =
            "Goni could not cut websites off from the network, so it does not show them. Reload, or restart Goni.";
        return refuse(StatusCode::SERVICE_UNAVAILABLE, why);
    }
    let Some((id, version)) = parse_website_path(request.uri().path()) else { return not_found() };
    let state = app.state::<AppState>();
    let Ok(content) = with_store(&state.store, move |s| s.artifact_content(&id, Some(version))).await else {
        return not_found();
    };
    if content.artifact.kind != ArtifactKind::Website {
        return not_found();
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, WEBSITE_CSP)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CACHE_CONTROL, "no-store")
        .header("Cross-Origin-Resource-Policy", "same-origin")
        .body(content.content.into_bytes())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn website_paths_name_an_artifact_and_version_only() {
        let id = "0199a3b2-7c4d-7e8f-9a0b-1c2d3e4f5a6b";
        assert_eq!(parse_website_path(&format!("/{id}/3")), Some((id.to_owned(), 3)));
        assert_eq!(parse_website_path(&format!("/{id}%2F3")), Some((id.to_owned(), 3)));
        assert_eq!(parse_website_path("/../../etc/passwd"), None);
        assert_eq!(parse_website_path(&format!("/{id}")), None);
        assert_eq!(parse_website_path(&format!("/{id}/x")), None);
        assert_eq!(parse_website_path("/<script>/1"), None);
    }

    #[test]
    fn websites_get_no_network() {
        assert!(WEBSITE_CSP.contains("connect-src 'none'"));
        assert!(WEBSITE_CSP.contains("default-src 'none'"));
        assert!(!WEBSITE_CSP.contains("allow-same-origin"));
    }
}
