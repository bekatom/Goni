/// Every command the UI may call. Keep in sync with `specta_builder()` in `src/lib.rs`
/// and with `capabilities/default.json`.
const COMMANDS: &[&str] = &[
    "list_rooms",
    "create_room",
    "update_room",
    "delete_room",
    "list_messages",
    "post_message",
    "search_messages",
    "retry_message",
    "list_thread",
    "open_dm",
    "list_active_runs",
    "list_permissions",
    "respond_permission",
    "stop_message",
    "stop_room",
    "get_settings",
    "save_settings",
    "list_accounts",
    "account_status",
    "create_account",
    "rename_account",
    "delete_account",
    "start_login",
    "send_login_input",
    "cancel_login",
    "sign_out_account",
    "runtime_status",
    "install_adapter",
    "list_models",
    "open_link",
    "list_agents",
    "default_working_dir",
    "create_agent",
    "update_agent",
    "delete_agent",
    "list_memories",
    "create_memory",
    "update_memory",
    "set_memory_pinned",
    "delete_memory",
    "approve_memory",
    "reject_memory",
    "split_memory_import",
    "import_memories",
    "export_memories",
];

fn main() {
    let attributes = tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    if let Err(error) = tauri_build::try_build(attributes) {
        panic!("tauri build failed: {error:#}");
    }
}
