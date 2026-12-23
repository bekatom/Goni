//! Goni desktop app: wires the store to typed Tauri commands.

mod accounts;
mod agents;
mod apps;
mod artifacts;
mod attachments;
mod commands;
mod error;
mod events;
mod links;
mod memory;
mod phones;
mod room_tools;
mod runner;
mod schedules;
mod state;
mod temporary;
mod todos;
mod window;

use goni_store::Store;
use tauri::Manager;
use tauri_specta::{Builder, collect_commands, collect_events};

/// The argument that runs this executable as the agents' `room` MCP server instead of the app.
pub const MCP_FLAG: &str = "--mcp-room";

/// MCP mode: serves the room tools on stdin/stdout for one agent session. Logs nothing to
/// stdout, which belongs to the protocol.
pub fn run_mcp_server() -> Result<(), goni_mcp::McpError> {
    tauri::async_runtime::block_on(goni_mcp::serve_stdio_from_env())
}

/// Where the TypeScript bindings for the UI are written.
pub const BINDINGS_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../ui/src/bindings.ts");

pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::list_rooms,
            commands::create_room,
            commands::set_room_agents,
            commands::update_room,
            commands::archive_room,
            commands::delete_room,
            commands::list_messages,
            commands::post_message,
            temporary::post_temporary_message,
            temporary::end_temporary_chat,
            commands::search_messages,
            commands::retry_message,
            commands::delete_message,
            commands::pin_message,
            commands::list_pinned,
            commands::export_message,
            attachments::stage_attachment,
            attachments::discard_attachment,
            attachments::attachment_preview,
            attachments::open_attachment,
            attachments::reveal_attachment,
            attachments::list_files,
            attachments::delete_file,
            links::open_message_link,
            commands::list_thread,
            commands::list_chats,
            commands::rename_chat,
            commands::pin_chat,
            commands::open_dm,
            commands::list_active_runs,
            commands::list_permissions,
            commands::respond_permission,
            commands::stop_message,
            commands::stop_room,
            commands::get_settings,
            commands::save_settings,
            commands::get_my_avatar,
            commands::set_my_avatar,
            commands::list_failed_replies,
            commands::dismiss_failure,
            commands::agent_activity,
            commands::list_activity,
            commands::usage_summary,
            commands::account_limits,
            commands::get_run_usage,
            commands::list_unread,
            commands::mark_read,
            commands::briefing,
            commands::briefing_read_at,
            commands::mark_briefing_read,
            accounts::list_accounts,
            accounts::account_status,
            accounts::create_account,
            accounts::rename_account,
            accounts::delete_account,
            accounts::start_login,
            accounts::send_login_input,
            accounts::cancel_login,
            accounts::sign_out_account,
            accounts::set_api_key,
            accounts::runtime_status,
            accounts::install_adapter,
            accounts::list_models,
            accounts::open_link,
            agents::list_agents,
            agents::default_working_dir,
            agents::create_agent,
            agents::update_agent,
            agents::delete_agent,
            apps::list_connectors,
            apps::list_vaults,
            apps::open_connector_page,
            apps::connect_app,
            apps::cancel_connect,
            apps::connect_obsidian,
            apps::disconnect_app,
            memory::list_memories,
            memory::create_memory,
            memory::update_memory,
            memory::set_memory_pinned,
            memory::delete_memory,
            memory::approve_memory,
            memory::reject_memory,
            memory::split_memory_import,
            memory::import_memories,
            memory::export_memories,
            schedules::list_schedules,
            schedules::create_schedule,
            schedules::update_schedule,
            schedules::delete_schedule,
            schedules::run_schedule_now,
            artifacts::list_artifacts,
            artifacts::list_all_artifacts,
            artifacts::get_artifact,
            artifacts::artifact_content,
            artifacts::list_artifact_versions,
            artifacts::create_artifact,
            artifacts::update_artifact,
            todos::set_todo_done,
            artifacts::restore_artifact_version,
            artifacts::duplicate_artifact,
            artifacts::archive_artifact,
            artifacts::delete_artifact,
            artifacts::save_download,
            phones::list_phones,
            phones::set_phones,
            phones::pair_phone,
            phones::cancel_pairing,
            phones::answer_phone,
            phones::remove_phone,
        ])
        .events(collect_events![
            events::MessageChanged,
            events::PermissionRequested,
            events::PermissionClosed,
            events::LoginProgress,
            events::InstallProgress,
            events::RunsChanged,
            events::MemoryChanged,
            events::MessageDeleted,
            events::AccountLimitChanged,
            events::RoomChanged,
            events::SchedulesChanged,
            events::UsageChanged,
            artifacts::ArtifactChanged,
            events::ConnectorsChanged,
            events::AppActionDone,
            events::MessagesRead,
            events::PhonesChanged,
        ])
}

