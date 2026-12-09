// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some(goni_lib::MCP_FLAG) {
        if let Err(error) = goni_lib::run_mcp_server() {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    if let Err(error) = goni_lib::run() {
        eprintln!("Goni failed to start: {error}");
        std::process::exit(1);
    }
}
