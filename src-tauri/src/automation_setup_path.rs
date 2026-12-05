use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::{Component, Path},
    sync::OnceLock,
    time::{Duration, Instant},
};

const TOOLS: &[&str] = &[
    "node",
    "git",
    "cli:claude",
    "cli:codex",
    "cli:opencode",
    "cli:kimi",
    "cli:grok-build",
    "cli:antigravity",
    "cli:gemini",
    "cli:aider",
    "cli:cline",
    "cli:qwen-coder",
    "cli:cursor",
    "cli:droid",
    "cli:copilot",
    "jdk",
    "adb",
    "emulator",
    "gradle",
];
const MAX_PATH_BYTES: usize = 65534;
const MAX_EVIDENCE_BYTES: u64 = 512 * 1024 * 1024;
const EFFECT: &str = "Append exactly this detected executable folder to the current Windows user's persistent PATH. This makes every executable in the folder eligible for future command lookup, including future additions or replacements under existing filesystem permissions. Preserve every existing PATH entry, separator and registry string type; do not copy machine PATH. No executable is run, installer downloaded, privilege elevated or credential created. Existing app and terminal environments remain unchanged; start a new OS session/application when needed. No environment broadcast or process restart is performed. Concurrent registry edits abort or produce an explicit uncertain readback; never retry automatically.";

