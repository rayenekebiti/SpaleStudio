use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::Engine;
use std::path::{Path, PathBuf};

pub fn app_data_root() -> PathBuf {
    if let Ok(v) = std::env::var("APPDATA") {
        if !v.is_empty() {
            return PathBuf::from(v);
        }
    }
    PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
        .join("AppData")
        .join("Roaming")
}

pub fn user_data_path() -> PathBuf {
    app_data_root().join("spalestudio")
}

pub fn shared_dir() -> PathBuf {
    app_data_root().join("Spale")
}

pub fn dev_instance() -> bool {
    cfg!(debug_assertions)
}

pub fn instance_dir(shared: &Path) -> PathBuf {
    instance_dir_for(shared, dev_instance())
}

pub(crate) fn instance_dir_for(shared: &Path, dev: bool) -> PathBuf {
    if dev { shared.join("dev-instance") } else { shared.to_path_buf() }
}

pub fn bridge_dir() -> PathBuf {
    instance_dir(&user_data_path())
}

pub fn prune_webview_cache() {
    const CEILING: u64 = 300 * 1024 * 1024;

    fn weigh(dir: &Path, budget: u64) -> u64 {
        let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
        let mut total = 0u64;
        for e in rd.filter_map(Result::ok) {
            let Ok(meta) = e.metadata() else { continue };
            total += if meta.is_dir() { weigh(&e.path(), budget.saturating_sub(total)) } else { meta.len() };
            if total >= budget {
                return total;
            }
        }
        total
    }

    for name in ["Code Cache", "GPUCache"] {
        let dir = user_data_path().join(name);
        if !dir.is_dir() {
            continue;
        }
        if weigh(&dir, CEILING) >= CEILING {
            let _ = std::fs::remove_dir_all(&dir);
            println!("[cache] {name} was over {} MB and was cleared", CEILING / 1024 / 1024);
        }
    }
}


pub fn new_uuid() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        let t = now_ms() as u128;
        b.copy_from_slice(&(t.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407)).to_le_bytes());
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}



pub fn master_key_public() -> Option<[u8; 32]> {
    master_key()
}
pub(crate) fn master_key_existing() -> Option<[u8; 32]> {
    #[cfg(windows)] { master_key_at(&user_data_path().join("Local State"),false) }
    #[cfg(not(windows))] { None }
}

pub fn secure_store_exists() -> bool {
    user_data_path().join("secure.enc").is_file()
}

#[cfg(windows)]
fn master_key() -> Option<[u8; 32]> {
    master_key_at(&user_data_path().join("Local State"),true)
}
#[cfg(windows)]
fn master_key_at(path:&std::path::Path,create:bool) -> Option<[u8; 32]> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};

    let existing=if create {std::fs::read_to_string(path).ok()}else{
        use std::io::Read;
        let file=std::fs::File::open(path).ok()?;
        if file.metadata().ok()?.len()>2*1024*1024{return None;}
        let mut text=String::new();file.take(2*1024*1024+1).read_to_string(&mut text).ok()?;
        if text.len()>2*1024*1024{return None;}Some(text)
    };
    let mut json: serde_json::Value = existing
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if json.get("os_crypt").and_then(|o| o.get("encrypted_key")).and_then(|v| v.as_str()).is_none() {
        if !create {return None;}
        let wrapped = mint_master_key()?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&wrapped);
        if !json.is_object() {
            json = serde_json::json!({});
        }
        let os_crypt = json
            .as_object_mut()?
            .entry("os_crypt")
            .or_insert_with(|| serde_json::json!({}));
        if let Some(o) = os_crypt.as_object_mut() {
            o.insert("encrypted_key".to_string(), serde_json::Value::String(b64));
        }
        let _ = std::fs::create_dir_all(user_data_path());
        std::fs::write(&path, serde_json::to_string_pretty(&json).ok()?).ok()?;
    }
    let b64 = json.get("os_crypt")?.get("encrypted_key")?.as_str()?;
    let wrapped = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    if !wrapped.starts_with(b"DPAPI") {
        return None;
    }
    let mut blob = wrapped[5..].to_vec();
    let input = CRYPT_INTEGER_BLOB { cbData: blob.len() as u32, pbData: blob.as_mut_ptr() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(&input, None, None, None, None, 0, &mut output).ok()?;
    }
    let key = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
    }
    drop(blob);
    key.try_into().ok()
}

