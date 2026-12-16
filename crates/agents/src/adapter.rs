//! The official ACP adapters: `@agentclientprotocol/claude-agent-acp` runs Claude Code, and
//! `@agentclientprotocol/codex-acp` runs OpenAI Codex (it bundles the `codex` CLI), Google's
//! `@google/gemini-cli` speaks ACP itself with `--acp`, and xAI's Grok Build (`grok`) with
//! `agent stdio`. Goni installs pinned copies into its own data folder with npm, so it never
//! depends on what else is installed globally.
//!
//! Grok is a native program: npm ships each platform's build in its own package, compressed.
//! Goni installs the one for this Mac without its install script (which writes to `~/.grok`),
//! checks npm's integrity hash against the one pinned here, and unpacks the program with Node.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use goni_core::Provider;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::env;

/// One provider's adapter package.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Adapter {
    /// Shown to me, e.g. "Claude".
    pub name: &'static str,
    pub package: &'static str,
    pub version: &'static str,
    /// Folder under the runtime folder.
    dir: &'static str,
    /// Entry script, relative to that folder.
    entry: &'static str,
    /// Arguments after the entry script.
    args: &'static [&'static str],
    /// For a native program (Grok): its per-platform packages. `entry` is then the program.
    native: Option<&'static Native>,
}

/// A native program shipped as one npm package per platform, each holding the program
/// brotli-compressed.
#[derive(Debug, PartialEq, Eq)]
struct Native {
    /// (`std::env::consts::ARCH`, package, npm integrity hash), macOS only.
    packages: &'static [(&'static str, &'static str, &'static str)],
    /// The compressed program inside the package.
    compressed: &'static str,
}

pub const CLAUDE: Adapter = Adapter {
    name: "Claude",
    package: "@agentclientprotocol/claude-agent-acp",
    version: "0.115.1",
    dir: "claude-agent-acp",
    entry: "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
    args: &[],
    native: None,
};

pub const CODEX: Adapter = Adapter {
    name: "ChatGPT",
    package: "@agentclientprotocol/codex-acp",
    version: "2.13.0",
    dir: "codex-acp",
    entry: "node_modules/@agentclientprotocol/codex-acp/dist/index.js",
    args: &[],
    native: None,
};

pub const GEMINI: Adapter = Adapter {
    name: "Gemini",
    package: "@google/gemini-cli",
    version: "0.73.0",
    dir: "gemini-cli",
    entry: "node_modules/@google/gemini-cli/bundle/gemini.js",
    args: &["--acp"],
    native: None,
};

pub const GROK: Adapter = Adapter {
    name: "Grok",
    package: "@xai-official/grok",
    version: GROK_VERSION,
    dir: "grok",
    // Named by version, so a new pin unpacks a new program instead of keeping the old one.
    entry: "grok-1.0.114",
    // `--no-leader`: never share a process with the person's own Grok.
    args: &["agent", "--no-leader", "stdio"],
    native: Some(&GROK_NATIVE),
};

const GROK_VERSION: &str = "1.0.114";

static GROK_NATIVE: Native = Native {
    packages: &[
        (
            "aarch64",
            "@xai-official/grok-darwin-arm64",
            "sha512-Do1YwQa56y8cvhxSt0oDweOPeHPLeW48FMbiOew8CjiDlqsITWU1fzQL0Dc0wKX8zy4g3zUp+epcjD4puSbByQ==",
        ),
        (
            "x86_64",
            "@xai-official/grok-darwin-x64",
            "sha512-0R426errHf5Mv2lVa5VPIGB/UAvvt8fS8cgKRpy/5Y+yTok0GjBXYEszLiRLPp29rsPhbLOqctuZNR2pL7aU3A==",
        ),
    ],
    compressed: "bin/grok.br",
};

/// Unpacks a brotli file: `node -e UNPACK <from> <to>`. Writes beside the target, then renames.
const UNPACK: &str = "const z=require('zlib'),f=require('fs'),[from,to]=process.argv.slice(1);\
const tmp=to+'.part';f.writeFileSync(tmp,z.brotliDecompressSync(f.readFileSync(from)),{mode:0o755});\
f.renameSync(tmp,to);";

/// The `codex` CLI that the Codex adapter bundles, relative to its folder.
const CODEX_CLI: &str = "node_modules/@openai/codex/bin/codex.js";

/// The adapters need Node 22 or newer.
pub const MIN_NODE_MAJOR: u32 = 22;

