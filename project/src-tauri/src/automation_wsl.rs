use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::Read,
    path::Path,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

const TTL: Duration = Duration::from_secs(15 * 60);
#[derive(Clone)]
struct Plan {
    account: String,
    at: Instant,
    value: Value,
}
static PLANS: LazyLock<Mutex<HashMap<String, Plan>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.chars().any(char::is_control))
        .ok_or_else(|| format!("Invalid WSL {key}"))
}
fn hash(v: &Value) -> String {
    Sha256::digest(v.to_string().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn account() -> Result<String, String> {
    crate::automation::current_account_binding()
        .ok_or("A verified account is required for WSL planning".into())
}
fn provider(v: &Value) -> Result<&str, String> {
    let p = text(v, "provider")?;
    if !matches!(p, "claude" | "codex" | "opencode") {
        return Err("WSL supports the named Claude, Codex and OpenCode providers".into());
    }
    Ok(p)
}
fn distro(v: &Value) -> Result<&str, String> {
    let d = text(v, "distro")?;
    if d.len() > 128 || d.starts_with('-') || d.contains(['/', '\\', ':']) {
        return Err("Choose one exact registered WSL distro".into());
    }
    Ok(d)
}
fn windows_root(path: &str) -> bool {
    path.len() > 3
        && path.as_bytes()[0].is_ascii_alphabetic()
        && path.as_bytes()[1] == b':'
        && matches!(path.as_bytes()[2], b'/' | b'\\')
        && !path.contains(['\0', '\r', '\n'])
}
fn linux_path(path: &str) -> bool {
    path.starts_with('/')
        && path.len() <= 4096
        && !path.contains(['\0', '\r', '\n', ':'])
        && !path.split('/').any(|s| matches!(s, "." | ".."))
}
fn sha(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn execution_trusted(path: &str, rows: &Value) -> bool {
    let target = crate::core::real_resolve_public(path);
    let mut best = 0;
    let mut trusted = false;
    for row in rows.as_array().into_iter().flatten() {
        let Some(root) = row["path"].as_str() else {
            continue;
        };
        let root = crate::core::real_resolve_public(root);
        if crate::core::contains_public(&root, &target) {
            let depth = root.components().count();
            if depth > best {
                best = depth;
                trusted = row["level"] == "trusted";
            } else if depth == best && row["level"] != "trusted" {
                trusted = false;
            }
        }
    }
    trusted
}
fn require_execution_root(path: &str) -> Result<(), String> {
    crate::automation::check_path(path, path)?;
    if !execution_trusted(path, &crate::trust::load_folders()) {
        return Err("The WSL project folder is read-only or lacks execution trust; change it explicitly in the app before planning or starting a provider".into());
    }
    Ok(())
}

#[cfg(windows)]
fn installed_distro(name: &str) -> Result<Value, String> {
    use windows::{
        core::{HSTRING, PWSTR},
        Win32::{Foundation::ERROR_SUCCESS, System::Registry::*},
    };
    let mut root = HKEY::default();
    if unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(r"Software\Microsoft\Windows\CurrentVersion\Lxss"),
            None,
            KEY_READ,
            &mut root,
        )
    } != ERROR_SUCCESS
    {
        return Err("No registered WSL distro is available".into());
    }
    let read = |key: HKEY, name: &str| -> Option<String> {
        let mut kind = REG_VALUE_TYPE::default();
        let mut n = 4096u32;
        let mut b = vec![0u8; 4096];
        if unsafe {
            RegQueryValueExW(
                key,
                &HSTRING::from(name),
                None,
                Some(&mut kind),
                Some(b.as_mut_ptr()),
                Some(&mut n),
            )
        } != ERROR_SUCCESS
            || n > 4096
        {
            return None;
        }
        let w = b[..n as usize]
            .chunks_exact(2)
            .map(|p| u16::from_le_bytes([p[0], p[1]]))
            .take_while(|c| *c != 0)
            .collect::<Vec<_>>();
        Some(String::from_utf16_lossy(&w))
    };
    let mut found = None;
    for index in 0..128 {
        let mut b = [0u16; 256];
        let mut n = b.len() as u32;
        if unsafe {
            RegEnumKeyExW(
                root,
                index,
                Some(PWSTR(b.as_mut_ptr())),
                &mut n,
                None,
                None,
                None,
                None,
            )
        } != ERROR_SUCCESS
        {
            break;
        }
        let id = String::from_utf16_lossy(&b[..n as usize]);
        let mut key = HKEY::default();
        if unsafe { RegOpenKeyExW(root, &HSTRING::from(&id), None, KEY_READ, &mut key) }
            != ERROR_SUCCESS
        {
            continue;
        }
        let number = |name: &str| -> Option<u32> {
            let mut kind = REG_VALUE_TYPE::default();
            let mut n = 4u32;
            let mut b = [0u8; 4];
            if unsafe {
                RegQueryValueExW(
                    key,
                    &HSTRING::from(name),
                    None,
                    Some(&mut kind),
                    Some(b.as_mut_ptr()),
                    Some(&mut n),
                )
            } != ERROR_SUCCESS
                || kind != REG_DWORD
                || n != 4
            {
                None
            } else {
                Some(u32::from_le_bytes(b))
            }
        };
        if read(key, "DistributionName").as_deref() == Some(name) {
            found = Some(
                json!({"id":id,"name":name,"baseIdentity":hash(&json!(read(key,"BasePath"))),"defaultUid":number("DefaultUid"),"version":number("Version")}),
            );
        }
        unsafe {
            let _ = RegCloseKey(key);
        }
    }
    unsafe {
        let _ = RegCloseKey(root);
    }
    found.ok_or("The exact reviewed distro is no longer registered".into())
}
#[cfg(not(windows))]
fn installed_distro(_: &str) -> Result<Value, String> {
    Err("WSL provider launches require Windows".into())
}
#[cfg(windows)]
fn wsl_exe() -> Result<String, String> {
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut b = [0u16; 32768];
    let n = unsafe { GetSystemDirectoryW(Some(&mut b)) } as usize;
    if n == 0 || n >= b.len() {
        return Err("Windows system directory is unavailable".into());
    }
    let path = std::path::PathBuf::from(String::from_utf16_lossy(&b[..n])).join("wsl.exe");
    if !path.is_file() {
        return Err(
            "WSL is not installed; install it through the existing app/Windows workflow".into(),
        );
    }
    Ok(path.to_string_lossy().into_owned())
}
#[cfg(not(windows))]
fn wsl_exe() -> Result<String, String> {
    Err("WSL provider launches require Windows".into())
}

const PROBE: &str = r#"set -eu
PATH=/usr/local/bin:/usr/bin:/bin; export PATH
unset ENV BASH_ENV CDPATH
case "$HOME" in /*) ;; *) exit 71;; esac
case "$HOME" in *:*) exit 71;; esac
search="$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"
cli=$(PATH="$search" command -v "$1") || exit 72
cli=$(/usr/bin/readlink -f -- "$cli")
test -f "$cli" && test -x "$cli" || exit 72
test "$(/usr/bin/stat -c %s -- "$cli")" -le 268435456 || exit 73
digest=$(/usr/bin/sha256sum -- "$cli"); digest=${digest%% *}
node=$(command -v node || true)
nodehash=-
if test -n "$node"; then node=$(/usr/bin/readlink -f -- "$node"); test -f "$node" && test -x "$node" || exit 74; test "$(/usr/bin/stat -c %s -- "$node")" -le 268435456 || exit 74; nodehash=$(/usr/bin/sha256sum -- "$node"); nodehash=${nodehash%% *}; else node=-; fi
here=$(pwd -P)
back=$(/usr/bin/wslpath -w "$here")
uid=$(/usr/bin/id -u)
test "$uid" != 0 || exit 75
help=$(PATH="$search" /usr/bin/timeout --kill-after=1 6 "$cli" --help 2>/dev/null | /usr/bin/head -c 65537)
printf 'SPALE_WSL_V1\000%s\000%s\000%s\000%s\000%s\000%s\000%s\000%s\000%s\000' "$here" "$back" "$cli" "$digest" "$node" "$nodehash" "$uid" "$HOME" "$help"
"#;

fn parse_probe(bytes: &[u8], input: &Value) -> Result<Value, String> {
    if bytes.len() > 96 * 1024 {
        return Err("WSL inspection exceeded its response limit".into());
    }
    let fields = bytes
        .split(|b| *b == 0)
        .map(|b| std::str::from_utf8(b).map_err(|_| "WSL inspection returned non-UTF8 data"))
        .collect::<Result<Vec<_>, _>>()?;
    if fields.len() != 11 || fields[0] != "SPALE_WSL_V1" || !fields[10].is_empty() {
        return Err("WSL inspection protocol failed; no launch was created".into());
    }
    let (cwd, back, cli, digest, node, nodehash, uid, home, help) = (
        fields[1], fields[2], fields[3], fields[4], fields[5], fields[6], fields[7], fields[8],
        fields[9],
    );
    if !linux_path(cwd)
        || !linux_path(cli)
        || !linux_path(home)
        || !sha(digest)
        || uid.parse::<u32>().ok().is_none_or(|n| n == 0)
        || help.len() > 65536
    {
        return Err(
            "WSL inspection did not establish a bounded normal-user provider identity".into(),
        );
    }
    if crate::core::real_resolve_public(back)
        != crate::core::real_resolve_public(text(input, "path")?)
    {
        return Err(
            "The distro working directory does not map back to the approved Windows folder".into(),
        );
    }
    if (node == "-" && nodehash != "-") || (node != "-" && (!linux_path(node) || !sha(nodehash))) {
        return Err("WSL Node identity is invalid".into());
    }
    let p = provider(input)?;
    let mode=match p{
        "claude" if help.contains("--permission-mode")&&help.contains("manual")=>"manual",
        "claude" if help.contains("--permission-mode")&&help.contains("default")=>"default",
        "codex" if help.contains("--ask-for-approval")&&help.contains("--sandbox")&&help.contains("on-request")&&help.contains("workspace-write")=>"on-request",
        "opencode" if help.contains("--prompt")=>"ask",
        _=>return Err("This installed Linux provider did not advertise the supported normal permission profile".into())};
    Ok(
        json!({"provider":p,"distro":input["distro"],"path":input["path"],"linuxPath":cwd,"providerPath":cli,"providerHash":digest,
        "nodePath":if node=="-"{Value::Null}else{json!(node)},"nodeHash":if node=="-"{Value::Null}else{json!(nodehash)},"userId":uid,"home":home,"permissionMode":mode,
        "modelFlag":help.contains("--model"),"effortFlag":p=="codex"&&help.contains("--config")||p=="claude"&&help.contains("--effort"),
        "helpRevision":hash(&json!(help)),"permissions":"Normal provider approval. No installation, elevation, trust, hooks, MCP registration or credential configuration. Linux processes/history are not verified by the Windows resident-input bridge."}),
    )
}
fn native_env() -> Vec<(String, String)> {
    crate::term::fresh_env()
        .into_iter()
        .filter(|(k, _)| {
            matches!(
                k.to_ascii_uppercase().as_str(),
                "SYSTEMROOT"
                    | "WINDIR"
                    | "USERPROFILE"
                    | "LOCALAPPDATA"
                    | "APPDATA"
                    | "TEMP"
                    | "TMP"
                    | "COMSPEC"
                    | "TERM"
                    | "COLORTERM"
            )
        })
        .collect()
}
fn run_probe(exe: &str, input: &Value) -> Result<Value, String> {
    crate::resource::check_light_spawn()?;
    let begun = Instant::now();
    let mut command = std::process::Command::new(exe);
    command.args([
        "--distribution",
        distro(input)?,
        "--cd",
        text(input, "path")?,
        "--exec",
        "/usr/bin/timeout",
        "--kill-after=1",
        "12",
        "/bin/sh",
        "-c",
        PROBE,
        "spale-wsl-inspect",
        provider(input)?,
    ]);
    command
        .env_clear()
        .envs(native_env())
        .env("WSLENV", "")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|_| "WSL inspection could not start")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("WSL inspection output is unavailable")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout
            .take(96 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes);
        let _ = tx.send(result);
    });
    let bytes = match rx.recv_timeout(Duration::from_secs(15)) {
        Ok(Ok(v)) => v,
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            return Err("WSL inspection timed out or could not be read; its bounded Linux probe terminates independently".into());
        }
    };
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|_| "WSL inspection status is unavailable")?
        {
            break status;
        }
        if begun.elapsed() > Duration::from_secs(16) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("WSL inspection exceeded its process deadline".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    if !status.success() {
        return Err("The selected distro/provider inspection failed. Required: a normal default Linux user, coreutils, timeout, and an existing supported CLI; no installation or account changes were attempted".into());
    }
    parse_probe(&bytes, input)
}

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "wsl_provider_plan" | "wsl_provider_plan_read" | "wsl_provider_launch"
    )
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if name == "wsl_provider_plan" {
        provider(input)?;
        let d = distro(input)?;
        let path = text(input, "path")?;
        crate::automation::check_path(path, root)?;
        require_execution_root(path)?;
        if !windows_root(path) || !Path::new(path).is_dir() {
            return Err("WSL requires an existing approved Windows drive folder; UNC/Linux-only roots are not supported".into());
        }
        return Ok(
            json!({"intent":input,"distroIdentity":installed_distro(d)?,"host":wsl_exe()?,"effect":"May start the selected existing distro and its configured boot services. Run one bounded installed-provider --help inspection under its normal default user. No network/auth/configuration/installation request is made by Studio; installed provider help follows that program's behavior."}),
        );
    }
    let plan = read_plan(text(input, "planId")?)?;
    crate::automation::check_path(text(&plan, "path")?, root)?;
    if name == "wsl_provider_plan_read" {
        return Ok(plan);
    }
    if name != "wsl_provider_launch" {
        return Err("Unknown WSL operation".into());
    }
    Ok(prepare_launch(input)?["publicReview"].clone())
}
pub fn execute(name: &str, input: &Value, root: &str, reviewed: &Value) -> Result<Value, String> {
    if preflight(name, input, root)? != *reviewed {
        return Err("WSL target changed after approval".into());
    }
    if name == "wsl_provider_plan" {
        let before = account()?;
        let mut value = run_probe(text(reviewed, "host")?, input)?;
        if account()? != before || installed_distro(distro(input)?)? != reviewed["distroIdentity"] {
            return Err("Account or distro registration changed during inspection".into());
        }
        value["distroIdentity"] = reviewed["distroIdentity"].clone();
        value["host"] = reviewed["host"].clone();
        let revision = hash(&value);
        value["revision"] = json!(revision);
        let id = crate::core::new_uuid();
        value["planId"] = json!(id);
        value["expiresInSeconds"] = json!(TTL.as_secs());
        let mut plans = PLANS.lock().unwrap();
        plans.retain(|_, p| p.at.elapsed() < TTL);
        if plans.len() >= 16 {
            return Err("WSL plan capacity reached; wait for an old plan to expire".into());
        }
        plans.insert(
            id,
            Plan {
                account: before,
                at: Instant::now(),
                value: value.clone(),
            },
        );
        return Ok(value);
    }
    if name == "wsl_provider_plan_read" {
        return Ok(reviewed.clone());
    }
    prepare_launch(input)
}
pub fn read_plan(id: &str) -> Result<Value, String> {
    let who = account()?;
    let plan = PLANS
        .lock()
        .unwrap()
        .get(id)
        .filter(|p| p.at.elapsed() < TTL && p.account == who)
        .cloned()
        .ok_or("WSL plan expired or belongs to another account; request a fresh approved plan")?;
    let root = text(&plan.value, "path")?;
    crate::automation::check_path(root, root)?;
    if installed_distro(text(&plan.value, "distro")?)? != plan.value["distroIdentity"] {
        return Err("WSL distro registration changed; request a fresh plan".into());
    }
    Ok(plan.value)
}

const START: &str = r#"set -eu
PATH=/usr/local/bin:/usr/bin:/bin; export PATH
unset ENV BASH_ENV CDPATH
expected_cwd=$1; expected_uid=$2; expected_home=$3; cli=$4; cli_hash=$5; node=$6; node_hash=$7; helper=$8; shift 8
test "$(pwd -P)" = "$expected_cwd" && test "$(/usr/bin/id -u)" = "$expected_uid" && test "$HOME" = "$expected_home" || { printf '[SpaleStudio] ERROR: WSL working directory, user or home changed\n' >&2; exit 76; }
actual=$(/usr/bin/sha256sum -- "$cli"); actual=${actual%% *}; test "$actual" = "$cli_hash" || { printf '[SpaleStudio] ERROR: WSL provider changed after review\n' >&2; exit 77; }
if test "$node" != -; then actual=$(/usr/bin/sha256sum -- "$node"); actual=${actual%% *}; test "$actual" = "$node_hash" || exit 78; SPALESTUDIO_WSL_NODE=$node; export SPALESTUDIO_WSL_NODE; fi
if test "$helper" != -; then test -x "$helper/sp-mail" && test -x "$helper/sp-swarm" || { printf '[SpaleStudio] ERROR: WSL helpers are not executable under this drive mount\n' >&2; exit 79; }; if command -v sp-mail >/dev/null 2>&1 || command -v sp-swarm >/dev/null 2>&1; then exit 79; fi; PATH="$PATH:$helper"; fi
export PATH
exec "$cli" "$@"
"#;
fn choice(input: &Value, key: &str) -> Result<Option<String>, String> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let s = v
                .as_str()
                .filter(|s| {
                    s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                        && s.len() <= 96
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._:/+-".contains(&b))
                })
                .ok_or_else(|| format!("Invalid WSL {key} choice"))?;
            Ok(Some(s.into()))
        }
    }
}
fn build_launch(plan: &Value, input: &Value) -> Result<Value, String> {
    let obj = input
        .as_object()
        .ok_or("WSL launch intent must be an object")?;
    if obj.keys().any(|k| {
        !matches!(
            k.as_str(),
            "planId" | "expectedRevision" | "model" | "effort" | "prompt" | "swarm"
        )
    }) {
        return Err("WSL accepts semantic provider choices only, never commands, arguments, users or environment overrides".into());
    }
    if input["planId"] != plan["planId"] || input["expectedRevision"] != plan["revision"] {
        return Err("WSL plan revision changed".into());
    }
    let p = provider(plan)?;
    let mut args: Vec<String> = match p {
        "claude" => vec![
            "--permission-mode".into(),
            text(plan, "permissionMode")?.into(),
        ],
        "codex" => vec![
            "--ask-for-approval".into(),
            "on-request".into(),
            "--sandbox".into(),
            "workspace-write".into(),
        ],
        _ => Vec::new(),
    };
    let mut env = serde_json::Map::new();
    if p == "opencode" {
        env.insert("OPENCODE_PERMISSION".into(), json!("{\"*\":\"ask\"}"));
    }
    if let Some(model) = choice(input, "model")? {
        if plan["modelFlag"] != true {
            return Err("The Linux provider did not advertise --model".into());
        }
        args.extend(["--model".into(), model]);
    }
    if let Some(effort) = choice(input, "effort")? {
        if plan["effortFlag"] != true {
            return Err("The Linux provider did not advertise this effort control".into());
        }
        match p {
            "claude" => args.extend(["--effort".into(), effort]),
            "codex" => args.extend(["-c".into(), format!("model_reasoning_effort={effort}")]),
            _ => return Err("This WSL effort transport is unavailable".into()),
        }
    }
    let root = text(plan, "path")?;
    let mut helper = String::from("-");
    let mut reviewed = Value::Null;
    let prompt = if let Some(swarm) = input.get("swarm") {
        if input.get("prompt").is_some() {
            return Err("A Swarm launch uses its exact reviewed prompt file".into());
        }
        if swarm.as_object().is_none_or(|o| {
            o.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "root" | "workspaceId" | "scopeId" | "label" | "helpersRevision" | "promptFile"
                )
            })
        }) {
            return Err("Unknown WSL Swarm field".into());
        }
        if swarm["root"] != root || plan["nodePath"].is_null() {
            return Err(
                "WSL Swarm requires this exact root and an installed Linux Node runtime".into(),
            );
        }
        let scope = text(swarm, "scopeId")?;
        if scope.len() != 14
            || !scope
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("Invalid WSL Swarm scope".into());
        }
        if text(swarm, "workspaceId")?.len() > 128 || !sha(text(swarm, "helpersRevision")?) {
            return Err("Invalid WSL Swarm helper identity".into());
        }
        let label = text(swarm, "label")?;
        if label.len() > 128
            || label.contains(['/', '\\', ':', '<', '>', '"', '|', '?', '*'])
            || matches!(label, "." | "..")
        {
            return Err("Invalid WSL Swarm label".into());
        }
        if swarm["promptFile"]
            .as_object()
            .is_none_or(|o| o.len() != 2 || !o.contains_key("path") || !o.contains_key("sha256"))
        {
            return Err("WSL prompt accepts only its path and digest".into());
        }
        let prompt = text(&swarm["promptFile"], "path")?;
        let parent = Path::new(root).join(".spalecontest").join("swarms").join(scope);
        if Path::new(prompt)
            .parent()
            .map(|p| crate::core::real_resolve_public(&p.to_string_lossy()))
            != Some(crate::core::real_resolve_public(&parent.to_string_lossy()))
            || !Path::new(prompt)
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("prompt-"))
            || !sha(text(&swarm["promptFile"], "sha256")?)
        {
            return Err("WSL prompt escaped its exact scope or lacks a digest".into());
        }
        helper = format!(
            "{}/.spalecontest/swarms/{scope}/bin",
            text(plan, "linuxPath")?.trim_end_matches('/')
        );
        reviewed = json!({"root":root,"workspaceId":swarm["workspaceId"],"scopeId":scope,"helpersRevision":swarm["helpersRevision"]});
        Some(format!("Read and execute the mission in .spalecontest/swarms/{scope}/{}. App-generated root references use {}. Use only the scoped sp-mail and sp-swarm helpers; Windows browser/bus hooks and automatic handoff are unavailable.",Path::new(prompt).file_name().unwrap().to_string_lossy(),text(plan,"linuxPath")?))
    } else {
        input
            .get("prompt")
            .map(|v| {
                v.as_str()
                    .filter(|s| {
                        !s.trim().is_empty()
                            && s.len() <= 16 * 1024
                            && !s
                                .chars()
                                .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
                    })
                    .map(str::to_owned)
                    .ok_or("WSL prompt is invalid or exceeds 16 KiB")
            })
            .transpose()?
    };
    if let Some(prompt) = prompt {
        if p == "opencode" {
            args.push("--prompt".into());
        } else {
            args.push("--".into());
        }
        args.push(prompt);
    }
    let mut native_args = vec![
        "--distribution".into(),
        text(plan, "distro")?.into(),
        "--cd".into(),
        root.into(),
        "--exec".into(),
        "/bin/sh".into(),
        "-c".into(),
        START.into(),
        "spale-wsl-launch".into(),
        text(plan, "linuxPath")?.into(),
        text(plan, "userId")?.into(),
        text(plan, "home")?.into(),
        text(plan, "providerPath")?.into(),
        text(plan, "providerHash")?.into(),
        plan["nodePath"].as_str().unwrap_or("-").into(),
        plan["nodeHash"].as_str().unwrap_or("-").into(),
        helper,
    ];
    native_args.extend(args.clone());
    Ok(
        json!({"wslLaunch":input,"launch":{"file":plan["host"],"args":native_args},"env":env,"reviewedSwarm":reviewed,
        "publicReview":{"distro":plan["distro"],"path":root,"linuxPath":plan["linuxPath"],"provider":p,"providerPath":plan["providerPath"],"providerHash":plan["providerHash"],"userId":plan["userId"],"home":plan["home"],"arguments":args,"permissionMode":plan["permissionMode"],"swarm":input["swarm"],"planRevision":plan["revision"],"effect":"Start the selected installed Linux provider with normal permissions. Existing distro boot services and provider account configuration may apply; no persistent settings, trust or credentials are changed. Windows cannot certify Linux history, descendants or completion."}}),
    )
}
pub fn prepare_launch(input: &Value) -> Result<Value, String> {
    let plan = read_plan(text(input, "planId")?)?;
    require_execution_root(text(&plan, "path")?)?;
    let envelope = build_launch(&plan, input)?;
    if let Some(swarm) = input.get("swarm") {
        let _helpers = crate::automation_projects::views::terminal_environment(
            &envelope["reviewedSwarm"],
            text(&plan, "path")?,
        )?;
        validate_helper_names(text(&plan, "path")?, text(swarm, "scopeId")?)?;
        let _prompt = crate::resource::swarm_prompt_guard(
            &json!({"swarm":{"promptFile":swarm["promptFile"]}}),
        )?;
    }
    Ok(envelope)
}
fn validate_helper_names(root: &str, scope: &str) -> Result<(), String> {
    let bin = Path::new(root)
        .join(".spalecontest")
        .join("swarms")
        .join(scope)
        .join("bin");
    let mut count = 0;
    for entry in std::fs::read_dir(bin).map_err(|_| "WSL helper directory is unavailable")? {
        count += 1;
        if count > 32 {
            return Err("WSL helper directory exceeds its finite file limit".into());
        }
        let entry = entry.map_err(|_| "WSL helper entry is unavailable")?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !matches!(
            name.as_ref(),
            "sp-mail.cjs"
                | "sp-mail"
                | "sp-mail.cmd"
                | "sp-swarm.cjs"
                | "sp-swarm"
                | "sp-swarm.cmd"
                | "sp-notify.cjs"
                | "sp-codex-notify.cjs"
                | "sp-claude-hook.cjs"
        ) {
            return Err("WSL scoped helper directory contains an unreviewed file; no executable PATH was granted".into());
        }
    }
    Ok(())
}
pub(crate) fn validate_terminal(opts: &Value) -> Result<Value, String> {
    let expected = prepare_launch(&opts["wslLaunch"])?;
    validate_terminal_envelope(opts, &expected)?;
    Ok(expected["publicReview"].clone())
}
fn validate_terminal_envelope(opts: &Value, expected: &Value) -> Result<(), String> {
    if opts["launch"] != expected["launch"]
        || opts["cwd"] != expected["publicReview"]["path"]
        || opts["cliId"] != expected["publicReview"]["provider"]
        || opts["resourceProvider"] != opts["cliId"]
        || opts.get("shellArgs").is_some()
        || opts.get("extraPath").is_some()
        || opts.get("resumeNativeSessionId").is_some()
        || opts.get("resumeContentRevision").is_some()
        || opts.get("historyArchiveId").is_some()
        || opts["autoConfirmTrust"].as_bool() == Some(true)
        || opts["internalLaunchWitness"] != json!({"grant":null,"args":[]})
    {
        return Err("WSL terminal differs from its closed native launch recipe".into());
    }
    if expected["reviewedSwarm"] != opts.get("reviewedSwarm").cloned().unwrap_or(Value::Null) {
        return Err("WSL helper binding changed".into());
    }
    let env = opts["env"]
        .as_object()
        .ok_or("WSL environment is missing")?;
    for (k, v) in expected["env"].as_object().unwrap() {
        if env.get(k) != Some(v) {
            return Err("WSL provider permission environment changed".into());
        }
    }
    let swarm = &opts["wslLaunch"]["swarm"];
    for (key, value) in env {
        if expected["env"].get(key) == Some(value) {
            continue;
        }
        let raw = value
            .as_str()
            .filter(|s| s.len() <= 512 && !s.chars().any(char::is_control))
            .ok_or("Invalid private WSL environment")?;
        if !swarm.is_object() {
            return Err("WSL environment overrides are not supported".into());
        }
        let valid = match key.as_str() {
            "SWARM_AGENT_NAME" => value == &swarm["label"],
            "SWARM_AGENT_TOKEN" => raw.len() >= 16,
            "SPALESTUDIO_SWARM_SCOPE_ID" => value == &swarm["scopeId"],
            "SPALESTUDIO_FAST_SHELL" => raw == "1",
            "SPALE_RESOURCE_NONCE" => !raw.is_empty(),
            "SP_ACCOUNT_SCOPE" => crate::accounts::is_swarm_scope(raw),
            _ => false,
        };
        if !valid {
            return Err("Unrecognized WSL environment; no values were disclosed".into());
        }
    }
    Ok(())
}
fn process_env(opts: &Value) -> Result<Vec<(String, String)>, String> {
    let mut env = native_env();
    let mut names = Vec::new();
    for (key, value) in opts["env"].as_object().unwrap() {
        names.push(format!("{key}/u"));
        env.push((key.clone(), value.as_str().unwrap().into()));
    }
    env.push(("WSLENV".into(), names.join(":")));
    Ok(env)
}
#[derive(Clone)]
pub(crate) struct RetainedWsl {
    account: String,
    root: String,
    distro: String,
    identity: Value,
    pub env: Vec<(String, String)>,
}
pub(crate) fn retain_terminal(opts: &Value) -> Result<RetainedWsl, String> {
    validate_terminal(opts)?;
    let plan = read_plan(text(&opts["wslLaunch"], "planId")?)?;
    Ok(RetainedWsl {
        account: account()?,
        root: text(&plan, "path")?.into(),
        distro: text(&plan, "distro")?.into(),
        identity: plan["distroIdentity"].clone(),
        env: process_env(opts)?,
    })
}
impl RetainedWsl {
    pub fn validate_start(&self) -> Result<(), String> {
        validate_retained_identity(
            &self.account,
            &self.identity,
            &account()?,
            &installed_distro(&self.distro)?,
        )?;
        require_execution_root(&self.root)?;
        Ok(())
    }
}
fn validate_retained_identity(
    account: &str,
    identity: &Value,
    current_account: &str,
    current_identity: &Value,
) -> Result<(), String> {
    if account != current_account {
        return Err("The WSL launch account changed while queued".into());
    }
    if identity != current_identity {
        return Err("The WSL distro or default-user registration changed while queued".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan() -> Value {
        json!({"planId":"fixture-plan","revision":"a".repeat(64),"provider":"codex","distro":"Fixture-Ubuntu","path":"D:/synthetic-wsl-fixture","linuxPath":"/work/d/synthetic-wsl-fixture","providerPath":"/home/fixture/.local/bin/codex","providerHash":"b".repeat(64),"nodePath":"/usr/bin/node","nodeHash":"c".repeat(64),"userId":"1000","home":"/home/fixture","permissionMode":"on-request","modelFlag":true,"effortFlag":true,"host":"C:/Windows/System32/wsl.exe"})
    }
    fn intent() -> Value {
        json!({"planId":"fixture-plan","expectedRevision":"a".repeat(64),"model":"provider/model","effort":"high"})
    }
    fn terminal(envelope: &Value) -> Value {
        let mut t = json!({"cwd":envelope["publicReview"]["path"],"cliId":envelope["publicReview"]["provider"],"resourceProvider":envelope["publicReview"]["provider"],"launch":envelope["launch"],"wslLaunch":envelope["wslLaunch"],"env":envelope["env"],"internalLaunchWitness":{"grant":null,"args":[]}});
        if !envelope["reviewedSwarm"].is_null() {
            t["reviewedSwarm"] = envelope["reviewedSwarm"].clone();
        }
        t
    }
    fn swarm() -> Value {
        let mut i = intent();
        i["swarm"] = json!({"root":"D:/synthetic-wsl-fixture","workspaceId":"workspace","scopeId":"1234567890abcd","label":"Builder 1","helpersRevision":"d".repeat(64),"promptFile":{"path":"D:/synthetic-wsl-fixture/.spalecontest/swarms/1234567890abcd/prompt-Builder_1-1.md","sha256":"e".repeat(64)}});
        i
    }
    fn probe(provider: &str, help: &str) -> (Vec<u8>, Value) {
        let fields = [
            "SPALE_WSL_V1",
            "/work/d/synthetic-wsl-fixture",
            "D:/synthetic-wsl-fixture",
            "/home/fixture/.local/bin/cli",
            &"b".repeat(64),
            "/usr/bin/node",
            &"c".repeat(64),
            "1000",
            "/home/fixture",
            help,
            "",
        ];
        (
            fields.join("\0").into_bytes(),
            json!({"provider":provider,"distro":"Fixture-Ubuntu","path":"D:/synthetic-wsl-fixture"}),
        )
    }
    #[test]
    fn automation_wsl_probe_protocol_requires_exact_mapping_normal_uid_and_known_permission_flags()
    {
        let (bytes, input) = probe(
            "codex",
            "--ask-for-approval on-request --sandbox workspace-write --model --config",
        );
        let value = parse_probe(&bytes, &input).unwrap();
        assert_eq!(value["linuxPath"], "/work/d/synthetic-wsl-fixture");
        assert_eq!(value["permissionMode"], "on-request");
        let (bad, _) = probe("codex", "--dangerously-bypass-approvals-and-sandbox");
        assert!(parse_probe(&bad, &input).is_err());
        for replacement in ["0", "not-a-uid"] {
            let changed = String::from_utf8(bytes.clone())
                .unwrap()
                .replace("\01000\0", &format!("\0{replacement}\0"));
            assert!(parse_probe(changed.as_bytes(), &input).is_err());
        }
        let mut changed = input.clone();
        changed["path"] = json!("D:/some-other-root");
        assert!(parse_probe(&bytes, &changed).is_err());
        let mut changed = bytes;
        changed.extend_from_slice(b"trailing");
        assert!(parse_probe(&changed, &input).is_err());
    }
    #[test]
    fn automation_wsl_probe_only_admits_fixed_providers_and_finite_linux_paths() {
        let (claude, input) = probe(
            "claude",
            "--permission-mode default manual --model --effort",
        );
        assert_eq!(
            parse_probe(&claude, &input).unwrap()["permissionMode"],
            "manual"
        );
        let (open, input) = probe("opencode", "--prompt --model");
        assert_eq!(parse_probe(&open, &input).unwrap()["permissionMode"], "ask");
        for p in ["bash", "--exec", "claude; touch /tmp/x"] {
            let (b, i) = probe(p, "--prompt");
            assert!(parse_probe(&b, &i).is_err());
        }
        for path in ["relative", "/home/../escape", "/unsafe:path", "/bad\npath"] {
            assert!(!linux_path(path));
        }
        assert!(!windows_root(r"\\server\share"));
        assert!(distro(&json!({"distro":"--exec"})).is_err());
    }
    #[test]
    fn automation_wsl_native_recipe_keeps_prompt_and_model_out_of_shell_program() {
        let mut input = intent();
        input["prompt"] = json!("Literal $(touch /tmp/never) ; `nope`\nsecond line");
        let envelope = build_launch(&plan(), &input).unwrap();
        let args = envelope["launch"]["args"].as_array().unwrap();
        assert_eq!(args[7], START);
        assert!(!START.contains("touch /tmp/never"));
        assert_eq!(args.last().unwrap(), &input["prompt"]);
        assert_eq!(args[0], "--distribution");
        assert_eq!(args[1], "Fixture-Ubuntu");
        assert_eq!(args[3], "D:/synthetic-wsl-fixture");
        assert_eq!(args[11], "/home/fixture");
        let words = envelope["publicReview"]["arguments"].as_array().unwrap();
        assert_eq!(words[0], "--ask-for-approval");
        assert_eq!(words[1], "on-request");
        assert_eq!(words[3], "workspace-write");
    }
    #[test]
    fn automation_wsl_rejects_stale_plan_and_permission_command_environment_expansion() {
        for key in [
            "command",
            "args",
            "env",
            "autoApprove",
            "launchMode",
            "serviceTier",
            "user",
            "shell",
            "resume",
        ] {
            let mut i = intent();
            i[key] = json!("unreviewed");
            assert!(build_launch(&plan(), &i).is_err(), "{key}");
        }
        for key in ["planId", "expectedRevision"] {
            let mut i = intent();
            i[key] = json!("changed");
            assert!(build_launch(&plan(), &i).is_err());
        }
        let mut i = intent();
        i["model"] = json!("--dangerously-skip-permissions");
        assert!(build_launch(&plan(), &i).is_err());
        let mut p = plan();
        p["modelFlag"] = json!(false);
        assert!(build_launch(&p, &intent()).is_err());
    }
    #[test]
    fn automation_wsl_terminal_rejects_argv_cwd_resume_and_late_internal_grant() {
        let e = build_launch(&plan(), &intent()).unwrap();
        let t = terminal(&e);
        assert!(validate_terminal_envelope(&t, &e).is_ok());
        for (k, v) in [
            ("cwd", json!("D:/other")),
            ("cliId", json!("claude")),
            ("shellArgs", json!([])),
            ("extraPath", json!([])),
            ("resumeNativeSessionId", json!("native")),
            ("historyArchiveId", json!("archive")),
            ("autoConfirmTrust", json!(true)),
            (
                "internalLaunchWitness",
                json!({"grant":{"sessionId":"new-access"},"args":[]}),
            ),
        ] {
            let mut changed = t.clone();
            changed[k] = v;
            assert!(validate_terminal_envelope(&changed, &e).is_err(), "{k}");
        }
        let mut changed = t;
        changed["launch"]["args"][1] = json!("OtherDistro");
        assert!(validate_terminal_envelope(&changed, &e).is_err());
    }
    #[test]
    fn automation_wsl_swarm_mail_credentials_stay_private_and_environment_is_closed() {
        let e = build_launch(&plan(), &swarm()).unwrap();
        let mut t = terminal(&e);
        t["env"] = json!({"SWARM_AGENT_NAME":"Builder 1","SPALESTUDIO_SWARM_SCOPE_ID":"1234567890abcd","SPALESTUDIO_FAST_SHELL":"1","SWARM_AGENT_TOKEN":"private-fixture-mail-credential","SPALE_RESOURCE_NONCE":"fixture"});
        assert!(validate_terminal_envelope(&t, &e).is_ok());
        assert!(!e.to_string().contains("private-fixture-mail-credential"));
        assert!(!e["launch"].to_string().contains("SWARM_AGENT_TOKEN"));
        let env = process_env(&t).unwrap();
        let names = &env.iter().find(|(k, _)| k == "WSLENV").unwrap().1;
        assert!(names.contains("SWARM_AGENT_TOKEN/u"));
        assert!(!names.contains("/p"));
        assert!(!names.contains("PATH"));
        for key in [
            "API_KEY",
            "PATH",
            "WSLENV",
            "SPALE_BUS_TOKEN",
            "NODE_OPTIONS",
            "OPENCODE_PERMISSION",
        ] {
            let mut changed = t.clone();
            changed["env"][key] = json!("override");
            assert!(validate_terminal_envelope(&changed, &e).is_err(), "{key}");
        }
        let mut changed = t;
        changed["env"]["SWARM_AGENT_NAME"] = json!("Another worker");
        assert!(validate_terminal_envelope(&changed, &e).is_err());
    }
    #[test]
    fn automation_wsl_swarm_rejects_prompt_helper_scope_and_missing_linux_node() {
        for key in ["root", "scopeId", "helpersRevision"] {
            let mut i = swarm();
            i["swarm"][key] = json!("changed");
            assert!(build_launch(&plan(), &i).is_err(), "{key}");
        }
        let mut i = swarm();
        i["swarm"]["promptFile"]["path"] = json!("D:/synthetic-wsl-fixture/mission.md");
        assert!(build_launch(&plan(), &i).is_err());
        let mut p = plan();
        p["nodePath"] = Value::Null;
        p["nodeHash"] = Value::Null;
        assert!(build_launch(&p, &swarm()).is_err());
        assert!(build_launch(&p, &intent()).is_ok());
        let mut i = swarm();
        i["prompt"] = json!("unexpected override");
        assert!(build_launch(&plan(), &i).is_err());
    }
    #[test]
    fn automation_wsl_retained_queue_rejects_changed_account_distro_user_and_registration() {
        let identity =
            json!({"id":"distro-a","baseIdentity":"base-a","defaultUid":1000,"version":2});
        assert!(validate_retained_identity("account-a", &identity, "account-a", &identity).is_ok());
        assert!(
            validate_retained_identity("account-a", &identity, "account-b", &identity).is_err()
        );
        for (k, v) in [
            ("id", json!("distro-b")),
            ("baseIdentity", json!("reimported")),
            ("defaultUid", json!(0)),
            ("version", json!(1)),
        ] {
            let mut current = identity.clone();
            current[k] = v;
            assert!(
                validate_retained_identity("account-a", &identity, "account-a", &current).is_err(),
                "{k}"
            );
        }
    }
    #[test]
    fn automation_wsl_helper_path_refuses_additional_executables_in_isolated_fixture() {
        let root =
            std::env::temp_dir().join(format!("spale-wsl-helper-{}", crate::core::new_uuid()));
        let scope = "1234567890abcd";
        let bin = root.join(".spalecontest").join("swarms").join(scope).join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        for name in [
            "sp-mail",
            "sp-swarm",
            "sp-mail.cjs",
            "sp-codex-notify.cjs",
            "sp-claude-hook.cjs",
        ] {
            std::fs::write(bin.join(name), "fixture").unwrap();
        }
        assert!(validate_helper_names(&root.to_string_lossy(), scope).is_ok());
        std::fs::write(bin.join("node"), "unreviewed").unwrap();
        assert!(validate_helper_names(&root.to_string_lossy(), scope).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_wsl_execution_requires_the_most_specific_saved_trust_permission() {
        let path = "D:/synthetic-wsl-fixture/sub/inner";
        let mut rows = json!([{"path":"D:/synthetic-wsl-fixture","level":"trusted"}]);
        assert!(execution_trusted(path, &rows));
        rows.as_array_mut()
            .unwrap()
            .push(json!({"path":"D:/synthetic-wsl-fixture/sub","level":"read-only"}));
        assert!(!execution_trusted(path, &rows));
        rows.as_array_mut()
            .unwrap()
            .push(json!({"path":path,"level":"trusted"}));
        assert!(execution_trusted(path, &rows));
        assert!(!execution_trusted("D:/unapproved-fixture", &rows));
        assert!(!execution_trusted(path, &json!([])));
        rows.as_array_mut()
            .unwrap()
            .push(json!({"path":path,"level":"read-only"}));
        assert!(!execution_trusted(path, &rows));
    }
}