#[cfg(windows)]
fn mint_master_key() -> Option<Vec<u8>> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};

    let mut key = [0u8; 32];
    getrandom::fill(&mut key).ok()?;
    let input = CRYPT_INTEGER_BLOB { cbData: key.len() as u32, pbData: key.as_mut_ptr() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(&input, None, None, None, None, 0, &mut output).ok()?;
    }
    let blob = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
    }
    let mut wrapped = b"DPAPI".to_vec();
    wrapped.extend_from_slice(&blob);
    Some(wrapped)
}

pub fn read_secure_store() -> Option<serde_json::Map<String, serde_json::Value>> {
    let key = master_key()?;
    let raw = std::fs::read(user_data_path().join("secure.enc")).ok()?;
    if !raw.starts_with(b"v10") || raw.len() < 3 + 12 + 16 {
        return None;
    }
    let cipher = Aes256Gcm::new(<&Key<Aes256Gcm>>::from(&key));
    let plain = cipher
        .decrypt(<&Nonce<_>>::try_from(&raw[3..15]).ok()?, &raw[15..])
        .ok()?;
    match serde_json::from_slice::<serde_json::Value>(&plain) {
        Ok(serde_json::Value::Object(m)) => Some(m),
        _ => None,
    }
}

pub fn read_secure_store_existing() -> Option<serde_json::Map<String,serde_json::Value>> {
    read_secure_store_existing_at(&user_data_path())
}
fn read_secure_store_existing_at(directory:&Path) -> Option<serde_json::Map<String,serde_json::Value>> {
    use std::io::Read;
    #[cfg(windows)]let key=master_key_at(&directory.join("Local State"),false)?;
    #[cfg(not(windows))]let key=master_key()?;
    let file=std::fs::File::open(directory.join("secure.enc")).ok()?;
    if file.metadata().ok()?.len()>2*1024*1024{return None;}
    let mut raw=Vec::new();file.take(2*1024*1024+1).read_to_end(&mut raw).ok()?;
    if raw.len()>2*1024*1024||!raw.starts_with(b"v10")||raw.len()<31{return None;}
    let cipher=Aes256Gcm::new(<&Key<Aes256Gcm>>::from(&key));
    let plain=cipher.decrypt(<&Nonce<_>>::try_from(&raw[3..15]).ok()?,&raw[15..]).ok()?;
    match serde_json::from_slice::<serde_json::Value>(&plain).ok()?{serde_json::Value::Object(map)=>Some(map),_=>None}
}

#[cfg(all(test,windows))]mod automation_metadata_key_tests{
    #[test]fn automation_metadata_read_only_key_lookup_never_initializes_security_state(){
        let root=std::env::temp_dir().join(format!("spale-readonly-key-{}",super::new_uuid()));std::fs::create_dir(&root).unwrap();let path=root.join("Local State");
        assert!(super::master_key_at(&path,false).is_none());assert!(!path.exists());
        std::fs::write(&path,"{\"otherSetting\":true}").unwrap();assert!(super::master_key_at(&path,false).is_none());assert_eq!(std::fs::read_to_string(&path).unwrap(),"{\"otherSetting\":true}");std::fs::remove_dir_all(root).unwrap();
    }
    #[test]fn automation_metadata_absent_credentials_remain_absent_on_identity_store_read(){
        let root=std::env::temp_dir().join(format!("spale-absent-credentials-{}",super::new_uuid()));std::fs::create_dir(&root).unwrap();
        assert!(super::read_secure_store_existing_at(&root).is_none());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(),0);
        std::fs::write(root.join("Local State"),"{\"otherSetting\":true}").unwrap();
        assert!(super::read_secure_store_existing_at(&root).is_none());
        assert!(!root.join("secure.enc").exists());assert_eq!(std::fs::read_to_string(root.join("Local State")).unwrap(),"{\"otherSetting\":true}");
        std::fs::remove_dir_all(root).unwrap();
    }
}

