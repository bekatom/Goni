//! The main window has no network: it shows only what is on this Mac, and runs websites from agents.

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::plugin::TauriPlugin;
use tauri::{App, Manager, Url, WebviewWindowBuilder, Wry};

/// Whether the network is off. Until it is, no website is shown (`artifacts::serve_website`).
static OFFLINE: AtomicBool = AtomicBool::new(false);

pub fn is_offline() -> bool {
    OFFLINE.load(Ordering::Acquire)
}

/// Runs first in every frame: the rules that block web addresses don't cover video calls.
const NO_CALLS: &str = r#"for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) {
  try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
}"#;

/// Keeps every frame on Goni's own pages and away from video calls.
pub fn stay_here() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("stay-here")
        .js_init_script_on_all_frames(NO_CALLS)
        .on_navigation(|window, url| {
            let dev_server = if tauri::is_dev() { window.config().build.dev_url.clone() } else { None };
            may_open(url, dev_server.as_ref())
        })
        .build()
}

/// Goni's UI and the websites it serves. Saying no here also stops WebKit from connecting to an address
/// while it still decides whether to open it. Links I click go to the browser (`links.rs`).
fn may_open(url: &Url, dev_server: Option<&Url>) -> bool {
    match url.scheme() {
        "tauri" | crate::artifacts::SCHEME | "about" => true,
        // Windows serves the same two on hosts of their own.
        "http" if cfg!(windows) && matches!(url.host_str(), Some("tauri.localhost" | "goni-artifact.localhost")) => {
            true
        }
        _ => dev_server.is_some_and(|server| server.origin() == url.origin()),
    }
}

/// A proxy that is not there (this Mac's "discard" port): what goes through it goes nowhere. WebKit connects
/// ahead for a link that opens a new window, and neither the blocked addresses nor `may_open` stop that; older
/// versions of it don't hold `rel="preconnect"` against the blocked addresses either.
/// Connections to this Mac itself go around a proxy.
const NOWHERE: &str = "socks5://127.0.0.1:9";

/// Opens the window described in `tauri.conf.json` and takes the network away from it.
pub fn open(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let config = app.config().app.windows.iter().find(|w| w.label == "main").ok_or("no main window in the config")?;
    let mut window = WebviewWindowBuilder::from_config(app, config)?;
    // `pnpm dev` loads the UI from a server on this Mac.
    let dev_server = if tauri::is_dev() { app.config().build.dev_url.as_ref() } else { None };
    if dev_server.is_none() && can_use_proxy() {
        window = window.proxy_url(Url::parse(NOWHERE)?);
    }
    goni_webview::block_network(&window.build()?, dev_server, |result| match result {
        Ok(()) => OFFLINE.store(true, Ordering::Release),
        Err(error) => tracing::error!("could not take the network from the window, so websites stay closed: {error}"),
    })?;
    Ok(())
}

/// Web views take a proxy since macOS 14; on an older one, asking for it would stop the app.
fn can_use_proxy() -> bool {
    if !cfg!(target_os = "macos") {
        return true;
    }
    let version = Command::new("/usr/bin/sw_vers").arg("-productVersion").output();
    version.is_ok_and(|v| major(&String::from_utf8_lossy(&v.stdout)).is_some_and(|major| major >= 14))
}

fn major(version: &str) -> Option<u32> {
    version.trim().split('.').next()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_its_own_pages() {
        let open = |url: &str, dev: Option<&str>| {
            may_open(&Url::parse(url).unwrap(), dev.map(|d| Url::parse(d).unwrap()).as_ref())
        };
        for own in ["tauri://localhost/", "goni-artifact://localhost/ab-1/2", "about:blank", "about:srcdoc"] {
            assert!(open(own, None), "{own}");
        }
        for other in
            ["https://example.com/", "http://localhost:1420/", "http://127.0.0.1/", "goni://room/1", "file:///"]
        {
            assert!(!open(other, None), "{other}");
        }
        let dev = Some("http://localhost:1420");
        assert!(open("http://localhost:1420/index.html", dev));
        assert!(!open("http://localhost:1421/", dev));
        assert!(!open("goni://room/1", dev));
    }

    #[test]
    fn reads_the_macos_version() {
        assert_eq!(major("26.6.2\n"), Some(26));
        assert_eq!(major("13.7"), Some(13));
        assert_eq!(major(""), None);
    }

    /// Tauri must not open the window itself: that would leave the network on.
    #[test]
    fn the_config_leaves_the_window_to_us() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = config["app"]["windows"].as_array().unwrap();
        assert!(windows.iter().all(|w| w["create"] == false));
        assert!(windows.iter().any(|w| w["label"] == "main"));
    }
}