pub fn handles(name: &str) -> bool {
    matches!(name, "setup_path_plan" | "setup_path_apply")
}
fn inputs<'a>(name: &str, input: &'a Value) -> Result<&'a str, String> {
    if !handles(name) {
        return Err("Unsupported Setup PATH operation".into());
    }
    let fields: &[&str] = if name == "setup_path_plan" {
        &["tool"]
    } else {
        &["tool", "expectedRevision"]
    };
    let map = input
        .as_object()
        .ok_or("Setup PATH arguments must be an object")?;
    if map.len() != fields.len() || map.keys().any(|k| !fields.contains(&k.as_str())) {
        return Err(
            "Setup PATH accepts only a named tool and, for apply, its exact review revision".into(),
        );
    }
    let tool = input["tool"]
        .as_str()
        .filter(|s| TOOLS.contains(s))
        .ok_or("Unsupported Setup executable")?;
    if name == "setup_path_apply" {
        let r = input["expectedRevision"].as_str().unwrap_or_default();
        if r.len() != 64 || !r.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("A current Setup PATH review revision is required".into());
        }
    }
    Ok(tool)
}
fn witness(bytes: &[u8]) -> Result<String, String> {
    use hmac::{Hmac, KeyInit, Mac};
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    if KEY.get().is_none() {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|_| "Cannot bind private PATH review")?;
        let _ = KEY.set(key);
    }
    let mut mac =
        Hmac::<Sha256>::new_from_slice(KEY.get().ok_or("Private PATH witness unavailable")?)
            .map_err(|_| "Cannot bind PATH review")?;
    mac.update(b"spale-setup-path-v1\0");
    mac.update(bytes);
    Ok(mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
fn revision(review: &Value) -> Result<String, String> {
    witness(review.to_string().as_bytes())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PathValue {
    kind: Option<u32>,
    bytes: Vec<u8>,
}
impl PathValue {
    fn text(&self) -> Result<String, String> {
        if self.kind.is_none() && self.bytes.is_empty() {
            return Ok(String::new());
        }
        if !matches!(self.kind, Some(1 | 2))
            || self.bytes.len() > MAX_PATH_BYTES
            || self.bytes.len() < 2
            || self.bytes.len() % 2 != 0
        {
            return Err(
                "User PATH must be a bounded Windows registry string; repair it manually".into(),
            );
        }
        let units: Vec<_> = self
            .bytes
            .chunks_exact(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .collect();
        if units.last() != Some(&0) || units[..units.len() - 1].contains(&0) {
            return Err(
                "User PATH is not one terminated registry string; repair it manually".into(),
            );
        }
        String::from_utf16(&units[..units.len() - 1])
            .map_err(|_| "User PATH contains invalid Unicode; repair it manually".into())
    }
    fn opaque(&self) -> Result<String, String> {
        let mut bytes = self.kind.unwrap_or(0).to_le_bytes().to_vec();
        bytes.extend_from_slice(&self.bytes);
        witness(&bytes)
    }
}
fn path_key(s: &str) -> String {
    s.trim()
        .trim_matches('"')
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}
fn append(current: &PathValue, dir: &str) -> Result<(PathValue, bool), String> {
    if dir.is_empty()
        || dir.len() > 2048
        || dir.chars().any(char::is_control)
        || dir.contains([';', '%', '"'])
    {
        return Err("Detected directory cannot be represented as one literal PATH entry".into());
    }
    let old = current.text()?;
    if old.split(';').any(|entry| path_key(entry) == path_key(dir)) {
        return Ok((current.clone(), false));
    }
    let next = format!("{}{}{}", old, if old.is_empty() { "" } else { ";" }, dir);
    let bytes: Vec<_> = next
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect();
    if bytes.len() > MAX_PATH_BYTES {
        return Err("Appending this folder would exceed the Windows PATH size bound".into());
    }
    Ok((
        PathValue {
            kind: Some(current.kind.unwrap_or(2)),
            bytes,
        },
        true,
    ))
}

struct HeldCandidate {
    dir: String,
    facts: Value,
    _file: File,
    _parents: Vec<File>,
}
fn hold_candidate(path: &Path) -> Result<HeldCandidate, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let original = path
        .to_str()
        .ok_or("Setup executable path must be Unicode")?;
    if !path.is_absolute()
        || original.starts_with(r"\\")
        || original.len() > 2048
        || original.chars().any(char::is_control)
        || original.get(2..).is_none_or(|s| s.contains(':'))
        || path
            .components()
            .any(|p| matches!(p, Component::ParentDir | Component::CurDir))
    {
        return Err("Setup PATH requires an ordinary local absolute executable path".into());
    }
    let parent = path.parent().ok_or("Setup executable folder is missing")?;
    let parents = crate::automation_browser::lock_directory(parent)?;
    let mut folder_info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe {
        GetFileInformationByHandle(
            HANDLE(
                parents
                    .last()
                    .ok_or("Setup folder handle unavailable")?
                    .as_raw_handle(),
            ),
            &mut folder_info,
        )
    }
    .map_err(|_| "Cannot identify the held Setup folder")?;
    let canonical = dunce::canonicalize(path).map_err(|_| "Setup executable is unavailable")?;
    if path_key(&canonical.to_string_lossy()) != path_key(original) {
        return Err("Linked or redirected Setup executables require manual PATH changes".into());
    }
    let dir = parent
        .to_str()
        .ok_or("Setup folder must be Unicode")?
        .to_string();
    append(
        &PathValue {
            kind: None,
            bytes: vec![],
        },
        &dir,
    )?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "Setup executable is missing or busy")?;
    let meta = file
        .metadata()
        .map_err(|_| "Cannot inspect Setup executable")?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Cannot identify Setup executable")?;
    if !meta.is_file()
        || info.dwFileAttributes & 0x400 != 0
        || info.nNumberOfLinks != 1
        || meta.len() == 0
        || meta.len() > MAX_EVIDENCE_BYTES
    {
        return Err("Setup executable must be a bounded ordinary file without links".into());
    }
    let mut hash = Sha256::new();
    let mut count = 0u64;
    let mut buf = [0u8; 65536];
    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_secs(10) {
            return Err("Setup executable verification exceeded ten seconds".into());
        }
        let n = file
            .read(&mut buf)
            .map_err(|_| "Cannot read Setup executable evidence")?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > MAX_EVIDENCE_BYTES {
            return Err("Setup executable exceeds its read bound".into());
        }
        hash.update(&buf[..n]);
    }
    if count != meta.len() {
        return Err("Setup executable changed during review".into());
    }
    let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    let facts = json!({"directory":dir,"directoryIdentity":[folder_info.dwVolumeSerialNumber,folder_info.nFileIndexHigh,folder_info.nFileIndexLow],
        "executable":path,"bytes":count,"sha256":digest,"identity":[info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]});
    Ok(HeldCandidate {
        dir,
        facts,
        _file: file,
        _parents: parents,
    })
}
fn candidate(tool: &str) -> Result<HeldCandidate, String> {
    let path = crate::setup::automation_path_candidate(tool)?;
    let held = hold_candidate(&path)?;
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    if std::env::split_paths(&inherited)
        .any(|p| path_key(&p.to_string_lossy()) == path_key(&held.dir))
    {
        return Err("This Setup executable folder is already on the app's inherited PATH; it is not a current wizard PATH problem".into());
    }
    Ok(held)
}
fn authority(root: &str, session: &str) -> Result<Value, String> {
    if !crate::automation::native_action_active(session) {
        return Err("Agent Access was stopped or lost its account/project permission".into());
    }
    crate::automation::check_path(root, root)?;
    let account = crate::automation::current_account_binding()
        .ok_or("A verified Studio account is required for Setup PATH changes")?;
    let project =
        crate::project::current().ok_or("An active project is required for Setup PATH changes")?;
    Ok(json!({"root":root,"session":session,"account":account,"project":project}))
}
fn review(
    tool: &str,
    held: &HeldCandidate,
    current: &PathValue,
    auth: &Value,
) -> Result<Value, String> {
    let (next, changes) = append(current, &held.dir)?;
    Ok(
        json!({"tool":tool,"candidate":held.facts,"scope":"current Windows user's persistent PATH only",
        "currentWitness":current.opaque()?,"nextWitness":next.opaque()?,"authorityWitness":revision(auth)?,
        "existingValuePresent":current.kind.is_some(),"registryStringType":match current.kind {Some(1)=>"REG_SZ",_=>"REG_EXPAND_SZ"},
        "changes":changes,"effect":EFFECT,"rawEnvironmentReturned":false,"automaticRetry":false}),
    )
}

