//! Takes the network away from Goni's window, which shows only what is on this Mac.
//!
//! Websites from agents run in it. The rules they are served with (their Content-Security-Policy)
//! stop them from loading or sending anything, but not from opening bare connections
//! (`rel="preconnect"`) or looking up names (`rel="dns-prefetch"`), which could tell another computer
//! that a page was opened. A WebKit content rule list stops those too (seen on macOS 26; older engines
//! may not hold such hints against it, which is why the window has a proxy as well). Tauri has no way to
//! add one, so this small crate calls WebKit itself; it is the only one where unsafe code is allowed.

use serde_json::json;
use tauri::{Url, WebviewWindow};

/// Blocks every web address in the window. `dev_server` is where `pnpm dev` loads the UI from.
/// `done` hears, on the main thread, whether the block is in place.
pub fn block_network(
    window: &WebviewWindow,
    dev_server: Option<&Url>,
    done: impl FnOnce(Result<(), String>) + Send + 'static,
) -> tauri::Result<()> {
    let rules = rules(dev_server);
    window.with_webview(move |webview| add_rules(&webview, &rules, done))
}

/// The rules as WebKit reads them: https://developer.apple.com/documentation/safariservices/creating-a-content-blocker
fn rules(dev_server: Option<&Url>) -> String {
    let mut rules = vec![
        json!({ "trigger": { "url-filter": "^https?:" }, "action": { "type": "block" } }),
        json!({ "trigger": { "url-filter": "^wss?:" }, "action": { "type": "block" } }),
    ];
    if let Some((host, port)) = dev_server.and_then(|url| Some((url.host_str()?, url.port_or_known_default()?))) {
        for scheme in ["http", "ws"] {
            let server = format!("^{scheme}://{}:{port}/", host.replace('.', "\\."));
            rules.push(json!({ "trigger": { "url-filter": server }, "action": { "type": "ignore-previous-rules" } }));
        }
    }
    serde_json::Value::from(rules).to_string()
}

#[cfg(target_os = "macos")]
fn add_rules(
    webview: &tauri::webview::PlatformWebview,
    rules: &str,
    done: impl FnOnce(Result<(), String>) + Send + 'static,
) {
    use std::cell::Cell;

    use objc2::MainThreadMarker;
    use objc2::rc::Retained;
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKUserContentController};

    let Some(main_thread) = MainThreadMarker::new() else {
        return done(Err("not on the main thread".to_owned()));
    };
    // SAFETY: Tauri gives the window's own WKUserContentController, alive during this call, on the main
    // thread; `retain` keeps it alive for the answer below.
    let controller = unsafe { Retained::retain(webview.controller().cast::<WKUserContentController>()) };
    let Some(controller) = controller else { return done(Err("the window has no controller".to_owned())) };
    // SAFETY: a plain getter, called on the main thread as `main_thread` proves.
    let store = unsafe { WKContentRuleListStore::defaultStore(main_thread) };
    let Some(store) = store else { return done(Err("no store for content rules".to_owned())) };

    // WebKit calls this once, on the main thread.
    let done = Cell::new(Some(done));
    let answer = block2::RcBlock::new(move |list: *mut WKContentRuleList, error: *mut NSError| {
        // SAFETY: WebKit passes a valid list or null, which `as_ref` turns into None.
        let list = unsafe { list.as_ref() };
        // SAFETY: the same for the error.
        let error = unsafe { error.as_ref() };
        let result = match list {
            Some(list) => {
                // SAFETY: both are valid, and this is the main thread.
                unsafe { controller.addContentRuleList(list) };
                Ok(())
            }
            None => Err(error.map_or_else(|| "unknown error".to_owned(), |e| e.localizedDescription().to_string())),
        };
        if let Some(done) = done.take() {
            done(result);
        }
    });
    // SAFETY: no argument is null, and WebKit copies the block to keep it until it has called it.
    unsafe {
        store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&NSString::from_str("goni-no-network")),
            Some(&NSString::from_str(rules)),
            Some(&answer),
        );
    }
}

#[cfg(not(target_os = "macos"))]
fn add_rules(
    _webview: &tauri::webview::PlatformWebview,
    _rules: &str,
    done: impl FnOnce(Result<(), String>) + Send + 'static,
) {
    done(Err("only on macOS so far".to_owned()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_the_web_and_lets_only_the_dev_server_through() {
        let shipped: serde_json::Value = serde_json::from_str(&rules(None)).unwrap();
        let shipped = shipped.as_array().unwrap();
        assert_eq!(shipped.len(), 2);
        assert!(shipped.iter().all(|r| r["action"]["type"] == "block"));

        let dev: serde_json::Value =
            serde_json::from_str(&rules(Some(&Url::parse("http://localhost:1420").unwrap()))).unwrap();
        assert_eq!(dev[2]["trigger"]["url-filter"], "^http://localhost:1420/");
        assert_eq!(dev[3]["trigger"]["url-filter"], "^ws://localhost:1420/");
    }
}