pub fn safe_encrypt(plain: &str) -> Option<Vec<u8>> {
    let key = master_key()?;
    let mut nonce = [0u8; 12];
    if getrandom::fill(&mut nonce).is_err() {
        return None;
    }
    let cipher = Aes256Gcm::new(<&Key<Aes256Gcm>>::from(&key));
    let sealed = cipher.encrypt(<&Nonce<_>>::from(&nonce), plain.as_bytes()).ok()?;
    let mut out = Vec::with_capacity(3 + 12 + sealed.len());
    out.extend_from_slice(b"v10");
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Some(out)
}

pub fn safe_decrypt(raw: &[u8]) -> Option<String> {
    let key = master_key()?;
    decrypt_with_key(raw,&key)
}
pub fn safe_decrypt_existing(raw:&[u8])->Option<String>{
    #[cfg(windows)]let key=master_key_at(&user_data_path().join("Local State"),false)?;
    #[cfg(not(windows))]let key=master_key()?;
    decrypt_with_key(raw,&key)
}
fn decrypt_with_key(raw:&[u8],key:&[u8;32])->Option<String>{
    if !raw.starts_with(b"v10") || raw.len() < 3 + 12 + 16 {
        return None;
    }
    let cipher = Aes256Gcm::new(<&Key<Aes256Gcm>>::from(key));
    let plain = cipher.decrypt(<&Nonce<_>>::try_from(&raw[3..15]).ok()?, &raw[15..]).ok()?;
    String::from_utf8(plain).ok()
}


pub fn db_path() -> PathBuf {
    user_data_path().join("spalestudio.db")
}

fn rebuild_database() {
    match crate::schema::ensure_app_database() {
        Ok(n) => crate::logline(&format!("[db] the database was missing and was rebuilt ({n} steps)")),
        Err(e) => crate::logline(&format!("[db] the database is missing and could not be rebuilt: {e}")),
    }
}