trait Registry {
    fn read(&mut self) -> Result<PathValue, String>;
    fn commit_exact(
        &mut self,
        expected: &PathValue,
        next: &PathValue,
        authorize: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<(), String>;
}
struct NativeRegistry;
impl Registry for NativeRegistry {
    fn read(&mut self) -> Result<PathValue, String> {
        registry::read()
    }
    fn commit_exact(
        &mut self,
        expected: &PathValue,
        next: &PathValue,
        authorize: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<(), String> {
        registry::commit_exact(expected, next, authorize)
    }
}
fn apply<R: Registry>(
    registry: &mut R,
    expected: &PathValue,
    dir: &str,
    mut authorize: impl FnMut() -> Result<(), String>,
) -> Result<Value, String> {
    let (next, changes) = append(expected, dir)?;
    authorize()?;
    if registry.read()? != *expected {
        return Err("User PATH changed after review; inspect and approve a fresh plan".into());
    }
    if !changes {
        return Ok(
            json!({"status":"already_present","changed":false,"readbackVerified":true,"automaticRetry":false}),
        );
    }
    registry.commit_exact(expected, &next, &mut authorize)?;
    let verified = registry.read().is_ok_and(|value| value == next);
    Ok(
        json!({"status":if verified {"committed"} else {"committed_readback_uncertain"},"changed":true,
        "readbackVerified":verified,"currentWitness":if verified{Some(next.opaque()?)}else{None},
        "environmentBroadcast":false,"processEnvironmentChanged":false,"restartPerformed":false,"automaticRetry":false}),
    )
}
pub fn preflight(name: &str, input: &Value, root: &str, session: &str) -> Result<Value, String> {
    let tool = inputs(name, input)?;
    let auth = authority(root, session)?;
    let held = candidate(tool)?;
    let current = NativeRegistry.read()?;
    let reviewed = review(tool, &held, &current, &auth)?;
    if name == "setup_path_apply"
        && input["expectedRevision"].as_str() != Some(revision(&reviewed)?.as_str())
    {
        return Err(
            "Setup executable, User PATH or account/project changed; request a fresh plan".into(),
        );
    }
    Ok(reviewed)
}
pub fn execute(
    name: &str,
    input: &Value,
    root: &str,
    session: &str,
    accepted: &Value,
) -> Result<Value, String> {
    let tool = inputs(name, input)?;
    let auth = authority(root, session)?;
    let held = candidate(tool)?;
    let mut registry = NativeRegistry;
    let current = registry.read()?;
    let reviewed = review(tool, &held, &current, &auth)?;
    if name == "setup_path_plan" {
        return Ok(json!({"revision":revision(&reviewed)?,"review":reviewed}));
    }
    if &reviewed != accepted
        || input["expectedRevision"].as_str() != Some(revision(&reviewed)?.as_str())
    {
        return Err("Setup PATH review changed before its effect; request a fresh plan".into());
    }
    apply(&mut registry, &current, &held.dir, || {
        let path = crate::setup::automation_path_candidate(tool)?;
        if path_key(&path.to_string_lossy())
            != path_key(held.facts["executable"].as_str().unwrap_or_default())
        {
            return Err("The detected Setup executable changed before commit".into());
        }
        if authority(root, session)? != auth {
            return Err("Setup PATH account/project authority changed before commit".into());
        }
        Ok(())
    })
}

mod registry {
    use super::PathValue;
    use windows::{
        core::{HSTRING, PCWSTR},
        Win32::{
            Foundation::{CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, HANDLE},
            Storage::FileSystem::{CommitTransaction, CreateTransaction, RollbackTransaction},
            System::Registry::{
                RegCloseKey, RegOpenKeyExW, RegOpenKeyTransactedW, RegQueryValueExW,
                RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE,
                REG_VALUE_TYPE,
            },
        },
    };
    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            let _ = unsafe { RegCloseKey(self.0) };
        }
    }
    struct Transaction(HANDLE);
    impl Drop for Transaction {
        fn drop(&mut self) {
            unsafe {
                let _ = RollbackTransaction(self.0);
                let _ = CloseHandle(self.0);
            }
        }
    }
    fn open(transaction: Option<HANDLE>) -> Result<Key, String> {
        let anchor = if transaction.is_some() {
            Some(open(None)?)
        } else {
            None
        };
        let mut key = HKEY::default();
        let code = unsafe {
            if let Some(tx) = transaction {
                RegOpenKeyTransactedW(
                    anchor
                        .as_ref()
                        .ok_or("User environment key identity unavailable")?
                        .0,
                    PCWSTR::null(),
                    None,
                    KEY_QUERY_VALUE | KEY_SET_VALUE,
                    &mut key,
                    tx,
                    None,
                )
            } else {
                RegOpenKeyExW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from("Environment"),
                    Some(8),
                    KEY_QUERY_VALUE,
                    &mut key,
                )
            }
        };
        if code != ERROR_SUCCESS {
            return Err(
                "User environment registry key is unavailable; no fallback write is permitted"
                    .into(),
            );
        }
        let key = Key(key);
        let link = unsafe {
            RegQueryValueExW(
                key.0,
                &HSTRING::from("SymbolicLinkValue"),
                None,
                None,
                None,
                None,
            )
        };
        if link != ERROR_FILE_NOT_FOUND {
            return Err(
                "Redirected or ambiguous User environment keys require manual PATH changes".into(),
            );
        }
        Ok(key)
    }
    fn read_key(key: &Key) -> Result<PathValue, String> {
        let name = HSTRING::from("Path");
        let mut kind = REG_VALUE_TYPE::default();
        let mut n = 0u32;
        let code =
            unsafe { RegQueryValueExW(key.0, &name, None, Some(&mut kind), None, Some(&mut n)) };
        if code == ERROR_FILE_NOT_FOUND {
            return Ok(PathValue {
                kind: None,
                bytes: vec![],
            });
        }
        if code != ERROR_SUCCESS || n as usize > super::MAX_PATH_BYTES {
            return Err("User PATH cannot be read within its size bound".into());
        }
        let mut bytes = vec![0u8; n as usize];
        let mut count = n;
        let code = unsafe {
            RegQueryValueExW(
                key.0,
                &name,
                None,
                Some(&mut kind),
                Some(bytes.as_mut_ptr()),
                Some(&mut count),
            )
        };
        if code != ERROR_SUCCESS || count > n {
            return Err("User PATH changed during its bounded read; try a fresh plan".into());
        }
        bytes.truncate(count as usize);
        let value = PathValue {
            kind: Some(kind.0),
            bytes,
        };
        value.text()?;
        Ok(value)
    }
    pub(super) fn read() -> Result<PathValue, String> {
        read_key(&open(None)?)
    }
    pub(super) fn commit_exact(
        expected: &PathValue,
        next: &PathValue,
        authorize: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<(), String> {
        let handle = unsafe {
            CreateTransaction(
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
                0,
                0,
                10000,
                PCWSTR::null(),
            )
        }
        .map_err(|_| "Windows registry transactions are unavailable; no PATH change was made")?;
        let tx = Transaction(handle);
        let key = open(Some(tx.0))?;
        if read_key(&key)? != *expected {
            return Err("User PATH changed before its transaction; request a fresh plan".into());
        }
        authorize()?;
        if unsafe {
            RegSetValueExW(
                key.0,
                &HSTRING::from("Path"),
                None,
                REG_VALUE_TYPE(next.kind.ok_or("Missing next PATH type")?),
                Some(&next.bytes),
            )
        } != ERROR_SUCCESS
        {
            return Err(
                "Windows refused the staged PATH transaction; no fallback write was attempted"
                    .into(),
            );
        }
        if read()? != *expected {
            return Err(
                "Another writer changed User PATH; the staged transaction was discarded".into(),
            );
        }
        if read_key(&key)? != *next {
            return Err("Staged PATH readback failed; the transaction was discarded".into());
        }
        authorize()?;
        if unsafe { CommitTransaction(tx.0) }.is_err() {
            return Err(
                "PATH transaction could not commit; inspect a fresh plan before retrying".into(),
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn value(text: &str, kind: u32) -> PathValue {
        PathValue {
            kind: Some(kind),
            bytes: text
                .encode_utf16()
                .chain([0])
                .flat_map(u16::to_le_bytes)
                .collect(),
        }
    }
    struct FakeRegistry {
        value: PathValue,
        commits: usize,
        concurrent: bool,
        fail_readback: bool,
    }
    impl Registry for FakeRegistry {
        fn read(&mut self) -> Result<PathValue, String> {
            if self.fail_readback && self.commits > 0 {
                Err("fixture unavailable".into())
            } else {
                Ok(self.value.clone())
            }
        }
        fn commit_exact(
            &mut self,
            expected: &PathValue,
            next: &PathValue,
            authorize: &mut dyn FnMut() -> Result<(), String>,
        ) -> Result<(), String> {
            authorize()?;
            if self.concurrent {
                self.value = value("CONCURRENT-PRIVATE", 2);
            }
            if &self.value != expected {
                return Err("fixture conflict".into());
            }
            authorize()?;
            self.value = next.clone();
            self.commits += 1;
            Ok(())
        }
    }
    fn fake(v: PathValue) -> FakeRegistry {
        FakeRegistry {
            value: v,
            commits: 0,
            concurrent: false,
            fail_readback: false,
        }
    }
    #[test]
    fn automation_setup_path_finite_inputs() {
        for tool in TOOLS {
            assert_eq!(
                inputs("setup_path_plan", &json!({"tool":tool})).unwrap(),
                *tool
            );
        }
        for tool in [
            "android-sdk",
            "system-image",
            "usb-driver",
            "android-studio",
            "C:\\arbitrary",
            "unknown",
        ] {
            assert!(inputs("setup_path_plan", &json!({"tool":tool})).is_err());
        }
        for key in ["path", "dir", "value", "command", "environment", "scope"] {
            let mut v = json!({"tool":"git"});
            v[key] = json!("unaccepted");
            assert!(inputs("setup_path_plan", &v).is_err());
        }
        assert!(inputs(
            "setup_path_apply",
            &json!({"tool":"git","expectedRevision":"bad"})
        )
        .is_err());
    }
    #[test]
    fn automation_setup_path_preserves_exact_unrelated_value_and_type() {
        for kind in [1, 2] {
            for text in [
                "",
                ";",
                "C:\\private;;%PRIVATE_VALUE%\\bin;",
                " C:\\space ;C:\\other",
            ] {
                let old = value(text, kind);
                let (next, changed) = append(&old, r"C:\Fixture\bin").unwrap();
                assert!(changed);
                assert_eq!(next.kind, old.kind);
                assert!(next.bytes.starts_with(&old.bytes[..old.bytes.len() - 2]));
                assert_eq!(
                    next.text().unwrap(),
                    format!(
                        "{}{}C:\\Fixture\\bin",
                        text,
                        if text.is_empty() { "" } else { ";" }
                    )
                );
            }
        }
        let absent = PathValue {
            kind: None,
            bytes: vec![],
        };
        assert_eq!(append(&absent, r"C:\Fixture").unwrap().0.kind, Some(2));
    }
    #[test]
    fn automation_setup_path_duplicate_and_invalid_strings() {
        let old = value("C:\\one;\"c:/fixture/bin/\";C:\\two", 2);
        assert_eq!(
            append(&old, r"C:\Fixture\bin").unwrap(),
            (old.clone(), false)
        );
        for dir in [
            "C:\\bad;extra",
            "C:\\%VARIABLE%",
            "C:\\bad\n",
            "C:\\bad\"",
            "",
        ] {
            assert!(append(&old, dir).is_err());
        }
        for bad in [
            PathValue {
                kind: Some(3),
                bytes: vec![0, 0],
            },
            PathValue {
                kind: Some(1),
                bytes: vec![65, 0],
            },
            PathValue {
                kind: Some(2),
                bytes: vec![0, 0, 0, 0],
            },
            PathValue {
                kind: Some(2),
                bytes: vec![0x00, 0xd8, 0, 0],
            },
        ] {
            assert!(append(&bad, r"C:\Fixture").is_err());
        }
        assert!(append(&value(&"a".repeat(32760), 2), r"C:\Fixture").is_err());
    }
    #[test]
    fn automation_setup_path_opaque_revision_hides_private_values() {
        let old = value("PRIVATE-PATH-SECRET", 2);
        let token = old.opaque().unwrap();
        assert_eq!(token.len(), 64);
        assert!(!token.contains("PRIVATE"));
        assert_eq!(token, old.opaque().unwrap());
        assert_ne!(token, value("PRIVATE-PATH-SECRET", 1).opaque().unwrap());
        assert_ne!(token, value("CHANGED", 2).opaque().unwrap());
        assert_ne!(
            token,
            Sha256::digest(&old.bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
    }
    #[test]
    fn automation_setup_path_fixture_commit_conflict_revoke_and_uncertain_readback() {
        let old = value("PRIVATE", 2);
        let mut registry = fake(old.clone());
        let result = apply(&mut registry, &old, r"C:\Fixture", || Ok(())).unwrap();
        assert_eq!(result["status"], "committed");
        assert_eq!(registry.commits, 1);
        assert!(!result.to_string().contains("PRIVATE"));
        let mut registry = fake(old.clone());
        registry.concurrent = true;
        assert!(apply(&mut registry, &old, r"C:\Fixture", || Ok(())).is_err());
        assert_eq!(registry.commits, 0);
        assert_eq!(registry.value.text().unwrap(), "CONCURRENT-PRIVATE");
        let mut registry = fake(old.clone());
        let mut calls = 0;
        assert!(apply(&mut registry, &old, r"C:\Fixture", || {
            calls += 1;
            if calls >= 3 {
                Err("revoked".into())
            } else {
                Ok(())
            }
        })
        .is_err());
        assert_eq!(registry.value, old);
        assert_eq!(registry.commits, 0);
        let mut registry = fake(old.clone());
        registry.fail_readback = true;
        let result = apply(&mut registry, &old, r"C:\Fixture", || Ok(())).unwrap();
        assert_eq!(result["status"], "committed_readback_uncertain");
        assert_eq!(result["automaticRetry"], false);
    }
    #[test]
    fn automation_setup_path_fixture_stale_and_idempotent() {
        let old = value("PRIVATE", 2);
        let mut registry = fake(value("CHANGED", 2));
        assert!(apply(&mut registry, &old, r"C:\Fixture", || Ok(())).is_err());
        assert_eq!(registry.commits, 0);
        let old = value(r"C:\Fixture", 2);
        let mut registry = fake(old.clone());
        assert_eq!(
            apply(&mut registry, &old, r"C:\Fixture", || Ok(())).unwrap()["status"],
            "already_present"
        );
        assert_eq!(registry.commits, 0);
    }
    #[test]
    fn automation_setup_path_holds_exact_fixture_evidence_and_ancestors() {
        let dir =
            std::env::temp_dir().join(format!("spale-setup-path-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let path = dir.join("bin/fixture.cmd");
        std::fs::write(&path, b"fixture-never-executed").unwrap();
        let held = hold_candidate(&path).unwrap();
        assert!(std::fs::write(&path, b"replacement").is_err());
        assert!(std::fs::rename(dir.join("bin"), dir.join("moved")).is_err());
        assert_eq!(held.facts["bytes"], 22);
        let first = held.facts.clone();
        drop(held);
        std::fs::rename(dir.join("bin"), dir.join("moved")).unwrap();
        std::fs::create_dir(dir.join("bin")).unwrap();
        std::fs::rename(dir.join("moved/fixture.cmd"), &path).unwrap();
        let replacement = hold_candidate(&path).unwrap();
        assert_eq!(first["identity"], replacement.facts["identity"]);
        assert_ne!(
            first["directoryIdentity"],
            replacement.facts["directoryIdentity"]
        );
        drop(replacement);
        std::fs::write(&path, b"replacement").unwrap();
        let canonical = dir.canonicalize().unwrap();
        assert!(canonical.starts_with(std::env::temp_dir().canonicalize().unwrap()));
        std::fs::remove_dir_all(canonical).unwrap();
    }
}