pub fn for_provider(provider: Provider) -> &'static Adapter {
    match provider {
        Provider::Claude => &CLAUDE,
        Provider::Codex => &CODEX,
        Provider::Gemini => &GEMINI,
        Provider::Grok => &GROK,
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AdapterError {
    #[error("Node.js {MIN_NODE_MAJOR} or newer is needed to run agents. Install it from https://nodejs.org")]
    MissingNode,
    #[error("Node.js {found} is too old; agents need {MIN_NODE_MAJOR} or newer.")]
    OldNode { found: String },
    #[error("npm could not install the {name} adapter: {detail}")]
    Install { name: &'static str, detail: String },
    #[error("{name} is not available for this Mac ({arch}).")]
    Unsupported { name: &'static str, arch: &'static str },
    #[error("The {name} package npm installed is not the one Goni expects (its integrity hash differs).")]
    Integrity { name: &'static str },
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl Adapter {
    /// `<runtime_dir>/<adapter folder>`, where Goni keeps its copy.
    pub fn install_dir(&self, runtime_dir: &Path) -> PathBuf {
        runtime_dir.join(self.dir)
    }

    /// The adapter's entry script in Goni's copy, if installed.
    pub fn installed_entry(&self, runtime_dir: &Path) -> Option<PathBuf> {
        let entry = self.install_dir(runtime_dir).join(self.entry);
        entry.is_file().then_some(entry)
    }

    /// How to start the adapter: `node <entry> <args>`, or `<program> <args>` for a native one.
    pub fn command(&self, runtime_dir: &Path) -> Option<(PathBuf, Vec<String>)> {
        let entry = self.installed_entry(runtime_dir)?;
        if self.native.is_some() {
            return Some((entry, self.args.iter().map(|a| (*a).to_owned()).collect()));
        }
        let node = env::find_program("node")?;
        let mut args = vec![entry.to_string_lossy().into_owned()];
        args.extend(self.args.iter().map(|a| (*a).to_owned()));
        Some((node, args))
    }
}

/// How to run the `codex` CLI bundled with Goni's Codex adapter: `node <codex.js>`.
pub fn codex_cli(runtime_dir: &Path) -> Option<(PathBuf, Vec<String>)> {
    let script = CODEX.install_dir(runtime_dir).join(CODEX_CLI);
    if !script.is_file() {
        return None;
    }
    let node = env::find_program("node")?;
    Some((node, vec![script.to_string_lossy().into_owned()]))
}

/// `node --version`, checked against [`MIN_NODE_MAJOR`].
pub async fn check_node() -> Result<(), AdapterError> {
    let node = env::find_program("node").ok_or(AdapterError::MissingNode)?;
    let output = Command::new(node).arg("--version").env("PATH", env::search_path()).output().await?;
    let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let major = version.trim_start_matches('v').split('.').next().and_then(|m| m.parse::<u32>().ok());
    match major {
        Some(major) if major >= MIN_NODE_MAJOR => Ok(()),
        _ => Err(AdapterError::OldNode { found: version }),
    }
}

/// Installs (or updates to) the pinned adapter version, reporting npm's output line by line.
pub async fn install(
    adapter: &Adapter,
    runtime_dir: &Path,
    on_line: impl Fn(String) + Send + Sync + 'static,
) -> Result<(), AdapterError> {
    check_node().await?;
    let npm = env::find_program("npm").ok_or(AdapterError::MissingNode)?;
    let dir = adapter.install_dir(runtime_dir);
    tokio::fs::create_dir_all(&dir).await?;
    // A package.json keeps npm from walking up to an unrelated project.
    let manifest = dir.join("package.json");
    if !manifest.exists() {
        tokio::fs::write(&manifest, "{\"name\":\"goni-runtime\",\"private\":true}\n").await?;
    }
    let platform = match adapter.native {
        Some(native) => Some(
            native
                .for_this_mac()
                .ok_or(AdapterError::Unsupported { name: adapter.name, arch: std::env::consts::ARCH })?,
        ),
        None => None,
    };
    let mut args: Vec<String> =
        ["install", "--no-audit", "--no-fund", "--omit=dev", "--save-exact"].map(str::to_owned).into();
    match platform {
        Some((_, package, _)) => {
            // This Mac's build even when Node itself runs as the other architecture (`--force`
            // lets npm install a package for a CPU other than Node's), without its install script.
            args.extend(
                ["--ignore-scripts", "--force", "--os=darwin", &format!("--cpu={}", npm_cpu())].map(str::to_owned),
            );
            args.push(format!("{package}@{}", adapter.version));
        }
        None => args.push(format!("{}@{}", adapter.package, adapter.version)),
    }
    let mut child = Command::new(npm)
        .args(&args)
        .current_dir(&dir)
        .env("PATH", env::search_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let on_line = std::sync::Arc::new(on_line);
    let mut tasks = Vec::new();
    let streams: Vec<Box<dyn tokio::io::AsyncRead + Send + Unpin>> = [
        child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
        child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
    ]
    .into_iter()
    .flatten()
    .collect();
    let last_line = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    for stream in streams {
        let on_line = std::sync::Arc::clone(&on_line);
        let last_line = std::sync::Arc::clone(&last_line);
        tasks.push(tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    if let Ok(mut last) = last_line.lock() {
                        last.clone_from(&line);
                    }
                    on_line(line);
                }
            }
        }));
    }
    let status = child.wait().await?;
    for task in tasks {
        let _ = task.await;
    }
    if status.success()
        && let (Some(native), Some((_, package, integrity))) = (adapter.native, platform)
    {
        return unpack(adapter, native, package, integrity, &dir).await;
    }
    if status.success() && adapter.installed_entry(runtime_dir).is_some() {
        Ok(())
    } else {
        let last = last_line.lock().map(|l| l.clone()).unwrap_or_default();
        let detail = if last.is_empty() { format!("npm exited with {status}") } else { last };
        Err(AdapterError::Install { name: adapter.name, detail })
    }
}

impl Native {
    /// This Mac's package: (architecture, package, integrity).
    fn for_this_mac(&self) -> Option<(&'static str, &'static str, &'static str)> {
        let arch = std::env::consts::ARCH;
        self.packages.iter().copied().find(|(a, _, _)| *a == arch && cfg!(target_os = "macos"))
    }
}

/// npm's name for this Mac's CPU.
fn npm_cpu() -> &'static str {
    if std::env::consts::ARCH == "aarch64" { "arm64" } else { "x64" }
}

