use super::{host_query, request, rows, Server};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn private_witness(bytes: &[u8]) -> Result<String, String> {
    static KEY: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
    if KEY.get().is_none() {
        let mut key = [0; 32];
        getrandom::fill(&mut key).map_err(|_| "Cannot bind existing ADB identity")?;
        let _ = KEY.set(key);
    }
    let key = KEY.get().ok_or("Cannot bind existing ADB identity")?;
    let mut inner = [0x36u8; 64];
    let mut outer = [0x5cu8; 64];
    for i in 0..32 {
        inner[i] ^= key[i];
        outer[i] ^= key[i];
    }
    let mut h = Sha256::new();
    h.update(inner);
    h.update(bytes);
    let mut out = Sha256::new();
    out.update(outer);
    out.update(h.finalize());
    Ok(out.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
struct Private(Vec<u8>);
impl Drop for Private {
    fn drop(&mut self) {
        for b in &mut self.0 {
            unsafe { std::ptr::write_volatile(b, 0) }
        }
        std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
    }
}
struct Held {
    _parents: Vec<File>,
    _file: File,
    path: PathBuf,
    bytes: Private,
    identity: Value,
}
impl Held {
    fn read(path: &Path, limit: u64) -> Result<Self, String> {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        let parents = crate::automation_browser::lock_directory(
            path.parent().ok_or("Missing ADB authority parent")?,
        )?;
        let file=OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(path).map_err(|_|"An existing ADB authority file is missing, busy or unreadable; no server was stopped")?;
        let metadata = file
            .metadata()
            .map_err(|_| "Cannot inspect ADB authority")?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| "Cannot identify ADB authority")?;
        if !metadata.is_file()
            || metadata.len() > limit
            || info.dwFileAttributes & 0x400 != 0
            || info.nNumberOfLinks != 1
        {
            return Err("ADB authority must be a bounded ordinary file with one link".into());
        }
        let mut bytes = Private(Vec::new());
        (&file)
            .take(limit + 1)
            .read_to_end(&mut bytes.0)
            .map_err(|_| "Cannot read existing ADB authority")?;
        if bytes.0.len() as u64 > limit {
            return Err("ADB authority exceeds its bound".into());
        }
        Ok(Self {
            _parents: parents,
            _file: file,
            path: dunce::canonicalize(path).map_err(|_| "ADB authority path unavailable")?,
            bytes,
            identity: json!([
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow
            ]),
        })
    }
    fn review(&self, private: bool) -> Result<Value, String> {
        Ok(
            json!({"path":self.path,"identity":self.identity,"witness":if private{private_witness(&self.bytes.0)?}else{digest(&self.bytes.0)}}),
        )
    }
}
fn known_profile() -> Result<PathBuf, String> {
    use windows::Win32::UI::Shell::{FOLDERID_Profile, SHGetKnownFolderPath, KNOWN_FOLDER_FLAG};
    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoTaskMemFree(ptr: *const std::ffi::c_void);
    }
    let ptr = unsafe { SHGetKnownFolderPath(&FOLDERID_Profile, KNOWN_FOLDER_FLAG(0), None) }
        .map_err(|_| "Windows profile is unavailable")?;
    let text = unsafe { ptr.to_string() }.map_err(|_| "Windows profile path is invalid");
    unsafe { CoTaskMemFree(ptr.0.cast()) };
    let path = PathBuf::from(text?);
    if !path.is_absolute() || path.to_string_lossy().starts_with(r"\\") {
        return Err("ADB restart requires a local Windows profile".into());
    }
    Ok(path)
}
fn system_directory() -> Result<PathBuf, String> {
    let mut buffer = [0u16; 32768];
    let n = unsafe {
        windows::Win32::System::SystemInformation::GetSystemDirectoryW(Some(&mut buffer))
    } as usize;
    if n == 0 || n >= buffer.len() {
        return Err("Windows system directory unavailable".into());
    }
    Ok(PathBuf::from(
        String::from_utf16(&buffer[..n]).map_err(|_| "Windows system directory is invalid")?,
    ))
}
fn key_fingerprint(bytes: &[u8]) -> Result<String, String> {
    use rsa::{
        pkcs1::DecodeRsaPrivateKey,
        pkcs8::{DecodePrivateKey, EncodePublicKey},
        traits::PublicKeyParts,
    };
    let pem = std::str::from_utf8(bytes)
        .map_err(|_| "Existing default ADB key is not supported PEM; no server was stopped")?;
    let key = rsa::RsaPrivateKey::from_pkcs8_pem(pem)
        .or_else(|_| rsa::RsaPrivateKey::from_pkcs1_pem(pem))
        .map_err(|_| {
            "Existing default ADB key is invalid; no key is generated and no server was stopped"
        })?;
    key.validate()
        .map_err(|_| "Existing default ADB key failed validation")?;
    if key.n().bits() != 2048 || key.e() != &rsa::BigUint::from(65537u32) {
        return Err("Restart requires an existing ordinary RSA-2048 ADB identity".into());
    }
    Ok(digest(
        key.to_public_key()
            .to_public_key_der()
            .map_err(|_| "Existing ADB public identity unavailable")?
            .as_bytes(),
    ))
}
fn version(bytes: &[u8]) -> Result<String, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "Platform Tools metadata is not UTF-8")?;
    let values = text
        .lines()
        .filter_map(|line| line.split_once('='))
        .filter(|(key, _)| key.trim() == "Pkg.Revision")
        .map(|(_, v)| v.trim())
        .collect::<Vec<_>>();
    if values.len() != 1 {
        return Err("Select installed Platform Tools with exact package metadata".into());
    }
    let parts = values[0].split('.').collect::<Vec<_>>();
    if parts.len() != 3
        || parts
            .iter()
            .any(|v| v.is_empty() || !v.bytes().all(|b| b.is_ascii_digit()))
        || parts[0]
            .parse::<u32>()
            .ok()
            .is_none_or(|v| !(31..=100).contains(&v))
    {
        return Err("Reviewed restart supports installed Platform Tools 31 or newer with stable numeric metadata".into());
    }
    Ok(values[0].into())
}
fn environment(profile: &Path, system: &Path) -> Result<Vec<(String, String)>, String> {
    let windows = system.parent().ok_or("Windows directory unavailable")?;
    let text = |p: &Path| p.to_string_lossy().into_owned();
    Ok(vec![
        ("SYSTEMROOT".into(), text(windows)),
        ("WINDIR".into(), text(windows)),
        ("PATH".into(), text(system)),
        ("USERPROFILE".into(), text(profile)),
        ("HOME".into(), text(profile)),
        ("ANDROID_USER_HOME".into(), text(&profile.join(".android"))),
        ("ADB_MDNS_AUTO_CONNECT".into(), "0".into()),
        ("ADB_MDNS_OPENSCREEN".into(), "1".into()),
    ])
}
struct Runtime {
    _files: Vec<Held>,
    env: Vec<(String, String)>,
    review: Value,
}
fn runtime_at(tools: &Path, profile: &Path, system: &Path) -> Result<Runtime, String> {
    let mut files = Vec::new();
    let mut executable = Vec::new();
    for name in ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll"] {
        let held = Held::read(&tools.join(name), 128 * 1024 * 1024)?;
        if !held.bytes.0.starts_with(b"MZ") {
            return Err("Platform Tools runtime must contain the existing native Windows executable and DLLs".into());
        }
        executable.push(held.review(false)?);
        files.push(held);
    }
    let properties = Held::read(&tools.join("source.properties"), 64 * 1024)?;
    let version = version(&properties.bytes.0)?;
    executable.push(properties.review(false)?);
    files.push(properties);
    let key = Held::read(&profile.join(".android/adbkey"), 16 * 1024)?;
    let fingerprint = key_fingerprint(&key.bytes.0)?;
    let key_review = key.review(true)?;
    files.push(key);
    let public = Held::read(&profile.join(".android/adbkey.pub"), 16 * 1024)?;
    let public_review = public.review(true)?;
    files.push(public);
    let env = environment(profile, system)?;
    let review = json!({"runtime":executable,"platformToolsVersion":version,"identity":key_review,"publicCompanion":public_review,"publicKeySha256":fingerprint,"home":profile,"environment":env,
        "launch":{"file":tools.join("adb.exe"),"args":["-L","tcp:127.0.0.1:5037","server","nodaemon"],"cwd":tools},
        "networkExposure":"Retained local ADB command listener TCP 127.0.0.1:5037. Native ADB startup also performs USB and local emulator discovery plus mDNS discovery across available interfaces (multicast UDP 5353 or OS Bonjour fallback). It may send discovery traffic and display device authorization prompts. Automatic mDNS connection is disabled; explicit later pairing/connect requests remain possible.",
        "identityEffect":"Load only the already-existing default Windows profile RSA ADB key, with no vendor-key or inherited home/server/API/proxy environment. No key creation, rotation, pairing or new trust grant is requested. Known-host state is not rewritten by this fixed startup. This is explicit default configuration, not preservation of unknown prior server environment."});
    Ok(Runtime {
        _files: files,
        env,
        review,
    })
}
fn capture() -> Result<(Server, Runtime, Value), String> {
    let server = Server::capture()?;
    if super::tcp_rows()?
        .iter()
        .any(|r| r.pid == server.pid && r.state == 2 && r.port == 5037 && r.local != 0x0100007f)
    {
        return Err("An externally bound ADB daemon must be handled in the Android UI; no server was stopped".into());
    }
    let sdk = crate::androidsdk::selected_sdk_root()
        .ok_or("Select an installed SDK explicitly before reviewed ADB restart")?;
    let tools = dunce::canonicalize(sdk.join("platform-tools"))
        .map_err(|_| "Selected Platform Tools unavailable")?;
    if tools.to_string_lossy().starts_with(r"\\")
        || server.review["executable"] != json!(tools.join("adb.exe"))
    {
        return Err(
            "Restart only supports the running server from the explicitly selected SDK runtime"
                .into(),
        );
    }
    let runtime = runtime_at(&tools, &known_profile()?, &system_directory()?)?;
    if !host_query(&server, "host:list-forward")?
        .iter()
        .all(u8::is_ascii_whitespace)
    {
        return Err(
            "ADB forwarding is active; finish it explicitly before restart. No server was stopped"
                .into(),
        );
    }
    let devices = rows(&host_query(&server, "host:devices-l")?, &server.review)?;
    let mut review = json!({"server":server.review,"devices":devices,"replacement":runtime.review,"effect":"Stop this exact existing ADB process once, disconnecting its entire device/client set, then start the reviewed native runtime with the explicit replacement configuration. External ADB clients may be interrupted; Studio cannot certify their idleness. No user task or competing/replacement daemon is killed, and no automatic retry or rollback restarts the previous unknown configuration."});
    review["revision"] = json!(digest(review.to_string().as_bytes()));
    Ok((server, runtime, review))
}
fn validate(name: &str, input: &Value) -> Result<(), String> {
    let keys: &[&str] = match name {
        "android_adb_restart_plan" => &[],
        "android_adb_restart_reviewed" => &["expectedRevision"],
        _ => return Err("Unsupported ADB restart action".into()),
    };
    if input
        .as_object()
        .is_none_or(|v| v.len() != keys.len() || v.keys().any(|key| !keys.contains(&key.as_str())))
    {
        return Err("ADB restart accepts only its exact review revision; no runtime, environment, command or key override".into());
    }
    if !keys.is_empty()
        && !input["expectedRevision"].as_str().is_some_and(|v| {
            v.len() == 64
                && v.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
    {
        return Err("Missing exact ADB restart plan revision".into());
    }
    Ok(())
}
fn verify(input: &Value, current: &Value, approved: Option<&Value>) -> Result<(), String> {
    if input
        .get("expectedRevision")
        .is_some_and(|v| v != &current["revision"])
        || approved.is_some_and(|v| v != current)
    {
        return Err("ADB server, device set, runtime or existing identity changed; request a fresh restart plan".into());
    }
    Ok(())
}
pub(super) fn handles(name: &str) -> bool {
    matches!(
        name,
        "android_adb_restart_plan" | "android_adb_restart_reviewed"
    )
}
pub(super) fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    validate(name, input)?;
    crate::automation::check_path(root, root)?;
    let _admission = crate::automation_android_disconnect::admit_transport_change()?;
    crate::lifetime::with_idle_project(|| {
        let _preview = crate::stream::idle_disconnect_guard()?;
        let (_, _, review) = capture()?;
        verify(input, &review, None)?;
        Ok(review)
    })
}
fn exited(server: &Server) -> Result<bool, String> {
    use windows::Win32::{Foundation::FILETIME, System::Threading::GetProcessTimes};
    let (mut c, mut e, mut k, mut u) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    unsafe { GetProcessTimes(server.process.0, &mut c, &mut e, &mut k, &mut u) }
        .map_err(|_| "Cannot confirm the exact old server exit")?;
    Ok(e.dwHighDateTime != 0 || e.dwLowDateTime != 0)
}
fn stop(server: &Server) -> Result<bool, String> {
    let mut stream = server.connect(Instant::now() + Duration::from_secs(5))?;
    let _response = request(&mut stream, "host:kill");
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        if exited(server)? {
            return Ok(true);
        }
        if Instant::now() >= until {
            return Ok(false);
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn start(runtime: &Runtime) -> Result<Value, String> {
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    let launch = &runtime.review["launch"];
    let mut command = Command::new(
        launch["file"]
            .as_str()
            .ok_or("Reviewed ADB path unavailable")?,
    );
    command
        .args(["-L", "tcp:127.0.0.1:5037", "server", "nodaemon"])
        .current_dir(
            launch["cwd"]
                .as_str()
                .ok_or("Reviewed ADB cwd unavailable")?,
        )
        .env_clear()
        .envs(runtime.env.iter().cloned())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000);
    let mut child=command.spawn().map_err(|_|"Old ADB server stopped, but the reviewed replacement could not start; no retry was attempted")?;
    let pid = child.id();
    let created_at = {
        use windows::Win32::{
            Foundation::{FILETIME, HANDLE},
            System::Threading::GetProcessTimes,
        };
        let (mut c, mut e, mut k, mut u) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        unsafe{GetProcessTimes(HANDLE(child.as_raw_handle()),&mut c,&mut e,&mut k,&mut u)}.map_err(|_|"Replacement was spawned, but its process generation could not be confirmed; inspect before another action")?;
        (((c.dwHighDateTime as u64) << 32) | c.dwLowDateTime as u64).to_string()
    };
    let until = Instant::now() + Duration::from_secs(8);
    loop {
        if child
            .try_wait()
            .map_err(|_| "Replacement startup state is uncertain; inspect before another action")?
            .is_some()
        {
            return Ok(
                json!({"outcome":"stopped","oldServerStopped":true,"replacementConfirmed":false,"retrySafe":false,"detail":"Replacement exited before its listener was confirmed. No competing process was stopped and no retry was attempted."}),
            );
        }
        if let Ok(server) = Server::capture() {
            if server.pid == pid && server.review["startedAt"].as_str() == Some(created_at.as_str())
            {
                let devices = host_query(&server, "host:devices-l")
                    .ok()
                    .and_then(|bytes| rows(&bytes, &server.review).ok());
                return Ok(
                    json!({"outcome":"restarted","oldServerStopped":true,"replacementConfirmed":true,"server":server.review,"devices":devices,"retrySafe":false,"detail":"The spawned reviewed process owns the loopback listener. Device reconnection/authorization remains the normal ADB workflow."}),
                );
            }
        }
        if Instant::now() >= until {
            return Ok(
                json!({"outcome":"unconfirmed","oldServerStopped":true,"replacementPid":pid,"replacementConfirmed":false,"retrySafe":false,"detail":"The one spawned replacement may still be starting. It was not killed, no other daemon was stopped and no retry was attempted. Inspect Android state."}),
            );
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
fn transition(
    stop: impl FnOnce() -> Result<bool, String>,
    start: impl FnOnce() -> Result<Value, String>,
) -> Result<Value, String> {
    match stop() {
        Ok(true) => start(),
        _ => Ok(
            json!({"outcome":"unconfirmed","oldServerStopped":false,"replacementStarted":false,"retrySafe":false,"detail":"The one stop request was not confirmed against the exact old process. No replacement was started and no retry was attempted; inspect current ADB state."}),
        ),
    }
}
pub(super) fn execute(
    session: &str,
    name: &str,
    input: &Value,
    root: &str,
    approved: &Value,
) -> Result<Value, String> {
    validate(name, input)?;
    crate::automation::check_path(root, root)?;
    if name == "android_adb_restart_plan" {
        return preflight(name, input, root);
    }
    if !crate::automation::native_action_active(session) {
        return Err("Automation grant ended before ADB restart".into());
    }
    let _admission = crate::automation_android_disconnect::admit_transport_change()?;
    crate::lifetime::with_idle_project(|| {
        let _preview = crate::stream::idle_disconnect_guard()?;
        let (server, runtime, current) = capture()?;
        verify(input, &current, Some(approved))?;
        transition(|| stop(&server), || start(&runtime))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_adb_restart_closed_inputs_and_fixed_environment() {
        validate("android_adb_restart_plan", &json!({})).unwrap();
        for key in ["command", "env", "key", "path", "server"] {
            assert!(validate("android_adb_restart_plan", &json!({key:"unsafe"})).is_err());
        }
        assert!(version(b"Pkg.Revision=30.0.1\n").is_err());
        assert!(version(b"Pkg.Revision=35.0.2\nPkg.Revision=36.0.1\n").is_err());
        assert_eq!(version(b"Pkg.Revision=35.0.2\n").unwrap(), "35.0.2");
        let env = environment(
            Path::new(r"C:\Fixture\Profile"),
            Path::new(r"C:\Windows\System32"),
        )
        .unwrap();
        assert_eq!(env.len(), 8);
        assert!(env
            .iter()
            .any(|(k, v)| k == "ADB_MDNS_AUTO_CONNECT" && v == "0"));
        for blocked in [
            "ADB_SERVER_SOCKET",
            "ADB_VENDOR_KEYS",
            "NODE_OPTIONS",
            "HTTP_PROXY",
            "SPALESTUDIO_AUTOMATION_TOKEN",
        ] {
            assert!(!env.iter().any(|(k, _)| k == blocked));
        }
    }
    #[test]
    fn automation_adb_restart_missing_or_invalid_key_refuses_without_minting() {
        let path =
            std::env::temp_dir().join(format!("spale-adb-restart-{}", crate::core::new_uuid()));
        std::fs::create_dir(&path).unwrap();
        assert!(Held::read(&path.join("adbkey"), 16 * 1024).is_err());
        assert!(!path.join("adbkey").exists());
        assert!(key_fingerprint(b"not a private key").is_err());
        std::fs::remove_dir(path).unwrap();
    }
    #[test]
    fn automation_adb_restart_validates_only_fixture_identity_and_pins_runtime() {
        use rsa::pkcs8::{EncodePrivateKey, LineEnding};
        let dir = std::env::temp_dir().join(format!("spale-adb-valid-{}", crate::core::new_uuid()));
        let tools = dir.join("platform-tools");
        let profile = dir.join("profile");
        std::fs::create_dir_all(&tools).unwrap();
        std::fs::create_dir_all(profile.join(".android")).unwrap();
        for name in ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll"] {
            std::fs::write(
                tools.join(name),
                b"MZ synthetic native fixture; never executed",
            )
            .unwrap();
        }
        std::fs::write(tools.join("source.properties"), b"Pkg.Revision=35.0.2\n").unwrap();
        let key = rsa::RsaPrivateKey::new(&mut rsa::rand_core::OsRng, 2048).unwrap();
        let pem = key.to_pkcs8_pem(LineEnding::LF).unwrap();
        std::fs::write(profile.join(".android/adbkey"), pem.as_bytes()).unwrap();
        std::fs::write(
            profile.join(".android/adbkey.pub"),
            b"synthetic public companion",
        )
        .unwrap();
        let runtime = runtime_at(&tools, &profile, Path::new(r"C:\Windows\System32")).unwrap();
        assert_eq!(
            runtime.review["publicKeySha256"],
            key_fingerprint(pem.as_bytes()).unwrap()
        );
        assert!(!runtime.review.to_string().contains("PRIVATE KEY"));
        assert!(std::fs::remove_file(profile.join(".android/adbkey")).is_err());
        assert!(std::fs::write(tools.join("adb.exe"), b"changed").is_err());
        drop(runtime);
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn automation_adb_restart_review_and_partial_outcomes_never_replay() {
        let current = json!({"revision":"a".repeat(64),"server":{"pid":1}});
        verify(
            &json!({"expectedRevision":"a".repeat(64)}),
            &current,
            Some(&current),
        )
        .unwrap();
        let mut changed = current.clone();
        changed["server"]["pid"] = json!(2);
        assert!(verify(&json!({}), &changed, Some(&current)).is_err());
        let mut stopped = 0;
        let mut started = 0;
        let result = transition(
            || {
                stopped += 1;
                Ok(false)
            },
            || {
                started += 1;
                panic!("uncertain stop must not start")
            },
        )
        .unwrap();
        assert_eq!(stopped, 1);
        assert_eq!(started, 0);
        assert_eq!(result["retrySafe"], false);
        assert!(transition(|| Ok(true), || Err("failed replacement".into())).is_err());
        let value = transition(|| Ok(true), || Ok(json!({"outcome":"restarted"}))).unwrap();
        assert_eq!(value["outcome"], "restarted");
    }
    #[test]
    fn automation_adb_restart_private_witness_and_held_authority() {
        assert_eq!(
            private_witness(b"fixture").unwrap(),
            private_witness(b"fixture").unwrap()
        );
        assert_ne!(private_witness(b"fixture").unwrap(), digest(b"fixture"));
        let dir =
            std::env::temp_dir().join(format!("spale-adb-authority-{}", crate::core::new_uuid()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("fixture");
        std::fs::write(&path, b"synthetic authority").unwrap();
        let held = Held::read(&path, 1024).unwrap();
        assert!(std::fs::write(&path, b"changed").is_err());
        assert!(std::fs::rename(&dir, dir.with_extension("moved")).is_err());
        assert!(!held
            .review(true)
            .unwrap()
            .to_string()
            .contains("synthetic authority"));
        drop(held);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
