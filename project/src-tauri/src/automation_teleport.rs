use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

const MAX_EXE: u64 = 512 * 1024 * 1024;
const MAX_ENTRY: u64 = 64 * 1024 * 1024;
const TICKET_TTL: Duration = Duration::from_secs(15 * 60);
const EFFECT: &str = "Open Claude Code's official interactive Teleport picker under its existing provider account and configuration. The user must choose a cloud session in Claude. Selection can fetch and check out its branch, prompt to stash local changes, load cloud conversation content and continue provider work using existing permissions/credits. Studio does not preselect a cloud session, sign in, install/update a provider, register MCP/hooks, change trust, or attach Agent Access. Existing provider settings, hooks, MCP servers and authentication remain the provider's authority. Starting the picker is not proof that a session was transferred.";
fn hash(value: &Value) -> String {
    Sha256::digest(value.to_string().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.chars().any(char::is_control))
        .ok_or_else(|| format!("Invalid Teleport {key}"))
}
fn exact(input: &Value, keys: &[&str]) -> Result<(), String> {
    if input
        .as_object()
        .is_none_or(|o| o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        Err("Teleport accepts only its named project and exact plan revision; no cloud ID, command, prompt, environment or credentials".into())
    } else {
        Ok(())
    }
}
fn account() -> Result<String, String> {
    crate::automation::current_account_binding()
        .ok_or("A verified Studio account is required for Teleport".into())
}
pub(crate) fn execution_trusted(path: &str, rows: &Value) -> bool {
    let target = crate::core::real_resolve_public(path);
    let mut depth = 0;
    let mut allowed = false;
    for row in rows.as_array().into_iter().flatten() {
        let Some(root) = row["path"].as_str() else {
            continue;
        };
        let root = crate::core::real_resolve_public(root);
        if crate::core::contains_public(&root, &target) {
            let n = root.components().count();
            if n > depth {
                depth = n;
                allowed = row["level"] == "trusted";
            } else if n == depth && row["level"] != "trusted" {
                allowed = false;
            }
        }
    }
    allowed
}
fn scope(path: &str, root: &str) -> Result<(), String> {
    crate::automation::check_path(path, root)?;
    if !Path::new(path).is_dir() || !execution_trusted(path, &crate::trust::load_folders()) {
        return Err("Teleport requires an existing project folder with full saved execution trust; read-only access is insufficient".into());
    }
    Ok(())
}
pub(crate) fn provider_execution_scope(path: &str, root: &str) -> Result<(), String> {
    scope(path, root)
}
fn local(path: &Path) -> Result<PathBuf, String> {
    let canonical =
        dunce::canonicalize(path).map_err(|_| "Installed Teleport runtime is unavailable")?;
    let s = canonical.to_string_lossy();
    if !canonical.is_absolute() || s.starts_with(r"\\") || s.contains(['\0', '\r', '\n']) {
        return Err("Teleport requires an existing local Windows runtime".into());
    }
    Ok(canonical)
}
fn identity(file: &File, path: &Path, directory: bool) -> Result<Value, String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let m = file
        .metadata()
        .map_err(|_| "Cannot inspect held Teleport identity")?;
    let mut i = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut i) }
        .map_err(|_| "Cannot identify held Teleport runtime")?;
    if m.is_dir() != directory || (!directory && !m.is_file()) || i.dwFileAttributes & 0x400 != 0 {
        return Err("Teleport runtime must be ordinary local files and folders".into());
    }
    Ok(
        json!({"path":path,"fileIdentity":[i.dwVolumeSerialNumber,i.nFileIndexHigh,i.nFileIndexLow],"directory":directory,"bytes":if directory{None}else{Some(m.len())}}),
    )
}
struct Held {
    _parents: Vec<File>,
    _file: File,
    facts: Value,
    text: Option<String>,
}
fn held_file(path: &Path, max: u64, pe: bool, text: bool) -> Result<Held, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let path = local(path)?;
    let parents =
        crate::automation_browser::lock_directory(path.parent().ok_or("Missing runtime parent")?)?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(&path)
        .map_err(|_| "Teleport runtime is busy or unavailable")?;
    let mut facts = identity(&file, &path, false)?;
    let size = facts["bytes"].as_u64().ok_or("Runtime size unavailable")?;
    if size > max || (pe && size < 128) {
        return Err("Teleport runtime exceeds the supported size/type limits".into());
    }
    let mut digest = Sha256::new();
    let mut read = 0u64;
    let mut buffer = [0u8; 65536];
    let mut bytes = Vec::new();
    let mut first = true;
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| "Cannot read held Teleport runtime")?;
        if n == 0 {
            break;
        }
        if first && pe && !buffer[..n].starts_with(b"MZ") {
            return Err("Teleport requires a native Windows executable; arbitrary interpreters and wrappers are not run".into());
        }
        first = false;
        read += n as u64;
        if read > max {
            return Err("Teleport runtime exceeded its read bound".into());
        }
        digest.update(&buffer[..n]);
        if text {
            bytes.extend_from_slice(&buffer[..n]);
        }
    }
    if read != size {
        return Err("Teleport runtime changed while inspected".into());
    }
    facts["sha256"] = json!(digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>());
    let text = if text {
        Some(String::from_utf8(bytes).map_err(|_| "Installed Claude metadata must be UTF-8")?)
    } else {
        None
    };
    Ok(Held {
        _parents: parents,
        _file: file,
        facts,
        text,
    })
}
fn permission(caps: &Value, installed: &Path) -> Result<String, String> {
    if caps["cli"] != "claude"
        || caps["installed"] != true
        || ["incomplete", "partial", "pending"]
            .iter()
            .any(|k| caps[*k] == true)
    {
        return Err("Inspect installed Claude capabilities in the app first; Teleport planning does not run a provider probe".into());
    }
    if local(Path::new(field(caps, "path")?))? != local(installed)? {
        return Err("Cached Claude capabilities belong to another installed runtime; refresh them in the app".into());
    }
    let modes = caps["permissionModes"]
        .as_array()
        .ok_or("Claude has no cached normal permission mode")?;
    if modes.iter().any(|v| v == "manual") {
        Ok("manual".into())
    } else if modes.iter().any(|v| v == "default") {
        Ok("default".into())
    } else {
        Err("Claude did not advertise manual/default permission mode; inspect its installed capabilities first".into())
    }
}
pub(crate) struct InstalledClaudeRuntime {
    pub review: Value,
    pub file: String,
    pub prefix_args: Vec<String>,
    pub permission_mode: String,
    _files: Vec<Held>,
}
fn installed_runtime_with(
    installed: &Path,
    node: Option<&Path>,
    caps: &Value,
) -> Result<InstalledClaudeRuntime, String> {
    let mode = permission(caps, installed)?;
    let source = local(installed)?;
    let extension = installed
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut files = Vec::new();
    let (file, args, kind) = if matches!(extension.as_str(), "cmd" | "bat" | "ps1") {
        if !installed
            .file_stem()
            .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("claude"))
        {
            return Err("Only the standard installed Claude npm entry is supported".into());
        }
        let shim = held_file(&source, 64 * 1024, false, false)?;
        files.push(shim);
        let package = source
            .parent()
            .ok_or("Claude npm prefix unavailable")?
            .join("node_modules")
            .join("@anthropic-ai")
            .join("claude-code");
        let metadata = held_file(&package.join("package.json"), 64 * 1024, false, true)?;
        let doc: Value = serde_json::from_str(metadata.text.as_deref().unwrap())
            .map_err(|_| "Claude npm package metadata is invalid")?;
        if doc["name"] != "@anthropic-ai/claude-code"
            || !(doc["bin"]["claude"] == "cli.js" || doc["bin"] == "cli.js")
        {
            return Err("This Claude wrapper does not resolve to the standard fixed package entry; use the app's interactive launch".into());
        }
        let entry = held_file(&package.join("cli.js"), MAX_ENTRY, false, false)?;
        let entry_path = field(&entry.facts, "path")?.to_owned();
        let node = held_file(
            node.ok_or("An existing native Node runtime is required for this Claude npm package")?,
            MAX_EXE,
            true,
            false,
        )?;
        let node_path = field(&node.facts, "path")?.to_owned();
        files.extend([metadata, entry, node]);
        (node_path, vec![entry_path], "standard-node-entry")
    } else {
        let executable = held_file(&source, MAX_EXE, true, false)?;
        let p = field(&executable.facts, "path")?.to_owned();
        files.push(executable);
        (p, Vec::new(), "native")
    };
    let review = json!({"installedSource":source,"runtime":files.iter().map(|f|f.facts.clone()).collect::<Vec<_>>(),"runtimeKind":kind,
        "file":file,"prefixArgs":args,"permissionMode":mode,
        "capabilities":{"version":caps["version"].as_str().filter(|s|s.len()<=160&&!s.chars().any(char::is_control)),"advertisedTeleport":caps["teleport"].as_bool(),"normalPermissionSource":"installed cached CLI help"},
        "runtimeBoundary":"Exact executable and, for standard npm, shim/package metadata/entry bytes are pinned. Existing provider libraries, plugins, configuration, network and account behavior remain its approved normal authority."});
    Ok(InstalledClaudeRuntime {
        review,
        file,
        prefix_args: args,
        permission_mode: mode,
        _files: files,
    })
}
pub(crate) fn installed_claude_runtime() -> Result<InstalledClaudeRuntime, String> {
    let installed = crate::toolchain::locate_cli_evidence("claude")
        .ok_or("Claude Code is not installed; use normal app setup first")?;
    let caps=crate::clicaps::cached("claude","claude").ok_or("Inspect installed Claude capabilities in the app first; planning does not execute a provider")?;
    let node = if installed
        .extension()
        .and_then(|v| v.to_str())
        .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "cmd" | "bat" | "ps1"))
    {
        crate::toolchain::locate_cli_evidence("node")
    } else {
        None
    };
    installed_runtime_with(&installed, node.as_deref(), &caps)
}
struct Capture {
    review: Value,
    _runtime: InstalledClaudeRuntime,
    _roots: Vec<File>,
}
fn capture_runtime(
    path: &str,
    who: &str,
    runtime: InstalledClaudeRuntime,
) -> Result<Capture, String> {
    let cwd = local(Path::new(path))?;
    let roots = crate::automation_browser::lock_directory(&cwd)?;
    let root_identity = identity(
        roots
            .last()
            .ok_or("Teleport project identity unavailable")?,
        &cwd,
        true,
    )?;
    let mut args = runtime.prefix_args.clone();
    args.extend([
        "--teleport".into(),
        "--permission-mode".into(),
        runtime.permission_mode.clone(),
    ]);
    let mut review = json!({"provider":"claude","path":cwd,"accountBinding":who,"projectIdentity":root_identity,"installedSource":runtime.review["installedSource"],
        "runtime":runtime.review["runtime"],"runtimeKind":runtime.review["runtimeKind"],"launch":{"file":runtime.file,"args":args},"permissionMode":runtime.permission_mode,
        "capabilities":runtime.review["capabilities"],
        "selection":"interactive-provider-picker","cloudSessionSelected":false,"providerAvailabilityVerified":false,"newLocalHistory":true,"internalAccessAttached":false,"studioConfigurationChanged":false,"effect":EFFECT,
        "runtimeBoundary":runtime.review["runtimeBoundary"]});
    review["revision"] = json!(hash(&review));
    Ok(Capture {
        review,
        _runtime: runtime,
        _roots: roots,
    })
}
#[cfg(test)]
fn capture_with(
    path: &str,
    who: &str,
    installed: &Path,
    node: Option<&Path>,
    caps: &Value,
) -> Result<Capture, String> {
    capture_runtime(path, who, installed_runtime_with(installed, node, caps)?)
}
fn capture(path: &str, root: &str) -> Result<Capture, String> {
    scope(path, root)?;
    let who = account()?;
    let captured = capture_runtime(path, &who, installed_claude_runtime()?)?;
    scope(path, root)?;
    if account()? != who {
        return Err("Studio account changed while inspecting Teleport".into());
    }
    Ok(captured)
}
pub fn handles(name: &str) -> bool {
    matches!(name, "claude_teleport_plan" | "claude_teleport_open")
}
fn validate_input(name: &str, input: &Value) -> Result<(), String> {
    match name {
        "claude_teleport_plan" => exact(input, &["path"]),
        "claude_teleport_open" => {
            exact(input, &["path", "expectedRevision"])?;
            let s = field(input, "expectedRevision")?;
            if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Teleport requires its exact returned plan revision".into());
            }
            Ok(())
        }
        _ => Err("Unknown Teleport operation".into()),
    }
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    validate_input(name, input)?;
    let captured = capture(field(input, "path")?, root)?;
    if name == "claude_teleport_open" && input["expectedRevision"] != captured.review["revision"] {
        return Err(
            "Teleport runtime, account, project or capability metadata changed; read a fresh plan"
                .into(),
        );
    }
    Ok(captured.review)
}
struct Ticket {
    retained: RetainedTeleport,
}
static TICKETS: LazyLock<Mutex<HashMap<String, Ticket>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
#[derive(Clone)]
pub(crate) struct RetainedTeleport {
    capture: Arc<Capture>,
    root: String,
    history: String,
    session: String,
    created: Instant,
}
fn prune_at(tickets: &mut HashMap<String, Ticket>, at: Instant) {
    tickets.retain(|_, t| at.saturating_duration_since(t.retained.created) < TICKET_TTL);
}
pub(crate) fn prune() {
    if let Ok(mut tickets) = TICKETS.lock() {
        prune_at(&mut tickets, Instant::now());
    }
}
pub(crate) fn revoke_session(session: &str) {
    if let Ok(mut tickets) = TICKETS.lock() {
        tickets.retain(|_, t| t.retained.session != session);
    }
}
pub fn execute(
    session: &str,
    name: &str,
    input: &Value,
    root: &str,
    review: &Value,
) -> Result<Value, String> {
    validate_input(name, input)?;
    let captured = capture(field(input, "path")?, root)?;
    if captured.review != *review
        || name == "claude_teleport_open" && input["expectedRevision"] != review["revision"]
    {
        return Err("Teleport plan changed after review".into());
    }
    if name == "claude_teleport_plan" {
        return Ok(captured.review);
    }
    let id = crate::core::new_uuid();
    let history = crate::core::new_uuid();
    let value = json!({"teleportLaunch":{"id":id},"launch":review["launch"],"historyKey":history,"publicReview":review});
    if !crate::automation::native_action_active(session) {
        return Err("Teleport automation grant expired or was revoked before launch".into());
    }
    let mut tickets = TICKETS
        .lock()
        .map_err(|_| "Teleport launch state unavailable")?;
    prune_at(&mut tickets, Instant::now());
    if tickets.len() >= 16 {
        return Err("Teleport launch capacity reached; stop the access session or wait for unused ticket expiry".into());
    }
    tickets.insert(
        id,
        Ticket {
            retained: RetainedTeleport {
                capture: Arc::new(captured),
                root: root.into(),
                history,
                session: session.into(),
                created: Instant::now(),
            },
        },
    );
    drop(tickets);
    if !crate::automation::native_action_active(session) {
        revoke_session(session);
        return Err("Teleport automation grant expired or was revoked before launch".into());
    }
    Ok(value)
}
fn validate_terminal(opts: &Value, retained: &RetainedTeleport) -> Result<(), String> {
    let review = &retained.capture.review;
    if opts["launch"] != review["launch"]
        || opts["cwd"] != review["path"]
        || opts["cliId"] != "claude"
        || opts["resourceProvider"] != "claude"
        || opts["historyKey"] != retained.history
        || opts["requireExistingCwd"] != true
        || opts["autoConfirmTrust"] != false
        || opts["internalLaunchWitness"] != json!({"grant":null,"args":[]})
        || opts["env"] != json!({})
        || [
            "shellArgs",
            "extraPath",
            "resumeNativeSessionId",
            "resumeContentRevision",
            "historyArchiveId",
            "reviewedSwarm",
            "wslLaunch",
            "background",
            "logInput",
        ]
        .iter()
        .any(|k| opts.get(*k).is_some())
    {
        return Err("Teleport terminal differs from its exact approved picker recipe".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "spalestudio-teleport-fixture-{}",
                crate::core::new_uuid()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let p = self.0.join(name);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, bytes).unwrap();
            p
        }
        fn exe(&self, name: &str) -> PathBuf {
            let mut b = vec![0u8; 256];
            b[..2].copy_from_slice(b"MZ");
            self.file(name, &b)
        }
        fn project(&self) -> String {
            let p = self.0.join("project");
            std::fs::create_dir_all(&p).unwrap();
            p.to_string_lossy().into_owned()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn caps(exe: &Path) -> Value {
        json!({"cli":"claude","installed":true,"path":exe,"permissionModes":["manual","default","bypassPermissions"],"version":"fixture-only","teleport":true})
    }
    fn retained(capture: Capture, root: String) -> RetainedTeleport {
        RetainedTeleport {
            capture: Arc::new(capture),
            root,
            history: "fresh-fixture-history".into(),
            session: "fixture-grant".into(),
            created: Instant::now(),
        }
    }
    fn envelope(t: &RetainedTeleport) -> Value {
        json!({"launch":t.capture.review["launch"],"cwd":t.capture.review["path"],"cliId":"claude","resourceProvider":"claude","historyKey":t.history,"requireExistingCwd":true,"autoConfirmTrust":false,"internalLaunchWitness":{"grant":null,"args":[]},"env":{}})
    }

    #[test]
    fn automation_teleport_closed_inputs_and_normal_permissions() {
        let f = Fixture::new();
        let exe = f.exe("native/claude.exe");
        let c = caps(&exe);
        assert_eq!(permission(&c, &exe).unwrap(), "manual");
        let mut default = c.clone();
        default["permissionModes"] = json!(["default"]);
        assert_eq!(permission(&default, &exe).unwrap(), "default");
        for modes in [json!(["bypassPermissions"]), json!([]), Value::Null] {
            let mut bad = c.clone();
            bad["permissionModes"] = modes;
            assert!(permission(&bad, &exe).is_err());
        }
        for flag in ["pending", "partial", "incomplete"] {
            let mut bad = c.clone();
            bad[flag] = json!(true);
            assert!(permission(&bad, &exe).is_err());
        }
        assert!(validate_input(
            "claude_teleport_open",
            &json!({"path":"fixture","expectedRevision":"a".repeat(64)})
        )
        .is_ok());
        for key in [
            "cloudId",
            "prompt",
            "command",
            "env",
            "permissionMode",
            "autoApprove",
        ] {
            let mut bad = json!({"path":"fixture","expectedRevision":"a".repeat(64)});
            bad[key] = json!("extra");
            assert!(validate_input("claude_teleport_open", &bad).is_err());
        }
        assert!(validate_input(
            "claude_teleport_open",
            &json!({"path":"fixture","expectedRevision":"stale"})
        )
        .is_err());
        assert!(validate_input(
            "claude_teleport_plan",
            &json!({"path":"fixture","cloudId":"x"})
        )
        .is_err());
    }
    #[test]
    fn automation_teleport_native_runtime_pins_exact_bytes_and_project() {
        let f = Fixture::new();
        let exe = f.exe("native/claude.exe");
        let path = f.project();
        let c = caps(&exe);
        let captured = capture_with(&path, "synthetic-account", &exe, None, &c).unwrap();
        assert_eq!(
            captured.review["launch"]["args"],
            json!(["--teleport", "--permission-mode", "manual"])
        );
        assert_eq!(captured.review["cloudSessionSelected"], false);
        assert_eq!(captured.review["providerAvailabilityVerified"], false);
        assert!(std::fs::write(&exe, b"replaced").is_err());
        assert!(std::fs::rename(Path::new(&path), f.0.join("moved-project")).is_err());
        let prior = captured.review["revision"].clone();
        drop(captured);
        let mut bytes = std::fs::read(&exe).unwrap();
        bytes[200] = 1;
        std::fs::write(&exe, bytes).unwrap();
        let changed = capture_with(&path, "synthetic-account", &exe, None, &c).unwrap();
        assert_ne!(changed.review["revision"], prior);
        drop(changed);
        let account_changed = capture_with(&path, "different-account", &exe, None, &c).unwrap();
        assert_ne!(account_changed.review["revision"], prior);
    }
    #[test]
    fn automation_teleport_npm_resolves_only_fixed_entry_without_shell() {
        let f = Fixture::new();
        let shim = f.file(
            "npm/claude.cmd",
            b"@echo a fixture shim which is never executed",
        );
        let node = f.exe("node/node.exe");
        let package = f.file(
            "npm/node_modules/@anthropic-ai/claude-code/package.json",
            br#"{"name":"@anthropic-ai/claude-code","bin":{"claude":"cli.js"}}"#,
        );
        let entry = f.file(
            "npm/node_modules/@anthropic-ai/claude-code/cli.js",
            b"// fixture only; never executed",
        );
        let path = f.project();
        let c = caps(&shim);
        let capture = capture_with(&path, "fixture", &shim, Some(&node), &c).unwrap();
        let args = &capture.review["launch"]["args"];
        assert_eq!(
            capture.review["launch"]["file"],
            json!(dunce::canonicalize(&node).unwrap())
        );
        assert_eq!(args[0], json!(dunce::canonicalize(&entry).unwrap()));
        assert_eq!(args.as_array().unwrap().len(), 4);
        assert_eq!(args[1], "--teleport");
        assert_eq!(capture.review["runtimeKind"], "standard-node-entry");
        assert!(std::fs::write(&entry, b"different").is_err());
        assert!(std::fs::write(&package, b"different").is_err());
        drop(capture);
        std::fs::write(
            &package,
            br#"{"name":"@anthropic-ai/claude-code","bin":{"claude":"../../other.js"}}"#,
        )
        .unwrap();
        assert!(capture_with(&path, "fixture", &shim, Some(&node), &c).is_err());
        let script = f.file("untrusted/claude.exe", b"not a native PE");
        assert!(capture_with(&path, "fixture", &script, None, &caps(&script)).is_err());
    }
    #[test]
    fn automation_teleport_terminal_cannot_expand_approved_authority() {
        let f = Fixture::new();
        let exe = f.exe("claude.exe");
        let path = f.project();
        let t = retained(
            capture_with(&path, "fixture", &exe, None, &caps(&exe)).unwrap(),
            path,
        );
        let opts = envelope(&t);
        assert!(validate_terminal(&opts, &t).is_ok());
        for (key, value) in [
            ("cwd", json!("elsewhere")),
            ("historyKey", json!("other-history")),
            ("cliId", json!("codex")),
            ("env", json!({"NODE_OPTIONS":"--require other.js"})),
            ("autoConfirmTrust", json!(true)),
            ("internalLaunchWitness", json!({"grant":"other","args":[]})),
        ] {
            let mut bad = opts.clone();
            bad[key] = value;
            assert!(validate_terminal(&bad, &t).is_err(), "{key}");
        }
        let mut bad = opts.clone();
        bad["launch"]["args"] = json!(["--dangerously-skip-permissions"]);
        assert!(validate_terminal(&bad, &t).is_err());
        for key in [
            "shellArgs",
            "extraPath",
            "resumeNativeSessionId",
            "resumeContentRevision",
            "historyArchiveId",
            "reviewedSwarm",
            "wslLaunch",
            "background",
            "logInput",
        ] {
            let mut bad = opts.clone();
            bad[key] = Value::Null;
            assert!(validate_terminal(&bad, &t).is_err(), "{key}");
        }
    }
    #[test]
    fn automation_teleport_expiry_releases_unused_runtime_guards() {
        let f = Fixture::new();
        let exe = f.exe("claude.exe");
        let path = f.project();
        let t = retained(
            capture_with(&path, "fixture", &exe, None, &caps(&exe)).unwrap(),
            path,
        );
        let at = t.created;
        let mut tickets = HashMap::new();
        tickets.insert("fixture".into(), Ticket { retained: t });
        prune_at(&mut tickets, at + TICKET_TTL - Duration::from_millis(1));
        assert_eq!(tickets.len(), 1);
        assert!(std::fs::write(&exe, b"blocked").is_err());
        prune_at(&mut tickets, at + TICKET_TTL);
        assert!(tickets.is_empty());
        assert!(std::fs::write(&exe, b"released").is_ok());
    }
    #[test]
    fn automation_teleport_most_specific_read_only_folder_denies_execution() {
        let f = Fixture::new();
        let root = f.project();
        let child = Path::new(&root).join("child");
        std::fs::create_dir_all(&child).unwrap();
        let path = child.to_string_lossy();
        assert!(execution_trusted(
            &path,
            &json!([{"path":root,"level":"trusted"}])
        ));
        let rows = json!([{"path":root,"level":"trusted"},{"path":child,"level":"readonly"}]);
        assert!(!execution_trusted(&path, &rows));
        assert!(!execution_trusted(
            &path,
            &json!([{"path":child,"level":"trusted"},{"path":child,"level":"readonly"}])
        ));
    }
    #[test]
    fn automation_teleport_ticket_attaches_once_only_to_exact_history() {
        let f = Fixture::new();
        let exe = f.exe("claude.exe");
        let path = f.project();
        let t = retained(
            capture_with(&path, "fixture", &exe, None, &caps(&exe)).unwrap(),
            path,
        );
        let at = t.created;
        let mut opts = envelope(&t);
        opts["teleportLaunch"] = json!({"id":"fixture"});
        let mut tickets = HashMap::new();
        tickets.insert("fixture".into(), Ticket { retained: t });
        let mut changed = opts.clone();
        changed["historyKey"] = json!("other-history");
        assert!(take_terminal(&changed, &mut tickets, at).is_err());
        assert_eq!(tickets.len(), 1);
        let held = take_terminal(&opts, &mut tickets, at).unwrap();
        assert_eq!(held.history, "fresh-fixture-history");
        assert!(take_terminal(&opts, &mut tickets, at).is_err());
        assert!(std::fs::write(&exe, b"still pinned").is_err());
        drop(held);
        assert!(std::fs::write(&exe, b"released").is_ok());
    }
    #[test]
    fn automation_teleport_environment_does_not_inherit_control_or_credentials() {
        for key in [
            "PATH",
            "Path",
            "SystemRoot",
            "HOME",
            "USERPROFILE",
            "APPDATA",
            "TEMP",
        ] {
            assert!(environment_key(key));
        }
        for key in [
            "NODE_OPTIONS",
            "NODE_PATH",
            "CLAUDE_CONFIG_DIR",
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "OPENAI_API_KEY",
            "SPALESTUDIO_AUTOMATION_TOKEN",
            "SPALESTUDIO_AUTOMATION_PIPE",
            "SPALE_AGENT_TOKEN",
            "WSLENV",
            "HTTP_PROXY",
            "HTTPS_PROXY",
        ] {
            assert!(!environment_key(key), "{key}");
        }
    }
}
fn take_terminal(
    opts: &Value,
    tickets: &mut HashMap<String, Ticket>,
    at: Instant,
) -> Result<RetainedTeleport, String> {
    exact(&opts["teleportLaunch"], &["id"])?;
    let id = field(&opts["teleportLaunch"], "id")?;
    prune_at(tickets, at);
    let t = tickets.get(id).ok_or(
        "Teleport launch ticket expired or was already attached; request a new reviewed action",
    )?;
    validate_terminal(opts, &t.retained)?;
    let retained = t.retained.clone();
    tickets.remove(id);
    Ok(retained)
}
pub(crate) fn retain_terminal(opts: &Value) -> Result<RetainedTeleport, String> {
    let retained = {
        let mut tickets = TICKETS
            .lock()
            .map_err(|_| "Teleport launch state unavailable")?;
        take_terminal(opts, &mut tickets, Instant::now())?
    };
    retained.validate_start()?;
    Ok(retained)
}
fn environment_key(k: &str) -> bool {
    matches!(
        k.to_ascii_uppercase().as_str(),
        "SYSTEMROOT"
            | "WINDIR"
            | "USERPROFILE"
            | "HOME"
            | "APPDATA"
            | "LOCALAPPDATA"
            | "PROGRAMDATA"
            | "PROGRAMFILES"
            | "PROGRAMFILES(X86)"
            | "TEMP"
            | "TMP"
            | "COMSPEC"
            | "PATH"
            | "PATHEXT"
            | "TERM"
            | "COLORTERM"
    )
}
pub(crate) fn provider_environment() -> Vec<(String, String)> {
    crate::term::fresh_env()
        .into_iter()
        .filter(|(k, _)| environment_key(k))
        .collect()
}
impl RetainedTeleport {
    pub fn validate_start(&self) -> Result<(), String> {
        if self.created.elapsed() >= TICKET_TTL
            || !crate::automation::native_action_active(&self.session)
        {
            return Err(
                "Teleport automation grant expired or was revoked before provider start".into(),
            );
        }
        if account()?.as_str() != field(&self.capture.review, "accountBinding")? {
            return Err("Teleport account changed before provider start".into());
        }
        scope(field(&self.capture.review, "path")?, &self.root)
    }
    pub fn environment(&self) -> Vec<(String, String)> {
        provider_environment()
    }
}