/// Checks the installed package's integrity hash against the pinned one, then unpacks the program.
async fn unpack(
    adapter: &Adapter,
    native: &Native,
    package: &str,
    integrity: &str,
    dir: &Path,
) -> Result<(), AdapterError> {
    let lock = tokio::fs::read_to_string(dir.join("package-lock.json")).await?;
    if locked_integrity(&lock, package).as_deref() != Some(integrity) {
        return Err(AdapterError::Integrity { name: adapter.name });
    }
    let from = dir.join("node_modules").join(package).join(native.compressed);
    let to = dir.join(adapter.entry);
    let node = env::find_program("node").ok_or(AdapterError::MissingNode)?;
    let output = Command::new(node)
        .arg("-e")
        .arg(UNPACK)
        .arg(&from)
        .arg(&to)
        .env("PATH", env::search_path())
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await?;
    if output.status.success() && to.is_file() {
        Ok(())
    } else {
        let detail = String::from_utf8_lossy(&output.stderr).lines().last().unwrap_or("unpacking failed").to_owned();
        Err(AdapterError::Install { name: adapter.name, detail })
    }
}

/// The integrity hash `package-lock.json` records for an installed package.
fn locked_integrity(lock: &str, package: &str) -> Option<String> {
    let lock: serde_json::Value = serde_json::from_str(lock).ok()?;
    lock.get("packages")?.get(format!("node_modules/{package}"))?.get("integrity")?.as_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gemini_cli_runs_in_acp_mode() {
        let dir = std::env::temp_dir().join(format!("goni-adapter-{}", std::process::id()));
        let entry = GEMINI.install_dir(&dir).join(GEMINI.entry);
        std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
        std::fs::write(&entry, "").unwrap();
        if let Some((_, args)) = GEMINI.command(&dir) {
            assert_eq!(args, [entry.to_string_lossy().into_owned(), "--acp".to_owned()]);
        }
        assert_eq!(for_provider(Provider::Gemini).package, "@google/gemini-cli");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grok_runs_its_own_program() {
        let dir = std::env::temp_dir().join(format!("goni-adapter-grok-{}", std::process::id()));
        let program = GROK.install_dir(&dir).join(GROK.entry);
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, "").unwrap();
        let (run, args) = GROK.command(&dir).unwrap();
        assert_eq!(run, program);
        assert_eq!(args, ["agent", "--no-leader", "stdio"]);
        assert!(GROK.entry.ends_with(GROK_VERSION));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_the_locked_integrity() {
        let lock = r#"{"packages":{"node_modules/@xai-official/grok-darwin-arm64":{"integrity":"sha512-abc"}}}"#;
        assert_eq!(locked_integrity(lock, "@xai-official/grok-darwin-arm64").as_deref(), Some("sha512-abc"));
        assert_eq!(locked_integrity(lock, "@xai-official/grok-darwin-x64"), None);
        assert_eq!(locked_integrity("not json", "x"), None);
    }

    #[test]
    fn this_mac_has_a_grok_package() {
        if cfg!(target_os = "macos") {
            let (_, package, integrity) = GROK_NATIVE.for_this_mac().unwrap();
            assert!(package.starts_with("@xai-official/grok-darwin-"));
            assert!(integrity.starts_with("sha512-"));
        }
    }
}
