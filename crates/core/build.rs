//! Builds Goni's Google client in, if there is one: see `google-client/README.md`.

use std::path::Path;

fn main() -> Result<(), String> {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=GONI_WITHOUT_GOOGLE");
    // The folder is always there, so a file added later is noticed too.
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../google-client");
    println!("cargo:rerun-if-changed={}", folder.display());
    let file = folder.join("google.json");
    if std::env::var("GONI_WITHOUT_GOOGLE").is_ok_and(|v| v == "1") || !file.exists() {
        return Ok(());
    }
    let wrong = |what: &str| format!("google-client/google.json {what}: see google-client/README.md");
    let text = std::fs::read_to_string(&file).map_err(|_| wrong("could not be read"))?;
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| wrong("is not JSON"))?;
    let client = json.get("installed").ok_or_else(|| wrong("is not a Desktop app client"))?;
    let get = |key: &str| {
        client[key]
            .as_str()
            .filter(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_graphic()))
            .ok_or_else(|| wrong(&format!("has no {key}")))
    };
    println!("cargo:rustc-env=GONI_GOOGLE_CLIENT_ID={}", get("client_id")?);
    println!("cargo:rustc-env=GONI_GOOGLE_CLIENT_SECRET={}", get("client_secret")?);
    Ok(())
}