pub fn db_open() -> Option<rusqlite::Connection> {
    let open = || {
        rusqlite::Connection::open_with_flags(
            db_path(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .ok()
    };
    let conn = match open() {
        Some(c) => c,
        None => {
            rebuild_database();
            open()?
        }
    };
    no_foreign_keys(&conn);
    Some(conn)
}

fn no_foreign_keys(conn: &rusqlite::Connection) {
    let _ = conn.execute_batch("PRAGMA foreign_keys = OFF;");
}

pub fn db_write<T>(f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T>) -> Option<T> {
    let open = || {
        rusqlite::Connection::open_with_flags(
            db_path(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .ok()
    };
    let conn = match open() {
        Some(c) => c,
        None => {
            rebuild_database();
            open()?
        }
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(3000));
    no_foreign_keys(&conn);
    f(&conn).ok()
}

pub fn db_rows(sql: &str) -> serde_json::Value {
    let Some(conn) = db_open() else {
        return serde_json::json!([]);
    };
    let Ok(mut stmt) = conn.prepare(sql) else {
        return serde_json::json!([]);
    };
    let names: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut out = Vec::new();
    if let Ok(mut rows) = stmt.query([]) {
        while let Ok(Some(r)) = rows.next() {
            let mut obj = serde_json::Map::new();
            for (i, name) in names.iter().enumerate() {
                let v = match r.get_ref(i) {
                    Ok(rusqlite::types::ValueRef::Null) => serde_json::Value::Null,
                    Ok(rusqlite::types::ValueRef::Integer(n)) => serde_json::json!(n),
                    Ok(rusqlite::types::ValueRef::Real(f)) => serde_json::json!(f),
                    Ok(rusqlite::types::ValueRef::Text(t)) => {
                        serde_json::json!(String::from_utf8_lossy(t))
                    }
                    Ok(rusqlite::types::ValueRef::Blob(_)) | Err(_) => serde_json::Value::Null,
                };
                obj.insert(name.clone(), v);
            }
            out.push(serde_json::Value::Object(obj));
        }
    }
    serde_json::Value::Array(out)
}


pub fn real_resolve_public(target: &str) -> PathBuf {
    let p = Path::new(target);
    let base = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_default().join(p)
    };
    let mut resolved = PathBuf::new();
    for c in base.components() {
        match c {
            std::path::Component::ParentDir => {
                resolved.pop();
            }
            std::path::Component::CurDir => {}
            other => resolved.push(other.as_os_str()),
        }
    }
    if let Ok(c) = dunce::canonicalize(&resolved) {
        return c;
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = resolved.clone();
    for _ in 0..64 {
        let parent = match cur.parent() {
            Some(p) if p != cur => p.to_path_buf(),
            _ => break,
        };
        if let Some(n) = cur.file_name() {
            tail.insert(0, n.to_os_string());
        }
        cur = parent;
        if let Ok(c) = dunce::canonicalize(&cur) {
            let mut out = c;
            for seg in &tail {
                out.push(seg);
            }
            return out;
        }
    }
    resolved
}

pub fn contains_public(root: &Path, target: &Path) -> bool {
    let norm = |p: &Path| -> Vec<String> {
        p.components()
            .map(|c| {
                let s = c.as_os_str().to_string_lossy().to_string();
                if cfg!(windows) { s.to_lowercase() } else { s }
            })
            .collect()
    };
    let (r, t) = (norm(root), norm(target));
    t.len() >= r.len() && r.iter().zip(t.iter()).all(|(a, b)| a == b)
}

/// SpaleStudio has no folder trust: it may read, write and run in any folder, except its own data
/// folder, where the secrets vault, keys and database are kept.
pub fn folder_open_to_run(target: &str) -> bool {
    if target.trim().is_empty() || target.contains('\0') {
        return false;
    }
    let resolved = real_resolve_public(target);
    let user_data = real_resolve_public(&user_data_path().to_string_lossy());
    !contains_public(&user_data, &resolved)
}

/// The error for a path inside SpaleStudio's own data folder.
pub const DATA_FOLDER_REFUSAL: &str = "Nothing runs in SpaleStudio's own data folder, where its keys and secrets are kept.";

/// A sanity guard, not a permission: true for a drive root, a UNC share root, the user's home or the folder
/// above it, and system/app-data folders. Callers use it so a project or memory root is never one of these.
pub fn is_drive_root_or_home(target: &str) -> bool {
    let norm = real_resolve_public(target);
    let s = norm.to_string_lossy().to_string();
    if s.is_empty() {
        return true;
    }
    if norm.parent().is_none() {
        return true;
    }
    let unc = s.replace('/', "\\");
    if let Some(rest) = unc.strip_prefix("\\\\") {
        let parts: Vec<&str> = rest.trim_end_matches('\\').split('\\').filter(|p| !p.is_empty()).collect();
        if parts.len() <= 2 {
            return true;
        }
    }
    let resolved = |p: &str| real_resolve_public(p).to_string_lossy().to_string();
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    if !home.is_empty() {
        let home_r = resolved(&home);
        if s.eq_ignore_ascii_case(&home_r) {
            return true;
        }
        if let Some(parent) = Path::new(&home_r).parent() {
            if s.eq_ignore_ascii_case(&parent.to_string_lossy()) {
                return true;
            }
        }
    }
    for var in [
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramData",
        "SystemRoot",
        "windir",
        "ProgramFiles",
        "ProgramFiles(x86)",
    ] {
        let Ok(raw) = std::env::var(var) else { continue };
        if raw.is_empty() {
            continue;
        }
        if contains_public(Path::new(&resolved(&raw)), Path::new(&s)) {
            return true;
        }
    }
    false
}


pub fn read_settings(user_id: Option<i64>) -> serde_json::Value {
    let dir = user_data_path();
    let candidates = match user_id {
        Some(id) => vec![dir.join(format!("settings_{id}.json")), dir.join("settings.json")],
        None => vec![dir.join("settings.json")],
    };
    for p in candidates {
        if let Ok(text) = std::fs::read_to_string(&p) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                return v;
            }
        }
    }
    serde_json::json!({})
}


pub fn drop_scrollback(project: &mut serde_json::Value) {
    let Some(terminals) = project.get_mut("terminals").and_then(|t| t.as_array_mut()) else {
        return;
    };
    for t in terminals {
        if let Some(obj) = t.as_object_mut() {
            obj.remove("scrollback");
        }
    }
}

pub fn now_iso() -> String {
    iso_days_from_now(0)
}

pub fn iso_days_from_now(days: i64) -> String {
    let modifier = format!("{days} days");
    db_open()
        .and_then(|c| {
            c.query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?1)",
                [&modifier],
                |r| r.get::<_, String>(0),
            )
            .ok()
        })
        .unwrap_or_default()
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn parse_iso_ms(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.len() < 20 || !trimmed.contains('T') {
        return None;
    }
    db_open().and_then(|c| {
        c.query_row(
            "SELECT CAST((julianday(?1) - 2440587.5) * 86400000 AS INTEGER)",
            [trimmed],
            |r| r.get::<_, Option<i64>>(0),
        )
        .ok()
        .flatten()
    })
}

#[cfg(test)]
mod dev_release_tests {
    use super::*;
    use serde_json::{json, Value};

    const PREFIX: &str = "spale-dev-release-";

    struct Profile { root: PathBuf }

    impl Profile {
        fn new() -> Self {
            let base = std::env::temp_dir().canonicalize().expect("a temp directory");
            let root = base.join(format!("{PREFIX}{}", new_uuid()));
            std::fs::create_dir_all(&root).unwrap();
            let profile = Profile { root };
            std::fs::create_dir_all(profile.user_data()).unwrap();
            std::fs::create_dir_all(profile.shared()).unwrap();
            for (path, text) in profile.release_files() {
                std::fs::write(path, text).unwrap();
            }
            profile
        }
        fn user_data(&self) -> PathBuf { self.root.join("spalestudio") }
        fn shared(&self) -> PathBuf { self.root.join("Spale") }
        fn release_files(&self) -> [(PathBuf, &'static str); 4] {
            [
                (self.user_data().join("agent-connection.json"), r#"{"version":1,"url":"http://127.0.0.1:50001","discovery":"release-nonce"}"#),
                (self.user_data().join("spale-connect.mjs"), "// the release's connect helper"),
                (self.user_data().join("spale-bus.mjs"), "// the release's bus helper"),
                (self.shared().join("studio-hook-status-endpoint.json"), r#"{"schema":1,"owner":"spalestudio","port":50003,"token":"release"}"#),
            ]
        }
        fn snapshot(&self) -> Vec<Vec<u8>> {
            self.release_files().iter().map(|(path, _)| std::fs::read(path).unwrap()).collect()
        }
        fn publish_as(&self, dev: bool) -> (PathBuf, PathBuf) {
            let bridge = instance_dir_for(&self.user_data(), dev);
            let status = instance_dir_for(&self.shared(), dev);
            crate::external_agents::publish(&bridge, 50002, "dev-nonce").unwrap();
            crate::agentbus::publish_helper(&bridge).unwrap();
            crate::hooks::publish_status_descriptor(&status, &json!({"schema":1,"owner":"spalestudio","port":50004,"token":"dev"})).unwrap();
            (bridge, status)
        }
    }

    impl Drop for Profile {
        fn drop(&mut self) {
            let Ok(base) = std::env::temp_dir().canonicalize() else { return };
            let Ok(path) = self.root.canonicalize() else { return };
            let ours = path.parent() == Some(base.as_path())
                && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(PREFIX));
            if ours { let _ = std::fs::remove_dir_all(&path); }
        }
    }

    #[test]
    fn repro_publishing_into_the_shared_folders_takes_over_all_four_release_files() {
        let profile = Profile::new();
        let before = profile.snapshot();
        profile.publish_as(false);
        let after = profile.snapshot();
        for (i, (path, _)) in profile.release_files().iter().enumerate() {
            assert_ne!(before[i], after[i], "{} was overwritten", path.display());
        }
        let locator: Value = serde_json::from_slice(&after[0]).unwrap();
        assert_eq!(locator["discovery"], "dev-nonce", "outside agents would now find the dev bus");
    }

    #[test]
    fn the_dev_instance_publishes_all_four_beside_the_release_and_never_over_it() {
        let profile = Profile::new();
        let before = profile.snapshot();
        let (bridge, status) = profile.publish_as(true);
        assert_eq!(profile.snapshot(), before, "the release's four files are byte for byte what it wrote");
        assert_eq!(bridge, profile.user_data().join("dev-instance"));
        assert_eq!(status, profile.shared().join("dev-instance"));
        let locator: Value = serde_json::from_str(&std::fs::read_to_string(bridge.join("agent-connection.json")).unwrap()).unwrap();
        assert_eq!(locator["url"], "http://127.0.0.1:50002");
        assert_eq!(locator["discovery"], "dev-nonce");
        assert!(bridge.join("spale-connect.mjs").is_file());
        assert!(std::fs::read(bridge.join("spale-bus.mjs")).unwrap().len() > 100, "the real embedded bus helper");
        let descriptor: Value = serde_json::from_str(&std::fs::read_to_string(status.join("studio-hook-status-endpoint.json")).unwrap()).unwrap();
        assert_eq!(descriptor["port"], 50004);
        let leftovers: Vec<_> = std::fs::read_dir(&status).unwrap().filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).collect();
        assert!(leftovers.is_empty(), "the descriptor is renamed into place whole");
    }

    #[test]
    fn every_published_path_follows_the_build_it_is_in() {
        assert_eq!(dev_instance(), cfg!(debug_assertions));
        let user_data = user_data_path();
        assert_eq!(bridge_dir(), instance_dir_for(&user_data, dev_instance()));
        assert_eq!(crate::external_agents::helper_path(), bridge_dir().join("spale-connect.mjs"));
        assert_eq!(crate::agentbus::helper_path(), bridge_dir().join("spale-bus.mjs"));
        assert_eq!(instance_dir(&shared_dir()), instance_dir_for(&shared_dir(), dev_instance()));
        let p = PathBuf::from("profile");
        assert_eq!(instance_dir_for(&p, false), p);
        assert_eq!(instance_dir_for(&p, true), p.join("dev-instance"));
    }

    #[test]
    fn drive_roots_home_and_system_folders_are_never_a_project_root() {
        assert!(is_drive_root_or_home(r"C:\"));
        assert!(is_drive_root_or_home(r"\\server\share"));
        assert!(is_drive_root_or_home(r"\\server\share\"));
        let home = std::env::var("USERPROFILE").unwrap();
        assert!(is_drive_root_or_home(&home), "home itself");
        assert!(is_drive_root_or_home(&format!(r"{home}\..")), "the folder above home");
        let appdata = std::env::var("APPDATA").unwrap();
        assert!(is_drive_root_or_home(&appdata));
        assert!(is_drive_root_or_home(&format!(r"{appdata}\Microsoft\Windows\Start Menu")));
        let windir = std::env::var("SystemRoot").unwrap();
        assert!(is_drive_root_or_home(&format!(r"{windir}\Temp")), "no door beside the wall");

        assert!(!is_drive_root_or_home(&format!(r"{home}\Documents")));
        assert!(!is_drive_root_or_home(&format!(r"{home}\code\thing")));
    }

    #[test]
    fn only_the_own_data_folder_is_closed_to_runs() {
        let udata = user_data_path().to_string_lossy().to_string();
        assert!(!folder_open_to_run(&udata));
        assert!(!folder_open_to_run(&format!(r"{udata}\secure.enc")));
        assert!(!folder_open_to_run(""));
        assert!(folder_open_to_run(&std::env::temp_dir().join("spale-open-probe").to_string_lossy()));
    }
}