/// Writes `ui/src/bindings.ts`.
pub fn export_bindings(builder: &Builder<tauri::Wry>) -> Result<(), String> {
    let typescript =
        specta_typescript::Typescript::default().header("// @ts-nocheck\n/* biome-ignore-all lint: generated */");
    builder.export(typescript, BINDINGS_PATH).map_err(|e| format!("could not export TypeScript bindings: {e}"))
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("goni=info,goni_lib=info")),
        )
        .init();

    let builder = specta_builder();
    #[cfg(debug_assertions)]
    export_bindings(&builder)?;

    tauri::Builder::default()
        .invoke_handler(builder.invoke_handler())
        .plugin(window::stay_here())
        // Websites run on an origin of their own: no cookies, storage or IPC of the app's.
        .register_asynchronous_uri_scheme_protocol(artifacts::SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(artifacts::serve_website(&app, &request).await);
            });
        })
        .setup(move |app| {
            builder.mount_events(app);
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let store = Store::open(&data_dir.join("goni.db"))?;
            let recovered = store.recover_interrupted()?;
            if recovered > 0 {
                tracing::info!(recovered, "marked replies interrupted by the last quit as cancelled");
            }
            attachments::prune(&store, &data_dir);
            let connectors = goni_connectors::Connectors::new(goni_connectors::Secrets::Keychain)?;
            app.manage(state::AppState::new(store, data_dir, apps::Apps::new(connectors)));
            tracing::info!("store opened");
            let tools = std::sync::Arc::new(room_tools::RoomTools { app: app.handle().clone() });
            match tauri::async_runtime::block_on(goni_mcp::Bridge::start(tools)) {
                Ok(bridge) => {
                    let _ = app.state::<state::AppState>().bridge.set(bridge);
                }
                // Agents still work, only without room tools.
                Err(error) => tracing::warn!("room tools unavailable: {error}"),
            }
            schedules::start(app.handle().clone());
            phones::start(app.handle().clone());
            window::open(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())?
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Forget temporary chats and stop every agent process before the app goes.
                let state = app.state::<state::AppState>();
                tauri::async_runtime::block_on(async {
                    temporary::end_all(&state).await;
                    state.pool.shutdown().await;
                });
            }
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    /// `cargo test -p goni export_bindings` regenerates the UI bindings without starting the app.
    #[test]
    fn export_bindings() {
        super::export_bindings(&super::specta_builder()).unwrap();
    }

    /// A command missing from build.rs or the capability is refused at run time as
    /// "not allowed. Command not found", which no other test sees.
    #[test]
    fn every_command_is_allowed() {
        let source = include_str!("lib.rs");
        let build = include_str!("../build.rs");
        let capability = include_str!("../capabilities/default.json");
        // The `module::command,` lines of `collect_commands![…]` in specta_builder().
        let start = source.find("collect_commands![").unwrap();
        let end = start + source[start..].find(']').unwrap();
        let commands: Vec<&str> = source[start..end]
            .lines()
            .filter_map(|line| line.trim().strip_suffix(',')?.split_once("::").map(|(_, name)| name))
            .collect();
        assert!(commands.len() > 50, "found only {} commands", commands.len());
        for command in commands {
            assert!(build.contains(&format!("\"{command}\"")), "{command} is missing from build.rs COMMANDS");
            let permission = format!("\"allow-{}\"", command.replace('_', "-"));
            assert!(capability.contains(&permission), "{permission} is missing from capabilities/default.json");
        }
    }
}
