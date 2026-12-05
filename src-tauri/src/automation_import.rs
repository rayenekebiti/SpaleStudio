use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

const LIMIT: u64 = 256 * 1024 * 1024;
const CHUNK: usize = 64 * 1024;
const IDLE_MS: u64 = 15 * 60 * 1000;
struct Transfer {
    session: String,
    root: String,
    path: PathBuf,
    length: u64,
    expected: String,
    file: fs::File,
    written: u64,
    hasher: Sha256,
    chunks: BTreeMap<u64, String>,
    touched: u64,
    failed: bool,
}
fn transfers() -> &'static Mutex<BTreeMap<String, Transfer>> {
    static STATE: OnceLock<Mutex<BTreeMap<String, Transfer>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(BTreeMap::new()))
}
fn live_sessions() -> &'static Mutex<BTreeSet<String>> {
    static LIVE: OnceLock<Mutex<BTreeSet<String>>> = OnceLock::new();
    LIVE.get_or_init(|| Mutex::new(BTreeSet::new()))
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn hex(data: impl AsRef<[u8]>) -> String {
    data.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}
fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing import {key}"))
}
fn sha(input: &Value, key: &str) -> Result<String, String> {
    let value = field(input, key)?;
    if value.len() != 64 || !value.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Import requires an exact SHA-256".into());
    }
    Ok(value.to_ascii_lowercase())
}
fn new_path(path: &Path) -> Result<(), String> {
    if fs::symlink_metadata(path).is_ok() {
        return Err("Import destination already exists; choose a new filename".into());
    }
    if !path.parent().is_some_and(Path::is_dir) {
        return Err("Import destination parent must already exist".into());
    }
    Ok(())
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "file_import_begin"
            | "file_import_chunk"
            | "file_import_status"
            | "file_import_finish"
            | "file_import_cancel"
    )
}
pub fn validate(name: &str, input: &Value, root: &str) -> Result<(), String> {
    if !handles(name) {
        return Err("Unsupported streamed import operation".into());
    }
    if name == "file_import_begin" {
        let path = field(input, "path")?;
        crate::automation::check_path(path, root)?;
        new_path(Path::new(path))?;
        input["length"]
            .as_u64()
            .filter(|n| *n <= LIMIT)
            .ok_or("Import exceeds 256 MiB")?;
        sha(input, "sha256")?;
    } else {
        let id = field(input, "transferId")?;
        if id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("Invalid import transfer identity".into());
        }
        if name == "file_import_chunk" {
            chunk(input)?;
        }
    }
    Ok(())
}
fn chunk(input: &Value) -> Result<(u64, Vec<u8>, String), String> {
    let offset = input["offset"]
        .as_u64()
        .filter(|n| *n < LIMIT)
        .ok_or("Invalid import chunk offset")?;
    let encoded = field(input, "dataBase64")?;
    if encoded.len() > 87384 {
        return Err("Import chunk exceeds 64 KiB".into());
    }
    let data = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "Import chunk must be standard base64")?;
    if data.is_empty() || data.len() > CHUNK {
        return Err("Import chunks require 1 to 65536 bytes".into());
    }
    let expected = sha(input, "sha256")?;
    if hex(Sha256::digest(&data)) != expected {
        return Err("Import chunk SHA-256 does not match its bytes".into());
    }
    Ok((offset, data, expected))
}
fn review_begin(input: &Value, root: &str) -> Value {
    json!({"path":input["path"],"root":root,"length":input["length"],"sha256":input["sha256"].as_str().unwrap().to_ascii_lowercase(),"chunkBytes":CHUNK,"idleExpiryMinutes":15,"publication":"new-file-only; separately confirmed finish"})
}
fn owned<'a>(
    all: &'a BTreeMap<String, Transfer>,
    session: &str,
    input: &Value,
    root: &str,
) -> Result<&'a Transfer, String> {
    all.get(field(input, "transferId")?)
        .filter(|t| {
            t.session == session && t.root == root && now().saturating_sub(t.touched) < IDLE_MS
        })
        .ok_or("Import is unknown, expired or owned by another session".into())
}
fn review_transfer(t: &Transfer, name: &str, input: &Value) -> Result<Value, String> {
    let mut review = json!({"transferId":input["transferId"],"path":t.path,"length":t.length,"sha256":t.expected});
    if name == "file_import_chunk" {
        if t.failed {
            return Err("Import staging failed; cancel this transfer".into());
        }
        let (offset, data, hash) = chunk(input)?;
        let duplicate = t.chunks.get(&offset).is_some_and(|old| old == &hash);
        if !duplicate
            && (offset != t.written
                || data.len() as u64 != (t.length - t.written).min(CHUNK as u64))
        {
            return Err("Import chunks must be contiguous exact 64 KiB blocks except the final block; request file_import_status".into());
        }
        review["offset"] = json!(offset);
        review["chunkSha256"] = json!(hash);
        review["chunkBytes"] = json!(data.len());
    }
    if name == "file_import_finish" {
        if t.failed || t.written != t.length || hex(t.hasher.clone().finalize()) != t.expected {
            return Err("Import is incomplete or its complete SHA-256 does not match; cancel incorrect uploads".into());
        }
        new_path(&t.path)?;
    }
    Ok(review)
}
pub fn preflight(session: &str, name: &str, input: &Value, root: &str) -> Result<Value, String> {
    validate(name, input, root)?;
    let all = transfers().lock().unwrap();
    if name == "file_import_begin" {
        let length = input["length"].as_u64().unwrap();
        if all.len() >= 2 || all.values().map(|t| t.length).sum::<u64>() + length > LIMIT {
            return Err("At most two imports totaling 256 MiB may be staged; finish or cancel an existing transfer".into());
        }
        live_sessions().lock().unwrap().insert(session.into());
        return Ok(review_begin(input, root));
    }
    let t = owned(&all, session, input, root)?;
    if !matches!(name, "file_import_cancel" | "file_import_status") {
        crate::automation::check_path(&t.path.to_string_lossy(), root)?;
    }
    review_transfer(t, name, input)
}
fn staging() -> Result<(String, fs::File), String> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| "Secure import identity unavailable")?;
        let id = hex(bytes);
        let parent = std::env::temp_dir();
        let _parents = crate::automation_browser::lock_directory(&parent)?;
        let path = parent.join(format!("spale-import-{id}.tmp"));
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(0x04000000 | 0x00200000)
            .open(path)
            .map_err(|_| "Cannot create exclusive temporary import staging")?;
        Ok((id, file))
    }
    #[cfg(not(windows))]
    {
        Err("Secure staged imports are available on Windows only".into())
    }
}
fn progress(id: &str, t: &Transfer) -> Value {
    json!({"transferId":id,"path":t.path,"length":t.length,"sha256":t.expected,"received":t.written,"nextOffset":t.written,"chunkBytes":CHUNK,"ready":!t.failed&&t.written==t.length&&hex(t.hasher.clone().finalize())==t.expected,"failed":t.failed,"expiresAt":t.touched.saturating_add(IDLE_MS)})
}
fn append(t: &mut Transfer, input: &Value) -> Result<Value, String> {
    review_transfer(t, "file_import_chunk", input)?;
    let (offset, data, hash) = chunk(input)?;
    let duplicate = t.chunks.contains_key(&offset);
    if !duplicate {
        if t.file
            .seek(SeekFrom::Start(offset))
            .and_then(|_| t.file.write_all(&data))
            .is_err()
        {
            t.failed = true;
            return Err("Import staging write failed; cancel this transfer".into());
        }
        t.hasher.update(&data);
        t.written += data.len() as u64;
        t.chunks.insert(offset, hash);
    }
    t.touched = now();
    let mut result = progress(field(input, "transferId")?, t);
    result["duplicate"] = json!(duplicate);
    Ok(result)
}
fn publish(
    t: &mut Transfer,
    recheck: impl FnOnce() -> Result<(), String>,
) -> Result<Value, String> {
    let _parents = crate::automation_browser::lock_directory(
        t.path.parent().ok_or("Import destination has no parent")?,
    )?;
    recheck()?;
    new_path(&t.path)?;
    t.file.sync_all().map_err(|_| "Cannot sync staged import")?;
    t.file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot read staged import")?;
    let mut dest = crate::automation_browser::create_new_file(&t.path)
        .map_err(|_| "Cannot reserve new import destination")?;
    let copy = (|| -> std::io::Result<()> {
        let mut left = t.length;
        let mut buffer = [0u8; CHUNK];
        while left > 0 {
            let n = (left as usize).min(buffer.len());
            t.file.read_exact(&mut buffer[..n])?;
            dest.write_all(&buffer[..n])?;
            left -= n as u64;
        }
        dest.sync_all()
    })();
    if copy.is_err() {
        t.failed = true;
        return Err(format!("Import publication failed; the new partial file at {} was retained for inspection. Staging remains until cancel or expiry; do not retry to another filename without review.",t.path.display()));
    }
    Ok(json!({"path":t.path,"bytes":t.length,"sha256":t.expected,"published":true}))
}
pub fn execute(session: &str, name: &str, input: &Value, root: &str) -> Result<Value, String> {
    validate(name, input, root)?;
    let mut all = transfers().lock().unwrap();
    if name == "file_import_begin" {
        if !live_sessions().lock().unwrap().contains(session) {
            return Err("Import session was revoked before staging began".into());
        }
        let length = input["length"].as_u64().unwrap();
        if all.len() >= 2 || all.values().map(|t| t.length).sum::<u64>() + length > LIMIT {
            return Err(
                "Import staging capacity changed; finish or cancel an existing transfer".into(),
            );
        }
        let (id, file) = staging()?;
        let t = Transfer {
            session: session.into(),
            root: root.into(),
            path: PathBuf::from(field(input, "path")?),
            length,
            expected: sha(input, "sha256")?,
            file,
            written: 0,
            hasher: Sha256::new(),
            chunks: BTreeMap::new(),
            touched: now(),
            failed: false,
        };
        let result = progress(&id, &t);
        all.insert(id, t);
        return Ok(result);
    }
    let id = field(input, "transferId")?;
    review_transfer(owned(&all, session, input, root)?, name, input)?;
    if name == "file_import_cancel" {
        all.remove(id);
        return Ok(json!({"transferId":id,"cancelled":true}));
    }
    let t = all.get_mut(id).unwrap();
    match name {
        "file_import_status" => Ok(progress(id, t)),
        "file_import_chunk" => append(t, input),
        "file_import_finish" => {
            let path = t.path.to_string_lossy().into_owned();
            let result = publish(t, || crate::automation::check_path(&path, root))?;
            all.remove(id);
            Ok(result)
        }
        _ => Err("Unsupported streamed import operation".into()),
    }
}
pub fn revoke_session(session: &str) {
    let mut all = transfers().lock().unwrap();
    live_sessions().lock().unwrap().remove(session);
    all.retain(|_, t| t.session != session);
}
pub fn prune(at: u64) {
    transfers()
        .lock()
        .unwrap()
        .retain(|_, t| at.saturating_sub(t.touched) < IDLE_MS);
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    fn fixture(data: &[u8]) -> (PathBuf, Transfer) {
        let dir =
            std::env::temp_dir().join(format!("spale-import-fixture-{}", crate::core::new_uuid()));
        fs::create_dir(&dir).unwrap();
        let (_, mut file) = staging().unwrap();
        file.write_all(data).unwrap();
        let mut hasher = Sha256::new();
        hasher.update(data);
        let t = Transfer {
            session: "owner".into(),
            root: dir.to_string_lossy().into_owned(),
            path: dir.join("new.bin"),
            length: data.len() as u64,
            expected: hex(Sha256::digest(data)),
            file,
            written: data.len() as u64,
            hasher,
            chunks: BTreeMap::new(),
            touched: now(),
            failed: false,
        };
        (dir, t)
    }
    #[test]
    fn automation_import_chunks_bind_exact_offset_size_hash_and_owner() {
        let data = vec![42; CHUNK];
        let (dir, mut t) = fixture(&data);
        t.length = (CHUNK + 3) as u64;
        t.written = 0;
        t.hasher = Sha256::new();
        let id = "a".repeat(64);
        let mut input = json!({"transferId":id,"offset":0,"dataBase64":base64::engine::general_purpose::STANDARD.encode(&data),"sha256":hex(Sha256::digest(&data))});
        review_transfer(&t, "file_import_chunk", &input).unwrap();
        input["offset"] = json!(1);
        assert!(review_transfer(&t, "file_import_chunk", &input).is_err());
        input["offset"] = json!(0);
        input["sha256"] = json!("0".repeat(64));
        assert!(chunk(&input).is_err());
        input["sha256"] = json!(hex(Sha256::digest(&data)));
        assert_eq!(append(&mut t, &input).unwrap()["duplicate"], false);
        assert_eq!(append(&mut t, &input).unwrap()["duplicate"], true);
        assert_eq!(t.written, CHUNK as u64);
        let mut complete = data.clone();
        complete.extend_from_slice(b"end");
        t.expected = hex(Sha256::digest(&complete));
        let final_chunk = json!({"transferId":id,"offset":CHUNK,"dataBase64":base64::engine::general_purpose::STANDARD.encode(b"end"),"sha256":hex(Sha256::digest(b"end"))});
        assert_eq!(append(&mut t, &final_chunk).unwrap()["ready"], true);
        t.file.seek(SeekFrom::Start(0)).unwrap();
        let mut received = Vec::new();
        t.file.read_to_end(&mut received).unwrap();
        assert_eq!(received, complete);
        let mut map = BTreeMap::new();
        map.insert(id.clone(), t);
        assert!(owned(&map, "other", &input, &dir.to_string_lossy()).is_err());
        assert!(owned(&map, "owner", &input, &dir.to_string_lossy()).is_ok());
        map.get_mut(&id).unwrap().touched = 0;
        assert!(owned(&map, "owner", &input, &dir.to_string_lossy()).is_err());
        drop(map);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_import_new_publication_preserves_existing_files_and_staging_identity() {
        let data = vec![17; 2 * CHUNK + 123];
        let (dir, mut t) = fixture(&data);
        let review = json!({"transferId":"a".repeat(64)});
        review_transfer(&t, "file_import_finish", &review).unwrap();
        assert!(publish(&mut t, || Err("revoked scope".into())).is_err());
        assert!(!t.path.exists());
        assert_eq!(publish(&mut t, || Ok(())).unwrap()["bytes"], data.len());
        assert_eq!(fs::read(&t.path).unwrap(), data);
        assert!(publish(&mut t, || Ok(())).is_err());
        assert_eq!(fs::read(&t.path).unwrap(), data);
        drop(t);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_import_staging_is_exclusive_deleted_on_close_and_hash_checked() {
        let (id, mut file) = staging().unwrap();
        let path = std::env::temp_dir().join(format!("spale-import-{id}.tmp"));
        file.write_all(b"private staging").unwrap();
        assert!(fs::read(&path).is_err());
        assert!(fs::rename(&path, path.with_extension("other")).is_err());
        drop(file);
        assert!(!path.exists());
        let (dir, mut t) = fixture(b"data");
        t.expected = "0".repeat(64);
        assert!(review_transfer(
            &t,
            "file_import_finish",
            &json!({"transferId":"a".repeat(64)})
        )
        .is_err());
        assert!(!t.path.exists());
        drop(t);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_import_revocation_and_expiry_drop_only_owned_staging() {
        let (dir, mut t) = fixture(b"staged");
        let (id, file) = staging().unwrap();
        let staged = std::env::temp_dir().join(format!("spale-import-{id}.tmp"));
        t.file = file;
        let session = format!("fixture-{id}");
        t.session = session.clone();
        live_sessions().lock().unwrap().insert(session.clone());
        transfers().lock().unwrap().insert(id.clone(), t);
        revoke_session("another-session");
        assert!(staged.exists());
        revoke_session(&session);
        assert!(!staged.exists());
        assert!(!live_sessions().lock().unwrap().contains(&session));
        fs::remove_dir_all(dir).unwrap();
        let (dir, mut t) = fixture(b"expired");
        let (id, file) = staging().unwrap();
        let staged = std::env::temp_dir().join(format!("spale-import-{id}.tmp"));
        t.file = file;
        t.touched = 0;
        transfers().lock().unwrap().insert(id, t);
        prune(IDLE_MS);
        assert!(!staged.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
