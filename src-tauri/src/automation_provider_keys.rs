use super::{Aead, Aes256Gcm, Key, KeyInit, Nonce};
use crate::automation_provider_settings::{fields, witness};
use serde_json::{json, Map, Value};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
};
const LIMIT: usize = 2 * 1024 * 1024;
struct KeyBytes([u8; 32]);
impl Drop for KeyBytes {
    fn drop(&mut self) {
        self.0.fill(0);
    }
}
struct Secret(String);
impl Drop for Secret {
    fn drop(&mut self) {
        unsafe {
            self.0.as_bytes_mut().fill(0);
        }
    }
}
struct Leaf {
    file: File,
    bytes: Vec<u8>,
    identity: Value,
}
fn identity(file: &File, directory: bool) -> Result<Value, String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Cannot inspect held provider storage")?;
    let meta = file
        .metadata()
        .map_err(|_| "Provider storage metadata unavailable")?;
    if meta.is_dir() != directory
        || (!directory && !meta.is_file())
        || info.dwFileAttributes & 0x400 != 0
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err("Provider storage requires regular, nonlinked files and folders".into());
    }
    Ok(json!([
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        meta.len()
    ]))
}
fn pin_parents(path: &Path) -> Result<Vec<File>, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut parents = Vec::new();
    for path in path
        .ancestors()
        .skip(1)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        let f = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x02000000 | 0x00200000)
            .open(path)
            .map_err(|_| "Provider storage parent is busy or unavailable")?;
        identity(&f, true)?;
        parents.push(f);
    }
    Ok(parents)
}
fn leaf(path: &Path, replace: bool) -> Result<Leaf, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut options = OpenOptions::new();
    options.read(true).share_mode(1).custom_flags(0x00200000);
    if replace {
        options.access_mode(0x80000000 | 0x00010000);
    }
    let mut file=options.open(path).map_err(|_|"Existing encrypted provider storage is required and must be available; complete encryption setup in the app first")?;
    let id = identity(&file, false)?;
    if file
        .metadata()
        .map_err(|_| "Cannot read provider storage size")?
        .len()
        > LIMIT as u64
    {
        return Err("Provider encrypted storage exceeds 2 MiB".into());
    }
    let mut bytes = Vec::new();
    (&mut file)
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read held provider storage")?;
    if bytes.len() > LIMIT {
        return Err("Provider encrypted storage exceeds 2 MiB".into());
    }
    Ok(Leaf {
        file,
        bytes,
        identity: id,
    })
}
fn decrypt(bytes: &[u8], key: &KeyBytes) -> Result<Map<String, Value>, String> {
    if bytes.len() < 31 || bytes.len() > LIMIT || !bytes.starts_with(b"v10") {
        return Err("Existing encrypted provider storage is invalid; it was preserved".into());
    }
    let cipher = Aes256Gcm::new(<&Key<Aes256Gcm>>::from(&key.0));
    let mut plain = cipher
        .decrypt(
            <&Nonce<_>>::try_from(&bytes[3..15]).map_err(|_| "Invalid provider nonce")?,
            &bytes[15..],
        )
        .map_err(|_| "Existing provider storage cannot be decrypted; it was preserved")?;
    let result = serde_json::from_slice::<Value>(&plain)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .ok_or("Provider storage is not an object; it was preserved".into());
    plain.fill(0);
    result
}
fn encrypt(map: &Map<String, Value>, key: &KeyBytes) -> Result<Vec<u8>, String> {
    let mut plain = serde_json::to_vec(map).map_err(|_| "Cannot encode provider storage")?;
    if plain.len() > LIMIT - 31 {
        plain.fill(0);
        return Err("Provider encrypted storage exceeds 2 MiB".into());
    }
    let mut nonce = [0; 12];
    if getrandom::fill(&mut nonce).is_err() {
        plain.fill(0);
        return Err("Provider encryption randomness unavailable".into());
    }
    let cipher = Aes256Gcm::new(<&Key<Aes256Gcm>>::from(&key.0));
    let sealed = cipher.encrypt(<&Nonce<_>>::from(&nonce), plain.as_slice());
    plain.fill(0);
    let sealed = sealed.map_err(|_| "Cannot encrypt provider storage")?;
    let mut bytes = b"v10".to_vec();
    bytes.extend_from_slice(&nonce);
    bytes.extend_from_slice(&sealed);
    Ok(bytes)
}
fn input<'a>(name: &str, v: &'a Value) -> Result<(&'a str, &'a str), String> {
    let keys = match name {
        "settings_provider_key_plan" => vec!["name", "action"],
        "settings_provider_key_apply" => vec!["name", "action", "expectedRevision"],
        _ => return Err("Unsupported provider key operation".into()),
    };
    fields(v, &keys)?;
    let slot = v["name"]
        .as_str()
        .filter(|s| super::KNOWN.contains(s))
        .ok_or("Only the two named AI API key slots are supported")?;
    let action = v["action"]
        .as_str()
        .filter(|s| ["replace", "delete"].contains(s))
        .ok_or("Select replacement or deletion of the named key")?;
    Ok((slot, action))
}
struct Capture {
    _parents: Vec<File>,
    _state: Leaf,
    source: Leaf,
    path: PathBuf,
    key: KeyBytes,
    map: Map<String, Value>,
    uid: Option<i64>,
    review: Value,
}
fn capture_at(
    name: &str,
    v: &Value,
    dir: &Path,
    uid: Option<i64>,
    binding: &str,
    get_key: impl FnOnce() -> Option<[u8; 32]>,
) -> Result<Capture, String> {
    let (slot, action) = input(name, v)?;
    let path = dir.join("secure.enc");
    let parents = pin_parents(&path)?;
    let state = leaf(&dir.join("Local State"), false)?;
    let source = leaf(&path, name == "settings_provider_key_apply")?;
    let key=KeyBytes(get_key().ok_or("An existing validated OS-encrypted master key is required; this action does not initialize encryption")?);
    let map = decrypt(&source.bytes, &key)?;
    let old = map.get(&super::storage_key(slot));
    if old.is_some_and(|v| !v.is_string()) {
        return Err(
            "The selected stored provider key has an invalid type; it was preserved".into(),
        );
    }
    let present = old.and_then(Value::as_str).is_some_and(|s| !s.is_empty());
    let mut review = json!({"name":slot,"action":action,"status":if present{"set"}else{"unset"},"accountId":uid,"scope":"This computer's existing encrypted SpaleStudio profile store, shared across projects and accounts in this OS profile", "keyEntry":if action=="replace"{"The human enters a replacement in one masked native dialog after action approval. No value is accepted from or returned to the automation client."}else{"Remove only the selected active key slot; no secret entry."},"persistent":true,"providerExecuted":false,"effect":"Preserve every unrelated encrypted value and the original file access permissions. A unique adjacent encrypted recovery copy is retained, including the former key and other original values; deletion removes the active slot but does not erase that recovery copy. No plaintext file, credential probe, provider request, OS credential-manager entry or encryption initialization. Existing requests and previously retrieved keys are not recalled.","limits":{"storageBytes":LIMIT,"replacementUtf8Bytes":512}});
    review["revision"] = json!(witness(
        &serde_json::to_vec(&json!([
            review,
            binding,
            source.identity,
            state.identity,
            witness(&source.bytes)?,
            witness(&state.bytes)?
        ]))
        .unwrap()
    )?);
    if name == "settings_provider_key_apply" && v["expectedRevision"] != review["revision"] {
        return Err(
            "Provider key storage, selected action or account changed; read a new key plan".into(),
        );
    }
    Ok(Capture {
        _parents: parents,
        _state: state,
        source,
        path,
        key,
        map,
        uid,
        review,
    })
}
fn capture(name: &str, v: &Value) -> Result<Capture, String> {
    capture_at(
        name,
        v,
        &crate::core::user_data_path(),
        crate::automation_provider_settings::account()?,
        &crate::automation_provider_settings::binding()?,
        crate::core::master_key_existing,
    )
}
pub fn preflight(name: &str, v: &Value) -> Result<Value, String> {
    let _guard = super::SECURE_WRITE_LOCK
        .lock()
        .map_err(|_| "Provider storage is busy")?;
    Ok(capture(name, v)?.review)
}
fn validate_secret(value: String) -> Result<Secret, String> {
    let original = Secret(value);
    let trimmed = original.0.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || trimmed.chars().any(char::is_control) {
        return Err(
            "Replacement key must contain 1 to 512 UTF-8 bytes without control characters".into(),
        );
    }
    Ok(Secret(trimmed.to_owned()))
}
fn prompt(slot: &str) -> Result<Option<Secret>, String> {
    use std::ffi::c_void;
    #[repr(C)]
    struct Info {
        size: u32,
        parent: *mut c_void,
        message: *const u16,
        caption: *const u16,
        banner: *mut c_void,
    }
    #[link(name = "Credui")]
    unsafe extern "system" {
        fn CredUIPromptForCredentialsW(
            info: *const Info,
            target: *const u16,
            reserved: *mut c_void,
            error: u32,
            user: *mut u16,
            user_len: u32,
            password: *mut u16,
            password_len: u32,
            save: *mut i32,
            flags: u32,
        ) -> u32;
    }
    struct Words(Vec<u16>);
    impl Drop for Words {
        fn drop(&mut self) {
            self.0.fill(0);
        }
    }
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let message=wide(&format!("Enter the replacement {slot} in the password field. It will be saved encrypted for this OS profile; no key is sent to the automation client. Cancel keeps the existing key."));
    let caption = wide("SpaleStudio: replace API key");
    let target = wide(&format!("SpaleStudio-API-key-{}", crate::core::new_uuid()));
    let mut user = vec![0u16; 128];
    let label = wide(slot);
    user[..label.len()].copy_from_slice(&label);
    let mut password = Words(vec![0; 513]);
    let mut save = 0;
    let info = Info {
        size: std::mem::size_of::<Info>() as u32,
        parent: std::ptr::null_mut(),
        message: message.as_ptr(),
        caption: caption.as_ptr(),
        banner: std::ptr::null_mut(),
    };
    match unsafe {
        CredUIPromptForCredentialsW(
            &info,
            target.as_ptr(),
            std::ptr::null_mut(),
            0,
            user.as_mut_ptr(),
            user.len() as u32,
            password.0.as_mut_ptr(),
            password.0.len() as u32,
            &mut save,
            0x2 | 0x8 | 0x80 | 0x40000 | 0x100000,
        )
    } {
        0 => {
            let end = password
                .0
                .iter()
                .position(|v| *v == 0)
                .ok_or("Replacement key exceeds the native entry limit")?;
            Ok(Some(validate_secret(
                String::from_utf16(&password.0[..end])
                    .map_err(|_| "Invalid replacement key text")?,
            )?))
        }
        1223 => Ok(None),
        _ => Err("Native masked key entry was unavailable; the stored key was preserved".into()),
    }
}
fn publish(
    source: &File,
    path: &Path,
    bytes: &[u8],
    active: impl Fn() -> bool,
) -> Result<Value, String> {
    let parent = path.parent().ok_or("Provider storage parent missing")?;
    let id = crate::core::new_uuid();
    let stage_path = parent.join(format!("secure.enc.reviewed-{id}.pending"));
    let recovery = parent.join(format!("secure.enc.reviewed-{id}.recovery"));
    let stage = crate::addons_hooks::automation::create_stage_preserving_acl_bytes(
        &stage_path,
        bytes,
        Some(source),
    )?;
    if !active() {
        let _ = crate::automation_skills_local::discard_held(&stage);
        return Err("Provider action ended before publication; stored keys were preserved".into());
    }
    if crate::automation_skills_local::rename_held(
        source,
        recovery.file_name().ok_or("Invalid recovery name")?,
    )
    .is_err()
    {
        let _ = crate::automation_skills_local::discard_held(&stage);
        return Err(
            "Provider storage changed before publication; stored keys were preserved".into(),
        );
    }
    if crate::automation_skills_local::rename_held(
        &stage,
        path.file_name().ok_or("Invalid secure store name")?,
    )
    .is_err()
    {
        let restored = crate::automation_skills_local::rename_held(
            source,
            path.file_name().ok_or("Invalid secure store name")?,
        )
        .is_ok();
        let _ = crate::automation_skills_local::discard_held(&stage);
        return Ok(
            json!({"saved":false,"partial":!restored,"restored":restored,"recoveryPath":if restored{Value::Null}else{json!(recovery)},"automaticRetry":false}),
        );
    }
    let valid = stage
        .metadata()
        .is_ok_and(|m| m.len() == bytes.len() as u64);
    Ok(json!({"saved":true,"partial":!valid,"recoveryPath":recovery,"automaticRetry":false}))
}
pub fn execute(name: &str, v: &Value, approved: &Value, session: &str) -> Result<Value, String> {
    let uid = {
        let _guard = super::SECURE_WRITE_LOCK
            .lock()
            .map_err(|_| "Provider storage is busy")?;
        let c = capture(name, v)?;
        if c.review != *approved {
            return Err("Provider key review changed before execution".into());
        }
        if name == "settings_provider_key_plan" {
            return Ok(c.review);
        }
        c.uid
    };
    let active = || {
        crate::automation::native_action_active(session)
            && crate::data::current_user_id_existing().ok() == Some(uid)
    };
    if !active() {
        return Err("Provider authorization or account ended before key entry".into());
    }
    let (slot, action) = input(name, v)?;
    let secret = if action == "replace" {
        let Some(secret) = prompt(slot)? else {
            return Ok(json!({"saved":false,"cancelled":true,"name":slot,"rendererApplied":false}));
        };
        Some(secret)
    } else {
        None
    };
    if !active() {
        return Err(
            "Provider authorization ended during key entry; stored keys were preserved".into(),
        );
    }
    let _guard = super::SECURE_WRITE_LOCK
        .lock()
        .map_err(|_| "Provider storage is busy")?;
    let mut c = capture(name, v)?;
    if c.review != *approved {
        return Err("Provider storage changed during key entry; stored keys were preserved".into());
    }
    if let Some(secret) = secret {
        c.map.insert(super::storage_key(slot), json!(secret.0));
    } else {
        c.map.remove(&super::storage_key(slot));
    }
    let bytes = encrypt(&c.map, &c.key)?;
    let mut result = publish(&c.source.file, &c.path, &bytes, active)?;
    result["name"] = json!(slot);
    result["status"] = if result["saved"] == true {
        json!(if action == "replace" { "set" } else { "unset" })
    } else if result["partial"] == true && result["restored"] != true {
        Value::Null
    } else {
        c.review["status"].clone()
    };
    result["persistent"] = json!(true);
    result["providerExecuted"] = json!(false);
    result["rendererApplied"] = Value::Null;
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn temp() -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "spale-provider-key-fixture-{}",
            crate::core::new_uuid()
        ));
        std::fs::create_dir(&p).unwrap();
        p
    }
    #[test]
    fn automation_provider_key_closed_slots_and_no_secret_input() {
        assert!(input(
            "settings_provider_key_plan",
            &json!({"name":"pluginKey:arbitrary","action":"replace"})
        )
        .is_err());
        assert!(input("settings_provider_key_apply",&json!({"name":"openaiApiKey","action":"replace","expectedRevision":"x","value":"forbidden"})).is_err());
        for s in ["", " ", "x\ny"] {
            assert!(validate_secret(s.into()).is_err());
        }
        assert!(validate_secret("x".repeat(513)).is_err());
    }
    #[test]
    fn automation_provider_key_cipher_roundtrip_preserves_other_auth() {
        let key = KeyBytes([7; 32]);
        let map =
            json!({"session":"fixture-auth","spaleSecure:anthropicApiKey":"fixture-original"})
                .as_object()
                .unwrap()
                .clone();
        let a = encrypt(&map, &key).unwrap();
        let b = encrypt(&map, &key).unwrap();
        assert_ne!(a, b);
        assert_eq!(decrypt(&a, &key).unwrap(), map);
        assert!(decrypt(&a, &KeyBytes([8; 32])).is_err());
        assert!(!String::from_utf8_lossy(&a).contains("fixture-original"));
    }
    #[test]
    fn automation_provider_key_review_binds_source_account_without_secret_projection() {
        let p = temp();
        std::fs::write(p.join("Local State"), "fixture-wrapped-key-metadata").unwrap();
        std::fs::write(
            p.join("secure.enc"),
            encrypt(
                json!({"spaleSecure:openaiApiKey":"fixture-hidden","session":"fixture-other"})
                    .as_object()
                    .unwrap(),
                &KeyBytes([7; 32]),
            )
            .unwrap(),
        )
        .unwrap();
        let v = json!({"name":"openaiApiKey","action":"delete"});
        let c = capture_at(
            "settings_provider_key_plan",
            &v,
            &p,
            Some(1),
            "fixture-account",
            || Some([7; 32]),
        )
        .unwrap();
        assert_eq!(c.review["status"], "set");
        assert!(!c.review.to_string().contains("fixture-hidden"));
        let r = c.review["revision"].clone();
        drop(c);
        assert!(capture_at(
            "settings_provider_key_apply",
            &json!({"name":"openaiApiKey","action":"delete","expectedRevision":r}),
            &p,
            Some(2),
            "fixture-account",
            || Some([7; 32])
        )
        .is_err());
        assert!(capture_at(
            "settings_provider_key_plan",
            &v,
            &p,
            Some(1),
            "fixture-account",
            || None
        )
        .is_err());
        std::fs::remove_dir_all(p).unwrap();
    }
    #[test]
    fn automation_provider_key_publication_preserves_encrypted_recovery_and_revocation() {
        let p = temp();
        let path = p.join("secure.enc");
        std::fs::write(&path, b"fixture-old-encrypted").unwrap();
        let parents = pin_parents(&path).unwrap();
        let old = leaf(&path, true).unwrap();
        assert!(publish(&old.file, &path, b"fixture-new-encrypted", || false).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"fixture-old-encrypted");
        let result = publish(&old.file, &path, b"fixture-new-encrypted", || true).unwrap();
        assert_eq!(result["saved"], true);
        assert_eq!(std::fs::read(&path).unwrap(), b"fixture-new-encrypted");
        assert_eq!(
            std::fs::read(result["recoveryPath"].as_str().unwrap()).unwrap(),
            b"fixture-old-encrypted"
        );
        drop(old);
        drop(parents);
        std::fs::remove_dir_all(p).unwrap();
    }
    #[test]
    fn automation_provider_key_missing_store_never_initializes() {
        let p = temp();
        let before = std::fs::read_dir(&p).unwrap().count();
        assert!(capture_at(
            "settings_provider_key_plan",
            &json!({"name":"openaiApiKey","action":"replace"}),
            &p,
            None,
            "fixture-account",
            || panic!("must not reach crypto when files absent")
        )
        .is_err());
        assert_eq!(std::fs::read_dir(&p).unwrap().count(), before);
        std::fs::remove_dir_all(p).unwrap();
    }
}
