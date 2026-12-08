//! Goni desktop app: wires the store to typed Tauri commands.

mod commands;
mod error;

use goni_store::Store;
use tauri::Manager;
use tauri_specta::{Builder, collect_commands};

/// Where the TypeScript bindings for the UI are written.
pub const BINDINGS_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../ui/src/bindings.ts");

pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        commands::list_rooms,
        commands::create_room,
        commands::update_room,
        commands::delete_room,
        commands::list_messages,
        commands::post_message,
        commands::search_messages,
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
        .setup(move |app| {
            builder.mount_events(app);
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let store = Store::open(&data_dir.join("goni.db"))?;
            app.manage(commands::AppState::new(store));
            tracing::info!("store opened");
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    /// `cargo test -p goni export_bindings` regenerates the UI bindings without starting the app.
    #[test]
    fn export_bindings() {
        super::export_bindings(&super::specta_builder()).unwrap();
    }
}
