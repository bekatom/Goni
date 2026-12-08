/// Every command the UI may call. Keep in sync with `specta_builder()` in `src/lib.rs`
/// and with `capabilities/default.json`.
const COMMANDS: &[&str] =
    &["list_rooms", "create_room", "update_room", "delete_room", "list_messages", "post_message", "search_messages"];

fn main() {
    let attributes = tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    if let Err(error) = tauri_build::try_build(attributes) {
        panic!("tauri build failed: {error:#}");
    }
}
