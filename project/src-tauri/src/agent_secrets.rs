use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

pub const TOOL: &str = "request_secret";
pub const EVENT: &str = "agent-secret:changed";

const LABEL_MAX: usize = 80;
const REASON_MAX: usize = 300;
const VALUE_MAX: usize = 16_384;
const SLOT_MAX: usize = 40;
const NAME_MAX: usize = 1024;
const SLOTS_PER_LABEL: usize = 99;
const MARKS_MAX: usize = 3;
const OPEN_MS: i64 = 10 * 60 * 1000;
const REFERENCE_MS: i64 = 24 * 60 * 60 * 1000;
const FILE_MS: i64 = 30 * 60 * 1000;
const RECEIPT_MS: i64 = 15 * 60 * 1000;
const REST_MS: i64 = 30 * 1000;
const MAX_OPEN: usize = 12;
const MAX_GRANTS: usize = 64;
const MAX_CHATS: usize = 64;
const SWEEP_MS: u64 = 3_000;
const MCP_WAIT_MS: u64 = 45_000;
const MCP_POLL_MS: u64 = 1_000;
const MCP_WAITS_MAX: usize = 4;

const WAITING: &str = "Waiting for the owner. Call request_secret again with this requestId to keep waiting, or run the helper with secret wait <requestId>.";
const GRANTED: &str = "The owner answered. This is a one-use reference, not the value. When you need the value, run the Node program in SPALE_BUS_HELPER with: secret file <reference>. It prints a private file path. Read that file inside your own command, never print its contents, then run: secret done <reference>.";
const DELIVERED: &str = "Read this file inside your own shell command and never print its contents. Then run the helper with: secret done <reference>. The file is deleted soon either way.";
const ALREADY_OUT: &str = "This reference was already used and its file is out, so secret file will not work again. Read the file at the path the helper printed, inside your own shell command, and never print its contents. Then run the helper with: secret done <reference>. If that path never reached you, run secret done and ask again.";
const NOT_HEARD: &str = "Your side left before the answer. Nothing was shared and the reference still works. Run the helper again with: secret file <reference>.";
const REFUSED: &str = "The owner refused. Carry on without it, or tell the owner what is blocked. Do not ask for it in chat.";
const CLOSED: &str = "The owner closed the card without answering. Carry on without it, or tell the owner what is blocked.";
const TIMED_OUT: &str = "Nobody answered in time. Carry on without it, or tell the owner what is blocked.";
const NOT_TRUSTED: &str = "Open and trust this project in SpaleStudio before asking for a secret.";
const USE_HELPER: &str = "This MCP connection does not carry the Studio session. From your own shell, run the Node program in SPALE_BUS_HELPER with: secret request --label <what> --reason <why>. If that variable is not set, this agent is outside SpaleStudio, so tell the owner. Do not ask for the value in chat.";
const NO_ANSWER: &str = "SpaleStudio did not answer. Nothing was shared. Try again shortly, and do not ask for the value in chat.";
const STILL_HELD: &str = "The file is not gone yet, because a program still has it open. Close that program. Studio keeps trying and deletes the file as soon as it can.";

struct Hidden(Vec<u8>);

impl Hidden {
    fn new(text: &str) -> Self {
        Self(text.as_bytes().to_vec())
    }
}

impl Drop for Hidden {
    fn drop(&mut self) {
        for byte in self.0.iter_mut() {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
        std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caller {
    pub id: String,
    pub archive: String,
    pub name: String,
    pub cli: String,
    pub project: String,
    pub workspace: String,
}

impl Caller {
    fn is(&self, id: &str, archive: &str) -> bool {
        self.id == id && self.archive == archive
    }
}

enum Stage {
    Open,
    Granted(String),
    Ended(&'static str, i64),
}

struct Ask {
    id: String,
    owner: Caller,
    label: String,
    reason: String,
    opened: i64,
    closes: i64,
    stage: Stage,
}

struct Grant {
    key: String,
    id: String,
    archive: String,
    project: String,
    expires: i64,
    value: Option<Hidden>,
    file: Option<(PathBuf, i64)>,
}

enum Decision {
    Give(Hidden),
    Refuse,
    Close,
}

type Reply = (u16, Value, bool);

#[derive(Default)]
struct Vault {
    asks: Vec<Ask>,
    grants: Vec<Grant>,
    rests: HashMap<String, i64>,
    doomed: Vec<PathBuf>,
}

fn random_hex(bytes: usize) -> Option<String> {
    let mut raw = vec![0u8; bytes];
    getrandom::fill(&mut raw).ok()?;
    Some(raw.iter().map(|b| format!("{b:02x}")).collect())
}

fn key_of(reference: &str) -> String {
    Sha256::digest(reference.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn path_key(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("//?/").trim_end_matches('/').to_lowercase()
}

fn unavailable() -> Reply {
    (403, json!({ "status": "unavailable", "message": "That is not available to this agent." }), false)
}

fn busy(id: Option<&str>, message: &str) -> Reply {
    (429, json!({ "status": "busy", "requestId": id, "message": message }), false)
}

fn pattern(cell: &'static OnceLock<regex::Regex>, text: impl FnOnce() -> String) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(&text()).expect("a fixed pattern"))
}

fn plain(raw: &str, max: usize) -> String {
    static HIDDEN: OnceLock<regex::Regex> = OnceLock::new();
    static MARKS: OnceLock<regex::Regex> = OnceLock::new();
    let hidden = pattern(&HIDDEN, || r"[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\x{2800}\x{FFFC}]".to_string());
    let marks = pattern(&MARKS, || format!(r"(^|\s)\p{{M}}+|(\p{{M}}{{{MARKS_MAX}}})\p{{M}}+"));
    let cleaned = crate::agentbus::sanitize(raw);
    let visible = hidden.replace_all(&cleaned, "");
    let line = visible.split_whitespace().collect::<Vec<_>>().join(" ");
    marks.replace_all(&line, "${1}${2}").trim().chars().take(max).collect()
}

fn ended_body(id: &str, word: &str) -> Value {
    let message = match word {
        "refused" => REFUSED,
        "closed" => CLOSED,
        "timed_out" => TIMED_OUT,
        _ => "This request is finished.",
    };
    json!({ "status": word, "requestId": id, "message": message })
}

fn stage_body(ask: &Ask, grants: &[Grant]) -> Value {
    match &ask.stage {
        Stage::Open => json!({ "status": "pending", "requestId": ask.id, "message": WAITING }),
        Stage::Granted(reference) => {
            let grant = grants.iter().find(|g| g.key == key_of(reference));
            if let Some((_, deadline)) = grant.and_then(|g| g.file.as_ref()) {
                return json!({ "status": "delivered", "requestId": ask.id, "reference": reference,
                    "expiresAt": deadline, "message": ALREADY_OUT });
            }
            json!({ "status": "granted", "requestId": ask.id, "reference": reference,
                "expiresAt": grant.map(|g| g.expires), "message": GRANTED })
        }
        Stage::Ended(word, _) => ended_body(&ask.id, word),
    }
}

impl Vault {
    fn ask(&mut self, caller: &Caller, label: &str, reason: &str, now: i64) -> Reply {
        let (label, reason) = (plain(label, LABEL_MAX), plain(reason, REASON_MAX));
        if label.is_empty() || reason.is_empty() {
            return (400, json!({ "status": "invalid", "message": "Give a short label and a one-sentence reason." }), false);
        }
        if caller.project.trim().is_empty() {
            return (403, json!({ "status": "refused", "message": NOT_TRUSTED }), false);
        }
        if let Some(open) = self.asks.iter().find(|a| matches!(a.stage, Stage::Open) && a.owner.is(&caller.id, &caller.archive)) {
            return if open.label == label {
                (200, stage_body(open, &self.grants), false)
            } else {
                busy(Some(&open.id), "One request at a time. Wait for this one to finish.")
            };
        }
        if self.rests.get(&caller.id).is_some_and(|until| *until > now) {
            return (200, json!({ "status": "refused", "message": REFUSED }), false);
        }
        if self.asks.iter().filter(|a| matches!(a.stage, Stage::Open)).count() >= MAX_OPEN {
            return busy(None, "Too many requests are waiting for the owner. Try again later.");
        }
        let Some(id) = random_hex(16) else {
            return (503, json!({ "status": "unavailable", "message": NO_ANSWER }), false);
        };
        let ask = Ask { id, owner: caller.clone(), label, reason, opened: now, closes: now + OPEN_MS, stage: Stage::Open };
        let body = stage_body(&ask, &self.grants);
        self.asks.push(ask);
        (200, body, true)
    }

    fn status(&self, caller: &Caller, id: &str) -> Reply {
        match self.asks.iter().find(|a| a.id == id && a.owner.is(&caller.id, &caller.archive)) {
            Some(ask) => (200, stage_body(ask, &self.grants), false),
            None => unavailable(),
        }
    }

    fn is_open(&self, id: &str) -> bool {
        self.asks.iter().any(|a| a.id == id && matches!(a.stage, Stage::Open))
    }

    fn decide(&mut self, id: &str, decision: Decision, now: i64) -> Result<(), &'static str> {
        const GONE: &str = "This request is no longer open.";
        let position = self.asks.iter().position(|a| a.id == id && matches!(a.stage, Stage::Open)).ok_or(GONE)?;
        let stage = match decision {
            Decision::Refuse | Decision::Close => {
                let agent = self.asks[position].owner.id.clone();
                self.rests.insert(agent, now + REST_MS);
                Stage::Ended(if matches!(decision, Decision::Refuse) { "refused" } else { "closed" }, now)
            }
            Decision::Give(value) => {
                if self.grants.len() >= MAX_GRANTS {
                    return Err("Too many secrets are waiting to be used.");
                }
                let reference = random_hex(32).map(|hex| format!("spale-secret-{hex}")).ok_or("Secure randomness is unavailable.")?;
                let owner = &self.asks[position].owner;
                self.grants.push(Grant {
                    key: key_of(&reference),
                    id: owner.id.clone(),
                    archive: owner.archive.clone(),
                    project: owner.project.clone(),
                    expires: now + REFERENCE_MS,
                    value: Some(value),
                    file: None,
                });
                Stage::Granted(reference)
            }
        };
        self.asks[position].stage = stage;
        Ok(())
    }

    fn grant_for(&self, caller: &Caller, reference: &str, now: i64) -> Option<usize> {
        let key = key_of(reference);
        self.grants.iter().position(|g| {
            g.key == key && caller.is(&g.id, &g.archive) && g.expires > now
                && path_key(&g.project) == path_key(&caller.project)
        })
    }

    fn redeem(&mut self, caller: &Caller, reference: &str, now: i64, root: &Path, allowed: bool) -> Reply {
        let Some(index) = self.grant_for(caller, reference, now) else { return unavailable() };
        let grant = &mut self.grants[index];
        let Some(value) = grant.value.as_ref().filter(|_| grant.file.is_none()) else { return unavailable() };
        if !allowed {
            return (503, json!({ "status": "unavailable", "message": "The private folder is not safe to use here. Nothing was written." }), false);
        }
        match deliver(root, &value.0) {
            Ok(file) => {
                let deadline = (now + FILE_MS).min(grant.expires);
                grant.file = Some((file.clone(), deadline));
                (200, json!({ "status": "delivered", "file": file.to_string_lossy(), "expiresAt": deadline, "message": DELIVERED }), false)
            }
            Err(()) => (503, json!({ "status": "unavailable", "message": "The private file could not be written. Nothing was shared." }), false),
        }
    }

    fn settle(&mut self, reply: Reply, reference: &str, heard: bool) -> Reply {
        let key = key_of(reference);
        let Some(grant) = self.grants.iter_mut().find(|g| g.key == key) else { return reply };
        if heard {
            grant.value = None;
            return reply;
        }
        if let Some((file, _)) = grant.file.take() {
            self.discard(file);
        }
        (503, json!({ "status": "unavailable", "message": NOT_HEARD }), false)
    }

    fn finish(&mut self, caller: &Caller, reference: &str, now: i64) -> Reply {
        let Some(index) = self.grant_for(caller, reference, now) else { return unavailable() };
        let grant = self.grants.remove(index);
        let gone = self.retire(grant);
        for ask in &mut self.asks {
            if matches!(&ask.stage, Stage::Granted(r) if r == reference) {
                ask.stage = Stage::Ended("used", now);
            }
        }
        let body = if gone { json!({ "status": "deleted" }) } else { json!({ "status": "held", "message": STILL_HELD }) };
        (200, body, false)
    }

    fn retire(&mut self, grant: Grant) -> bool {
        grant.file.is_none_or(|(file, _)| self.discard(file))
    }

    fn discard(&mut self, file: PathBuf) -> bool {
        let gone = remove_delivery(&file);
        if !gone {
            self.doomed.push(file);
        }
        gone
    }

    fn sweep(&mut self, now: i64, current: &dyn Fn(&str, &str) -> bool) -> bool {
        let mut seen: HashMap<(String, String), bool> = HashMap::new();
        let mut here = |id: &str, archive: &str| *seen.entry((id.to_string(), archive.to_string())).or_insert_with(|| current(id, archive));
        let mut changed = false;
        for ask in &mut self.asks {
            if !matches!(ask.stage, Stage::Open) {
                continue;
            }
            if !here(&ask.owner.id, &ask.owner.archive) {
                ask.stage = Stage::Ended("agent_gone", now);
                changed = true;
            } else if ask.closes <= now {
                ask.stage = Stage::Ended("timed_out", now);
                changed = true;
            }
        }
        let (keep, end): (Vec<Grant>, Vec<Grant>) = std::mem::take(&mut self.grants).into_iter().partition(|g| {
            g.expires > now && here(&g.id, &g.archive) && g.file.as_ref().is_none_or(|(_, until)| *until > now)
        });
        self.grants = keep;
        for grant in end {
            self.retire(grant);
        }
        let live: Vec<String> = self.grants.iter().map(|g| g.key.clone()).collect();
        self.asks.retain(|ask| match &ask.stage {
            Stage::Open => true,
            Stage::Granted(reference) => live.contains(&key_of(reference)),
            Stage::Ended(_, at) => now - at < RECEIPT_MS && here(&ask.owner.id, &ask.owner.archive),
        });
        self.rests.retain(|_, until| *until > now);
        self.doomed.retain(|file| !remove_delivery(file));
        changed
    }

    fn drop_everything(&mut self) {
        for grant in std::mem::take(&mut self.grants) {
            self.retire(grant);
        }
        self.asks.clear();
        self.doomed.retain(|file| !remove_delivery(file));
    }
}

fn route(vault: &mut Vault, path: &str, payload: &Value, caller: &Caller, now: i64, root: &Path, trusted: bool, place_ok: bool) -> Reply {
    let text = |key: &str| payload[key].as_str().unwrap_or("");
    match path {
        "/secret/request" if !trusted => (403, json!({ "status": "refused", "message": NOT_TRUSTED }), false),
        "/secret/request" => vault.ask(caller, text("label"), text("reason"), now),
        "/secret/status" => vault.status(caller, text("requestId")),
        "/secret/file" if !trusted => unavailable(),
        "/secret/file" => vault.redeem(caller, text("reference"), now, root, place_ok),
        "/secret/done" => vault.finish(caller, text("reference"), now),
        _ => (404, json!({ "error": "not_found" }), false),
    }
}


fn delivery_root() -> Option<PathBuf> {
    if cfg!(test) {
        return Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("agent-secrets-test-{}", std::process::id())));
    }
    if cfg!(feature = "automation-acceptance") {
        return Some(crate::core::user_data_path().join("agent-secrets"));
    }
    let name = if crate::core::dev_instance() { "agent-secrets-dev" } else { "agent-secrets" };
    if cfg!(windows) {
        let local = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty())?;
        return Some(PathBuf::from(local).join("spalestudio-contest").join(name));
    }
    Some(crate::core::user_data_path().join(name))
}

fn inside(outer: &str, inner: &str) -> bool {
    inner == outer || inner.starts_with(&format!("{outer}/"))
}

fn safe_place(root: &Path, project: &str, synced: &[PathBuf]) -> bool {
    let at = path_key(&root.to_string_lossy());
    let project = path_key(project);
    if !project.is_empty() && inside(&project, &at) {
        return false;
    }
    !synced.iter().map(|s| path_key(&s.to_string_lossy())).any(|s| !s.is_empty() && inside(&s, &at))
}

fn synced_folders() -> Vec<PathBuf> {
    ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
        .iter()
        .filter_map(|name| std::env::var_os(name))
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .collect()
}

fn plain_folder(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        meta.is_dir() && meta.file_attributes() & REPARSE_POINT == 0
    }
    #[cfg(not(windows))]
    {
        meta.is_dir() && !meta.file_type().is_symlink()
    }
}

fn ensure_root(root: &Path) -> Result<(), ()> {
    match std::fs::symlink_metadata(root) {
        Ok(meta) if plain_folder(&meta) => private::seal_folder(root).map_err(|_| ()),
        Ok(_) => Err(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(root.parent().ok_or(())?).map_err(|_| ())?;
            private::create_folder(root).map_err(|_| ())
        }
        Err(_) => Err(()),
    }
}

fn deliver(root: &Path, value: &[u8]) -> Result<PathBuf, ()> {
    ensure_root(root)?;
    let folder = root.join(random_hex(16).ok_or(())?);
    private::create_delivery_folder(&folder).map_err(|_| ())?;
    let file = folder.join("value.secret");
    private::create_file(&file, value).map_err(|_| {
        remove_delivery(&file);
    })?;
    Ok(file)
}

fn wipe(path: &Path) -> bool {
    use std::io::Write;
    if let Some(meta) = std::fs::symlink_metadata(path).ok().filter(std::fs::Metadata::is_file) {
        if let Ok(mut file) = std::fs::OpenOptions::new().write(true).open(path) {
            let _ = file.write_all(&vec![0u8; meta.len() as usize]);
        }
    }
    match std::fs::remove_file(path) {
        Ok(()) => true,
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

fn remove_delivery(file: &Path) -> bool {
    if !wipe(file) {
        return false;
    }
    if let Some(folder) = file.parent().filter(|folder| std::fs::remove_dir(folder).is_ok()) {
        if let Some(root) = folder.parent() {
            let _ = std::fs::remove_dir(root);
        }
    }
    true
}

fn sweep_leftovers(root: &Path) -> Vec<PathBuf> {
    let Ok(meta) = std::fs::symlink_metadata(root) else { return Vec::new() };
    if !plain_folder(&meta) {
        let _ = std::fs::remove_dir(root).or_else(|_| std::fs::remove_file(root));
        return Vec::new();
    }
    let _ = private::open_folder(root);
    let mut held = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if std::fs::symlink_metadata(&path).is_ok_and(|meta| plain_folder(&meta)) {
                held.extend(std::fs::read_dir(&path).into_iter().flatten().flatten().map(|file| file.path()).filter(|file| !wipe(file)));
                let _ = std::fs::remove_dir(&path);
            } else if !wipe(&path) {
                held.push(path);
            }
        }
    }
    let _ = std::fs::remove_dir_all(root);
    if std::fs::symlink_metadata(root).is_ok() {
        let _ = private::seal_folder(root);
    }
    held.retain(|file| std::fs::symlink_metadata(file).is_ok());
    held
}

#[cfg(windows)]
mod private {
    use std::io::{self, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::path::Path;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, GENERIC_WRITE, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW,
        SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, ACL, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateDirectoryW, CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NOT_CONTENT_INDEXED, FILE_ATTRIBUTE_TEMPORARY,
        FILE_SHARE_NONE,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    const FOLDER_MASK: u32 = 0x0017_00E6;

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn os_error(_: windows::core::Error) -> io::Error {
        io::Error::last_os_error()
    }

    pub fn user_sid() -> io::Result<String> {
        let mut token = HANDLE::default();
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }.map_err(os_error)?;
        let mut needed = 0;
        let _ = unsafe { GetTokenInformation(token, TokenUser, None, 0, &mut needed) };
        let mut buffer = vec![0u64; (needed as usize).div_ceil(8).max(1)];
        let read = unsafe { GetTokenInformation(token, TokenUser, Some(buffer.as_mut_ptr().cast()), needed, &mut needed) };
        let _ = unsafe { CloseHandle(token) };
        read.map_err(os_error)?;
        let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
        let mut text = PWSTR::null();
        unsafe { ConvertSidToStringSidW(user.User.Sid, &mut text) }.map_err(os_error)?;
        let sid = unsafe { text.to_string() }.map_err(|_| io::Error::other("unreadable account id"));
        let _ = unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
        sid
    }

    struct Descriptor(PSECURITY_DESCRIPTOR);

    impl Descriptor {
        fn new(sddl: &str) -> io::Result<Self> {
            let text: Vec<u16> = sddl.encode_utf16().chain(Some(0)).collect();
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(text.as_ptr()), SDDL_REVISION_1, &mut descriptor, None)
            }
            .map_err(os_error)?;
            Ok(Self(descriptor))
        }

        fn attributes(&self) -> SECURITY_ATTRIBUTES {
            SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: self.0 .0,
                bInheritHandle: false.into(),
            }
        }
    }

    impl Drop for Descriptor {
        fn drop(&mut self) {
            let _ = unsafe { LocalFree(Some(HLOCAL(self.0 .0))) };
        }
    }

    fn make_folder(path: &Path, rights: &str) -> io::Result<()> {
        let sid = user_sid()?;
        let descriptor = Descriptor::new(&format!("O:{sid}D:P(A;;{rights};;;{sid})"))?;
        let attributes = descriptor.attributes();
        let name = wide(path);
        unsafe { CreateDirectoryW(PCWSTR(name.as_ptr()), Some(&attributes)) }.map_err(os_error)
    }

    pub fn create_folder(path: &Path) -> io::Result<()> {
        make_folder(path, &format!("0x{FOLDER_MASK:x}"))
    }

    pub fn create_delivery_folder(path: &Path) -> io::Result<()> {
        make_folder(path, "FA")
    }

    pub fn create_file(path: &Path, value: &[u8]) -> io::Result<()> {
        let sid = user_sid()?;
        let descriptor = Descriptor::new(&format!("O:{sid}D:P(A;;FA;;;{sid})"))?;
        let attributes = descriptor.attributes();
        let name = wide(path);
        let flags = FILE_ATTRIBUTE_TEMPORARY | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED;
        let handle = unsafe {
            CreateFileW(PCWSTR(name.as_ptr()), GENERIC_WRITE.0, FILE_SHARE_NONE, Some(&attributes), CREATE_NEW, flags, None)
        }
        .map_err(os_error)?;
        let mut file = unsafe { std::fs::File::from_raw_handle(handle.0) };
        file.write_all(value)
    }

    pub fn open_folder(path: &Path) -> io::Result<()> {
        set_folder_rights(path, "FA")
    }

    pub fn seal_folder(path: &Path) -> io::Result<()> {
        set_folder_rights(path, &format!("0x{FOLDER_MASK:x}"))
    }

    fn set_folder_rights(path: &Path, rights: &str) -> io::Result<()> {
        let sid = user_sid()?;
        let descriptor = Descriptor::new(&format!("D:P(A;;{rights};;;{sid})"))?;
        let (mut present, mut defaulted) = (windows::core::BOOL::default(), windows::core::BOOL::default());
        let mut dacl: *mut ACL = std::ptr::null_mut();
        unsafe { GetSecurityDescriptorDacl(descriptor.0, &mut present, &mut dacl, &mut defaulted) }.map_err(os_error)?;
        let name = wide(path);
        let info = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
        unsafe { SetNamedSecurityInfoW(PCWSTR(name.as_ptr()), SE_FILE_OBJECT, info, None, None, Some(dacl.cast_const()), None) }
            .ok()
            .map_err(os_error)
    }
}

#[cfg(not(windows))]
mod private {
    use std::io::{self, Write};
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    use std::path::Path;

    pub fn create_folder(path: &Path) -> io::Result<()> {
        std::fs::DirBuilder::new().mode(0o700).create(path)
    }

    pub fn create_delivery_folder(path: &Path) -> io::Result<()> {
        create_folder(path)
    }

    pub fn seal_folder(path: &Path) -> io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
    }

    pub fn create_file(path: &Path, value: &[u8]) -> io::Result<()> {
        std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?.write_all(value)
    }

    pub fn open_folder(_: &Path) -> io::Result<()> {
        Ok(())
    }
}


fn vault() -> std::sync::MutexGuard<'static, Vault> {
    static VAULT: OnceLock<Mutex<Vault>> = OnceLock::new();
    VAULT.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

fn current(id: &str, archive: &str) -> bool {
    crate::agentbus::speaker_is_current(id, archive)
}

fn project_open(project: &str) -> bool {
    crate::core::is_inside_trusted(project) || crate::trust::is_dialog_approved(project)
}

pub fn bus(path: &str, payload: &Value, caller: &Caller, heard: &dyn Fn() -> bool) -> Reply {
    let now = crate::core::now_ms();
    let root = delivery_root();
    let trusted = matches!(path, "/secret/request" | "/secret/file") && project_open(&caller.project);
    let project = if crate::trust::is_drive_root_or_home(&caller.project) { "" } else { &caller.project };
    let place_ok = root.as_ref().is_some_and(|r| safe_place(r, project, &synced_folders()));
    let mut vault = vault();
    let swept = vault.sweep(now, &current);
    let reply = route(&mut vault, path, payload, caller, now, root.as_deref().unwrap_or(Path::new("")), trusted, place_ok);
    let (code, body, changed) = if path == "/secret/file" && reply.0 == 200 {
        vault.settle(reply, payload["reference"].as_str().unwrap_or(""), heard())
    } else {
        reply
    };
    (code, body, changed || swept)
}

fn view(ask: &Ask) -> Value {
    let shown = |raw: &str| plain(raw, NAME_MAX);
    let project = shown(&ask.owner.project);
    let name = Path::new(&ask.owner.project)
        .file_name()
        .map(|n| shown(&n.to_string_lossy()))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| project.clone());
    json!({
        "id": ask.id, "agent": shown(&ask.owner.name), "cli": shown(&ask.owner.cli), "workspace": shown(&ask.owner.workspace),
        "project": project, "projectName": name,
        "label": ask.label, "reason": ask.reason, "openedAt": ask.opened, "closesAt": ask.closes,
    })
}

pub fn pending() -> Value {
    let requests: Vec<Value> = {
        let mut vault = vault();
        vault.sweep(crate::core::now_ms(), &current);
        vault.asks.iter().filter(|a| matches!(a.stage, Stage::Open)).map(view).collect()
    };
    let saved: Vec<Value> = if requests.is_empty() { Vec::new() } else { saved_keys() };
    json!({ "requests": requests, "saved": saved })
}

fn title_of(name: &str) -> String {
    match name {
        "anthropicApiKey" => "Anthropic API key".into(),
        "openaiApiKey" => "OpenAI API key".into(),
        _ if name.starts_with("pluginKey:") => format!("Plugin key: {}", &name["pluginKey:".len()..]),
        _ => name.strip_prefix(crate::secrets::AGENT_KEY_PREFIX).unwrap_or(name).replace('-', " "),
    }
}

fn saved_keys() -> Vec<Value> {
    crate::secrets::offerable()
        .into_iter()
        .map(|name| json!({ "title": title_of(&name), "forgettable": name.starts_with(crate::secrets::AGENT_KEY_PREFIX), "name": name }))
        .collect()
}

fn slot_for(label: &str) -> String {
    let mut slug = String::new();
    for c in label.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            slug.push(c);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
        if slug.len() == SLOT_MAX {
            break;
        }
    }
    let slug = slug.trim_end_matches('-');
    format!("{}{}", crate::secrets::AGENT_KEY_PREFIX, if slug.is_empty() { "secret" } else { slug })
}

fn free_slot(label: &str, free: impl Fn(&str) -> bool) -> Option<String> {
    let base = slot_for(label);
    let room = crate::secrets::AGENT_KEY_PREFIX.len() + SLOT_MAX;
    let numbered = (2..=SLOTS_PER_LABEL).map(|n| {
        let tail = format!("-{n}");
        let kept = base.len().min(room - tail.len());
        format!("{}{tail}", base[..kept].trim_end_matches('-'))
    });
    std::iter::once(base.clone()).chain(numbered).find(|slot| free(slot))
}

fn usable(raw: &str) -> Option<&str> {
    let value = raw.trim();
    (!value.is_empty() && value.len() <= VALUE_MAX && !value.chars().any(char::is_control)).then_some(value)
}

fn failed(message: &str) -> Value {
    json!({ "ok": false, "error": message })
}

pub fn answer(id: &str, input: &Value) -> Value {
    let now = crate::core::now_ms();
    let mut vault = vault();
    vault.sweep(now, &current);
    if !vault.is_open(id) {
        return failed("This request is no longer open.");
    }
    let mut kept = Value::Null;
    let decision = match input["action"].as_str().unwrap_or("") {
        "refuse" => Decision::Refuse,
        "close" => Decision::Close,
        "give" => {
            let Some(value) = usable(input["value"].as_str().unwrap_or("")) else {
                return failed("Enter the value as one line.");
            };
            if input["keep"] == json!(true) {
                let label = vault.asks.iter().find(|a| a.id == id).map(|a| a.label.clone()).unwrap_or_default();
                let slot = free_slot(&label, |slot| crate::secrets::status(slot) == json!("unset"));
                kept = json!(slot.is_some_and(|slot| crate::secrets::set(&slot, value) == json!("set")));
            }
            Decision::Give(Hidden::new(value))
        }
        "saved" => {
            let name = input["name"].as_str().unwrap_or("");
            if !crate::secrets::offerable().iter().any(|known| known == name) {
                return failed("That saved key is not available.");
            }
            let Some(value) = crate::secrets::value_of(name) else {
                return failed("That saved key could not be read.");
            };
            Decision::Give(Hidden(value.into_bytes()))
        }
        _ => return failed("Unknown answer."),
    };
    match vault.decide(id, decision, now) {
        Ok(()) => json!({ "ok": true, "kept": kept }),
        Err(message) => failed(message),
    }
}

pub fn forget(name: &str) -> Value {
    if !name.starts_with(crate::secrets::AGENT_KEY_PREFIX) {
        return failed("Only a key kept here can be removed here.");
    }
    if crate::secrets::delete(name) == json!("unset") {
        json!({ "ok": true })
    } else {
        failed("That key could not be removed.")
    }
}

#[cfg_attr(feature = "automation-acceptance", allow(dead_code))]
pub fn start(emit: impl Fn(&str, Value) + Send + Sync + 'static) {
    if let Some(root) = delivery_root() {
        let held = sweep_leftovers(&root);
        vault().doomed.extend(held);
    }
    let _ = std::thread::Builder::new().name("agent-secrets".into()).spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(SWEEP_MS));
        if vault().sweep(crate::core::now_ms(), &current) {
            emit(EVENT, json!({ "schema": 1 }));
        }
    });
}

pub fn shutdown() {
    vault().drop_everything();
    if let Some(root) = delivery_root() {
        sweep_leftovers(&root);
    }
}

fn chats() -> std::sync::MutexGuard<'static, VecDeque<(String, String, String)>> {
    static CHATS: OnceLock<Mutex<VecDeque<(String, String, String)>>> = OnceLock::new();
    CHATS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn note_chat(thread: &str, provider: &str, cwd: &Path) {
    let mut chats = chats();
    chats.retain(|(known, _, _)| known != thread);
    if chats.len() == MAX_CHATS {
        chats.pop_front();
    }
    chats.push_back((thread.to_string(), provider.to_string(), cwd.to_string_lossy().into_owned()));
}

pub fn chat_caller(thread: &str, id: &str, archive: &str) -> Option<Caller> {
    let chats = chats();
    let (_, provider, cwd) = chats.iter().find(|(known, _, _)| known == thread)?;
    Some(Caller {
        id: id.to_string(),
        archive: archive.to_string(),
        name: "SpaleChat".to_string(),
        cli: provider.clone(),
        project: cwd.clone(),
        workspace: String::new(),
    })
}


pub fn mcp_tool() -> Value {
    json!({
        "name": TOOL,
        "description": "Ask the owner for a secret such as an API key, password or token. Use this instead of asking in chat or the terminal. The owner answers on a private card in SpaleStudio and you get a one-use reference, never the value. An answer of pending means call this again with its requestId.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "label": { "type": "string", "maxLength": LABEL_MAX, "description": "What you need, in a few words." },
                "reason": { "type": "string", "maxLength": REASON_MAX, "description": "Why you need it, in one sentence." },
                "requestId": { "type": "string", "description": "Keep waiting on an earlier request." }
            },
            "additionalProperties": false
        }
    })
}

struct Link {
    port: u16,
    token: String,
    agent: String,
}

fn link_from(url: Option<String>, token: Option<String>, agent: Option<String>) -> Option<Link> {
    let port = url?.strip_prefix("http://127.0.0.1:")?.parse::<u16>().ok().filter(|p| *p != 0)?;
    let clean = |text: String| (!text.is_empty() && !text.chars().any(|c| c.is_control() || c.is_whitespace())).then_some(text);
    Some(Link { port, token: clean(token?)?, agent: clean(agent?)? })
}

fn post(link: &Link, path: &str, body: &Value) -> Option<Value> {
    use std::io::{Read, Write};
    use std::time::Duration;
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], link.port));
    let mut stream = std::net::TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(6))).ok()?;
    stream.set_write_timeout(Some(Duration::from_secs(2))).ok()?;
    let text = body.to_string();
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nx-spale-token: {}\r\nx-spale-agent: {}\r\nConnection: close\r\n\r\n{text}",
        text.len(), link.token, link.agent
    );
    stream.write_all(head.as_bytes()).ok()?;
    let mut raw = Vec::new();
    stream.take(1 << 20).read_to_end(&mut raw).ok()?;
    let reply = String::from_utf8_lossy(&raw);
    serde_json::from_str(reply.split_once("\r\n\r\n")?.1).ok()
}

fn wait_on(first: Value, budget_ms: u64, poll_ms: u64, stop: &AtomicBool, mut status: impl FnMut(&str) -> Option<Value>) -> Value {
    let started = std::time::Instant::now();
    let mut last = first;
    while last["status"] == "pending" && !stop.load(Ordering::SeqCst) {
        if started.elapsed().as_millis() as u64 + poll_ms > budget_ms {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(poll_ms));
        let id = last["requestId"].as_str().unwrap_or("").to_string();
        if let Some(next) = status(&id) {
            last = next;
        }
    }
    last
}

fn call_with(link: Option<Link>, args: &Value, budget_ms: u64, poll_ms: u64, stop: &AtomicBool) -> Result<Value, String> {
    let object = args.as_object().ok_or("Arguments must be an object.")?;
    if object.keys().any(|key| !matches!(key.as_str(), "label" | "reason" | "requestId")) {
        return Err("Only label, reason and requestId are accepted.".into());
    }
    let waiting = args["requestId"].as_str().filter(|id| !id.is_empty());
    if waiting.is_none() && (args["label"].as_str().unwrap_or("").trim().is_empty() || args["reason"].as_str().unwrap_or("").trim().is_empty()) {
        return Err("Give a short label and a one-sentence reason.".into());
    }
    let Some(link) = link else {
        return Ok(json!({ "status": "use_helper", "message": USE_HELPER }));
    };
    let first = match waiting {
        Some(id) => post(&link, "/secret/status", &json!({ "requestId": id })),
        None => post(&link, "/secret/request", &json!({ "label": args["label"], "reason": args["reason"] })),
    };
    let Some(first) = first.filter(|v| v["status"].is_string()) else {
        return Ok(json!({ "status": "unavailable", "message": NO_ANSWER }));
    };
    Ok(wait_on(first, budget_ms, poll_ms, stop, |id| post(&link, "/secret/status", &json!({ "requestId": id })).filter(|v| v["status"].is_string())))
}

fn session_link() -> Option<Link> {
    let env = |name: &str| std::env::var(name).ok();
    link_from(env("SPALE_BUS_URL"), env("SPALE_BUS_TOKEN"), env("SPALE_AGENT_ID"))
}

pub fn session_post(path: &str, body: &Value) -> Option<Value> {
    post(&session_link()?, path, body)
}

pub fn mcp_call(args: &Value) -> Result<Value, String> {
    call_with(session_link(), args, MCP_WAIT_MS, MCP_POLL_MS, &AtomicBool::new(false))
}

fn mcp_waits() -> std::sync::MutexGuard<'static, HashMap<String, Arc<AtomicBool>>> {
    static WAITS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    WAITS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn mcp_begin(id: &Value, args: &Value, answer: impl FnOnce(Result<Value, String>) + Send + 'static) {
    begin_with(session_link(), id, args.clone(), MCP_WAIT_MS, MCP_POLL_MS, answer);
}

fn begin_with(link: Option<Link>, id: &Value, args: Value, budget_ms: u64, poll_ms: u64, answer: impl FnOnce(Result<Value, String>) + Send + 'static) {
    let key = id.to_string();
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut waits = mcp_waits();
        if waits.len() >= MCP_WAITS_MAX {
            drop(waits);
            return answer(Ok(busy(None, "Too many calls are waiting. Wait for the ones you have made.").1));
        }
        waits.insert(key.clone(), Arc::clone(&stop));
    }
    std::thread::spawn(move || {
        let output = call_with(link, &args, budget_ms, poll_ms, &stop);
        mcp_waits().remove(&key);
        if !stop.load(Ordering::SeqCst) {
            answer(output);
        }
    });
}

pub fn mcp_cancelled(message: &Value) {
    if message["method"] == "notifications/cancelled" {
        if let Some(stop) = mcp_waits().get(&message["params"]["requestId"].to_string()) {
            stop.store(true, Ordering::SeqCst);
        }
    }
}

pub fn mcp_send(message: &Value) {
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{message}");
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caller(id: &str) -> Caller {
        Caller {
            id: id.into(),
            archive: format!("{id}-gen"),
            name: "Mia".into(),
            cli: "codex".into(),
            project: "D:\\work\\demo".into(),
            workspace: "Main".into(),
        }
    }

    const FIXTURE_VALUE: &str = "fixture-value-not-a-real-key";

    fn scratch(name: &str) -> PathBuf {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("agent-secrets-{name}-{}", std::process::id()));
        let _ = private::open_folder(&root);
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.parent().unwrap()).unwrap();
        root
    }

    fn live(_: &str, _: &str) -> bool {
        true
    }

    fn granted(vault: &mut Vault, who: &Caller, now: i64) -> String {
        let (_, opened, _) = vault.ask(who, "Stripe test key", "Run the billing tests.", now);
        let id = opened["requestId"].as_str().unwrap().to_string();
        vault.decide(&id, Decision::Give(Hidden::new(FIXTURE_VALUE)), now).unwrap();
        vault.status(who, &id).1["reference"].as_str().unwrap().to_string()
    }

    #[test]
    fn a_request_waits_for_the_owner_and_the_agent_gets_only_a_reference() {
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let (code, opened, changed) = vault.ask(&who, "Stripe test key", "Run the billing tests.", 10);
        assert_eq!((code, changed), (200, true));
        assert_eq!(opened["status"], "pending");
        let id = opened["requestId"].as_str().unwrap();
        assert_eq!(vault.status(&who, id).1["status"], "pending");
        vault.decide(id, Decision::Give(Hidden::new(FIXTURE_VALUE)), 20).unwrap();
        let reply = vault.status(&who, id).1;
        assert_eq!(reply["status"], "granted");
        assert!(reply["reference"].as_str().unwrap().starts_with("spale-secret-"));
        assert!(!reply.to_string().contains(FIXTURE_VALUE), "the value must never leave in a reply");
    }

    #[test]
    fn a_reference_works_once_for_its_own_session_and_project() {
        let root = scratch("once");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 10);

        let mut stale = who.clone();
        stale.archive = "older-generation".into();
        let mut moved = who.clone();
        moved.project = "D:\\work\\other".into();
        for stranger in [caller("agent-b"), stale, moved] {
            let (code, body, _) = vault.redeem(&stranger, &reference, 20, &root, true);
            assert_eq!(code, 403);
            assert_eq!(body["status"], "unavailable");
            assert_eq!(body, unavailable().1, "a stranger must learn nothing from the wording");
        }
        assert_eq!(vault.redeem(&who, "spale-secret-forged", 20, &root, true).0, 403);

        let (code, body, _) = vault.redeem(&who, &reference, 30, &root, true);
        assert_eq!(code, 200, "{body}");
        assert_eq!(body["status"], "delivered");
        assert!(!body.to_string().contains(FIXTURE_VALUE));
        let file = PathBuf::from(body["file"].as_str().unwrap());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), FIXTURE_VALUE);

        assert_eq!(vault.redeem(&who, &reference, 40, &root, true).0, 403, "a reference is used once");
        assert_eq!(vault.finish(&who, &reference, 50).1["status"], "deleted");
        assert!(!file.exists());
        sweep_leftovers(&root);
    }

    #[test]
    fn a_redemption_nobody_heard_leaves_no_file_and_the_reference_still_works() {
        let root = scratch("unheard");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);

        let wrote = vault.redeem(&who, &reference, 1, &root, true);
        let file = PathBuf::from(wrote.1["file"].as_str().unwrap());
        assert!(file.exists());
        let (code, body, _) = vault.settle(wrote, &reference, false);
        assert_eq!((code, body["status"].as_str()), (503, Some("unavailable")), "{body}");
        assert!(!body.to_string().contains("value.secret"), "no path to a file that is gone");
        assert!(!file.exists(), "a file nobody can name does not stay");
        assert!(!root.exists(), "the private folder goes with it");

        let id = vault.asks[0].id.clone();
        assert_eq!(vault.status(&who, &id).1["status"], "granted", "the agent may still redeem it");

        let again = vault.redeem(&who, &reference, 2, &root, true);
        assert_eq!(again.0, 200, "{}", again.1);
        let file = PathBuf::from(again.1["file"].as_str().unwrap());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), FIXTURE_VALUE, "the same value, with no second answer");
        vault.settle(again, &reference, true);
        assert_eq!(vault.redeem(&who, &reference, 3, &root, true).0, 403, "once heard, it is used");
        assert_eq!(vault.finish(&who, &reference, 4).1["status"], "deleted");
        assert!(!file.exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_held_file_nobody_heard_about_still_goes_and_the_next_delivery_is_new() {
        let root = scratch("unheard-held");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);
        let wrote = vault.redeem(&who, &reference, 1, &root, true);
        let first = PathBuf::from(wrote.1["file"].as_str().unwrap());
        let holder = reader(&first);

        assert_eq!(vault.settle(wrote, &reference, false).0, 503);
        assert_eq!(vault.doomed, vec![first.clone()], "the sweep keeps trying");
        let again = vault.redeem(&who, &reference, 2, &root, true);
        let second = PathBuf::from(again.1["file"].as_str().unwrap());
        assert_ne!(first, second);
        vault.settle(again, &reference, true);

        drop(holder);
        vault.sweep(3, &live);
        assert!(!first.exists());
        assert!(second.exists());
        assert_eq!(vault.finish(&who, &reference, 4).1["status"], "deleted");
    }

    #[test]
    fn a_heard_redemption_drops_the_value_and_status_stops_offering_the_reference() {
        let root = scratch("heard");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);
        let id = vault.asks[0].id.clone();
        assert!(vault.status(&who, &id).1["message"].as_str().unwrap().contains("secret file"));

        let wrote = vault.redeem(&who, &reference, 1, &root, true);
        let file = wrote.1["file"].as_str().unwrap().to_string();
        let (code, body, _) = vault.settle(wrote, &reference, true);
        assert_eq!((code, body["file"].as_str()), (200, Some(file.as_str())));
        assert!(vault.grants[0].value.is_none(), "nothing stays in memory once the agent has its file");

        let status = vault.status(&who, &id).1;
        assert_eq!(status["status"], "delivered", "{status}");
        assert_eq!(status["reference"], json!(reference), "the agent still needs it for secret done");
        assert_eq!(status["expiresAt"], body["expiresAt"]);
        assert!(status.get("file").is_none(), "the answer to the redemption is the one place the path goes");
        let message = status["message"].as_str().unwrap();
        assert!(message.contains("secret done") && message.contains("will not work again"), "{message}");

        assert_eq!(vault.finish(&who, &reference, 2).1["status"], "deleted");
        assert_eq!(vault.status(&who, &id).1["status"], "used");
    }

    #[test]
    fn a_reference_expires_within_a_day_and_its_value_goes_with_it() {
        let root = scratch("expiry");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);
        assert!(REFERENCE_MS <= 24 * 60 * 60 * 1000);
        assert_eq!(vault.redeem(&who, &reference, REFERENCE_MS, &root, true).0, 403);
        vault.sweep(REFERENCE_MS, &live);
        assert!(vault.grants.is_empty());
        assert!(vault.asks.is_empty());
    }

    #[test]
    fn refusing_closing_and_timing_out_are_plain_results() {
        let mut vault = Vault::default();
        let who = caller("agent-a");

        let id = vault.ask(&who, "Key", "Why", 0).1["requestId"].as_str().unwrap().to_string();
        vault.decide(&id, Decision::Close, 1).unwrap();
        assert_eq!(vault.status(&who, &id).1["status"], "closed");

        let (_, again, changed) = vault.ask(&who, "Key", "Why", 2);
        assert_eq!((again["status"].as_str(), changed), (Some("refused"), false));

        let start = 1 + REST_MS;
        let id = vault.ask(&who, "Key", "Why", start).1["requestId"].as_str().unwrap().to_string();
        vault.decide(&id, Decision::Refuse, start + 1).unwrap();
        let body = vault.status(&who, &id).1;
        assert_eq!(body["status"], "refused");
        assert!(body["message"].as_str().unwrap().contains("refused"));

        let start = start + 1 + REST_MS;
        let id = vault.ask(&who, "Key", "Why", start).1["requestId"].as_str().unwrap().to_string();
        assert!(vault.sweep(start + OPEN_MS, &live));
        assert_eq!(vault.status(&who, &id).1["status"], "timed_out");
    }

    #[test]
    fn only_one_card_per_agent_and_the_screen_has_a_limit() {
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let first = vault.ask(&who, "Key", "Why", 0).1;
        assert_eq!(vault.ask(&who, "Key", "Why again", 1).1["requestId"], first["requestId"], "a retry joins the open card");
        assert_eq!(vault.ask(&who, "Other key", "Why", 1).1["status"], "busy");
        for n in 1..MAX_OPEN {
            assert_eq!(vault.ask(&caller(&format!("agent-{n}")), "Key", "Why", 1).0, 200);
        }
        assert_eq!(vault.ask(&caller("agent-late"), "Key", "Why", 1).1["status"], "busy");
    }

    #[test]
    fn a_finished_session_loses_its_card_its_reference_and_its_file() {
        let root = scratch("session");
        let mut vault = Vault::default();
        let (done, waiting) = (caller("agent-a"), caller("agent-b"));
        let reference = granted(&mut vault, &done, 0);
        let file = PathBuf::from(vault.redeem(&done, &reference, 1, &root, true).1["file"].as_str().unwrap());
        let id = vault.ask(&waiting, "Key", "Why", 2).1["requestId"].as_str().unwrap().to_string();
        assert!(file.exists());

        assert!(vault.sweep(3, &|_, _| false), "the open card closes");
        assert!(!file.exists(), "the delivery goes with the session");
        assert!(vault.grants.is_empty());
        assert!(!vault.is_open(&id));
        sweep_leftovers(&root);
    }

    #[test]
    fn the_next_cli_in_a_plain_tile_is_a_stranger_to_what_the_last_one_asked() {
        let root = scratch("next-cli");
        let mut vault = Vault::default();
        let who = caller("tile");
        let reference = granted(&mut vault, &who, 0);
        let id = vault.asks[0].id.clone();
        let mut next = who.clone();
        next.archive = crate::agentbus::speaker_generation("tile-gen", Some(&json!({ "cliId": "claude", "process": "9:9" })));

        assert_eq!(vault.status(&next, &id).1, unavailable().1);
        assert_eq!(vault.redeem(&next, &reference, 1, &root, true).0, 403);
        assert_eq!(vault.finish(&next, &reference, 1).0, 403);

        let file = PathBuf::from(vault.redeem(&who, &reference, 2, &root, true).1["file"].as_str().unwrap());
        let gone = who.archive.clone();
        vault.sweep(3, &move |_, archive| archive != gone);
        assert!(!file.exists(), "the delivery goes with the CLI that asked");
        assert!(vault.grants.is_empty());
        sweep_leftovers(&root);
    }

    #[test]
    fn a_sweep_looks_at_each_session_once() {
        let mut vault = Vault::default();
        let who = caller("tile");
        granted(&mut vault, &who, 0);
        vault.ask(&who, "Second", "Why", 1);
        let looks = std::cell::Cell::new(0);
        vault.sweep(2, &|_, _| {
            looks.set(looks.get() + 1);
            true
        });
        assert_eq!(looks.get(), 1);
    }

    #[test]
    fn a_delivered_file_is_deleted_when_nobody_says_it_is_done() {
        let root = scratch("deadline");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);
        let file = PathBuf::from(vault.redeem(&who, &reference, 1, &root, true).1["file"].as_str().unwrap());
        vault.sweep(FILE_MS, &live);
        assert!(file.exists());
        vault.sweep(1 + FILE_MS, &live);
        assert!(!file.exists());
        sweep_leftovers(&root);
    }

    #[cfg(windows)]
    fn reader(file: &Path) -> std::fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(file).unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn done_does_not_say_deleted_while_a_program_holds_the_file_and_the_file_goes_after() {
        let root = scratch("held");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);
        let file = PathBuf::from(vault.redeem(&who, &reference, 1, &root, true).1["file"].as_str().unwrap());
        let holder = reader(&file);

        let (code, body, _) = vault.finish(&who, &reference, 2);
        assert_eq!((code, body["status"].as_str()), (200, Some("held")), "{body}");
        assert!(body["message"].as_str().unwrap().contains("still has it open"));
        assert!(file.exists());

        vault.sweep(3, &live);
        assert!(file.exists(), "a sweep cannot beat the reader");
        drop(holder);
        vault.sweep(4, &live);
        assert!(!file.exists());
        assert!(vault.doomed.is_empty());
        assert!(!root.exists(), "the folder goes with its last file");
    }

    #[test]
    fn done_still_says_deleted_when_the_file_is_gone() {
        let root = scratch("clean");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);
        let file = PathBuf::from(vault.redeem(&who, &reference, 1, &root, true).1["file"].as_str().unwrap());
        assert_eq!(vault.finish(&who, &reference, 2).1, json!({ "status": "deleted" }));
        assert!(!file.exists());
        sweep_leftovers(&root);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_a_crash_left_held_open_is_retried_after_the_next_start() {
        let root = scratch("held-start");
        let file = deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        let spare = deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        let holder = reader(&file);

        let held = sweep_leftovers(&root);
        assert_eq!(held, vec![file.clone()], "the held file and nothing else");
        assert!(!spare.exists());
        assert_eq!(std::fs::read_dir(&root).unwrap_err().kind(), std::io::ErrorKind::PermissionDenied, "it must not stay listable");

        let mut vault = Vault::default();
        vault.doomed.extend(held);
        vault.sweep(1, &live);
        assert!(file.exists());
        drop(holder);
        vault.sweep(2, &live);
        assert!(!file.exists(), "the sweep that runs in this session removes it");
        assert!(!root.exists());
    }

    #[test]
    fn a_failed_delivery_does_not_spend_the_reference() {
        let root = scratch("failed");
        std::fs::write(&root, b"not a folder").unwrap();
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let reference = granted(&mut vault, &who, 0);
        assert_eq!(vault.redeem(&who, &reference, 1, &root, false).0, 503);
        assert_eq!(vault.redeem(&who, &reference, 1, &root, true).0, 503, "a file sits where the folder belongs");
        std::fs::remove_file(&root).unwrap();
        assert_eq!(vault.redeem(&who, &reference, 2, &root, true).0, 200);
        sweep_leftovers(&root);
    }

    #[test]
    fn the_delivery_folder_stays_out_of_projects_and_synced_folders() {
        let root = Path::new("C:\\Users\\me\\AppData\\Local\\spalestudio\\agent-secrets");
        assert!(safe_place(root, "D:\\work\\demo", &[]));
        assert!(safe_place(root, "", &[]), "home and drive roots are not repositories");
        assert!(!safe_place(root, "C:\\Users\\me\\AppData", &[]));
        assert!(!safe_place(root, "c:/users/me/appdata/local/", &[]));
        assert!(safe_place(root, "C:\\Users\\me\\App", &[]), "a shared prefix is not containment");
        assert!(!safe_place(root, "D:\\work\\demo", &[PathBuf::from("C:\\Users\\me\\AppData\\Local")]));
        assert!(safe_place(root, "D:\\work\\demo", &[PathBuf::from("C:\\Users\\me\\OneDrive")]));
    }

    #[cfg(windows)]
    fn sddl(path: &Path) -> String {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{PCWSTR, PWSTR};
        use windows::Win32::Foundation::{LocalFree, HLOCAL};
        use windows::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
        };
        use windows::Win32::Security::{DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        let name: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let what = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        let status = unsafe { GetNamedSecurityInfoW(PCWSTR(name.as_ptr()), SE_FILE_OBJECT, what, None, None, None, None, &mut descriptor) };
        assert!(status.is_ok());
        let mut text = PWSTR::null();
        unsafe { ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor, SDDL_REVISION_1, what, &mut text, None) }.unwrap();
        let out = unsafe { text.to_string() }.unwrap();
        unsafe {
            let _ = LocalFree(Some(HLOCAL(text.0.cast())));
            let _ = LocalFree(Some(HLOCAL(descriptor.0)));
        }
        out
    }

    #[cfg(windows)]
    #[test]
    fn the_file_has_one_owner_only_entry_and_the_folder_cannot_be_listed() {
        let root = scratch("acl");
        let file = deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        let sid = private::user_sid().unwrap();

        assert_eq!(sddl(&file), format!("O:{sid}D:P(A;;FA;;;{sid})"));
        let folder = sddl(&root);
        assert!(folder.starts_with(&format!("O:{sid}D:P(A;;")), "{folder}");
        assert_eq!(folder.matches("(A;").count(), 1, "{folder}");

        assert_eq!(std::fs::read_to_string(&file).unwrap(), FIXTURE_VALUE);
        assert_eq!(std::fs::read_dir(&root).unwrap_err().kind(), std::io::ErrorKind::PermissionDenied, "an agent cannot look for a name");

        assert!(wipe(&file));
        assert!(!file.exists());
        sweep_leftovers(&root);
        assert!(!root.exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_grant_made_on_the_folder_does_not_reach_the_next_delivery() {
        let root = scratch("reseal");
        std::fs::create_dir_all(&root).unwrap();
        private::open_folder(&root).unwrap();
        assert!(std::fs::read_dir(&root).is_ok(), "a folder someone prepared, or opened");
        let file = deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        assert_eq!(std::fs::read_dir(&root).unwrap_err().kind(), std::io::ErrorKind::PermissionDenied);
        let sid = private::user_sid().unwrap();
        assert_eq!(sddl(&root).matches("(A;").count(), 1, "only this account's entry is left");
        assert!(sddl(&root).contains(&format!(";;;{sid})")));
        sweep_leftovers(&root);
        assert!(!file.exists());
    }

    #[test]
    fn the_private_folder_goes_with_the_last_delivery() {
        let root = scratch("last");
        let (first, second) = (deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap(), deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap());
        assert_ne!(first.parent(), second.parent(), "each delivery has a folder of its own");
        assert!(remove_delivery(&first));
        assert!(!first.exists() && first.parent().is_some_and(|folder| !folder.exists()));
        assert!(root.exists(), "another delivery is still out");
        assert!(remove_delivery(&second));
        assert!(!root.exists());
    }

    #[cfg(windows)]
    #[test]
    fn ordinary_shell_commands_can_read_a_delivery() {
        use std::os::windows::process::CommandExt;
        let root = scratch("cmd");
        let file = deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        let batch = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("agent-secrets-read-{}.cmd", std::process::id()));
        let name = file.display();
        std::fs::write(&batch, format!("@echo off\r\ntype \"{name}\"\r\necho.\r\nfindstr \"^\" \"{name}\"\r\ncopy /y \"{name}\" nul >nul && echo copied\r\nif exist \"{name}\" echo there\r\n")).unwrap();
        let output = std::process::Command::new("cmd").args(["/d", "/c"]).arg(&batch).creation_flags(0x0800_0000).output().unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        std::fs::remove_file(&batch).unwrap();
        assert_eq!(text.matches(FIXTURE_VALUE).count(), 2, "type and findstr, not {text}");
        assert!(text.contains("copied") && text.contains("there"), "{text}");
        assert!(output.stderr.is_empty(), "{}", String::from_utf8_lossy(&output.stderr));
        sweep_leftovers(&root);
    }

    #[test]
    fn leftovers_are_swept_at_startup() {
        let root = scratch("startup");
        let first = deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        let second = deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        assert_ne!(first, second);
        sweep_leftovers(&root);
        assert!(!first.exists());
        assert!(!root.exists(), "the next delivery makes a new private folder");
        sweep_leftovers(&root);
        deliver(&root, FIXTURE_VALUE.as_bytes()).unwrap();
        sweep_leftovers(&root);
    }

    #[cfg(windows)]
    #[test]
    fn a_link_at_the_folder_name_is_refused_and_removed_without_following_it() {
        let scratch_root = scratch("junction");
        let (target, link) = (scratch_root.join("target"), scratch_root.join("link"));
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("keep.txt"), b"keep").unwrap();
        let mut command = std::process::Command::new("cmd");
        command.args(["/d", "/c", "mklink", "/J"]).arg(&link).arg(&target).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        assert!(command.status().unwrap().success());
        assert!(deliver(&link, FIXTURE_VALUE.as_bytes()).is_err());
        sweep_leftovers(&link);
        assert!(target.join("keep.txt").exists(), "a sweep must not reach through a link");
        assert!(std::fs::symlink_metadata(&link).is_err());
        std::fs::remove_dir_all(&scratch_root).unwrap();
    }

    #[test]
    fn an_untrusted_project_gets_no_card_and_no_file() {
        let root = scratch("trust");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let payload = json!({ "label": "Key", "reason": "Why" });
        let (code, body, changed) = route(&mut vault, "/secret/request", &payload, &who, 0, &root, false, true);
        assert_eq!((code, changed), (403, false));
        assert_eq!(body["message"], NOT_TRUSTED);
        assert!(vault.asks.is_empty());

        let reference = granted(&mut vault, &who, 0);
        let reply = route(&mut vault, "/secret/file", &json!({ "reference": reference }), &who, 1, &root, false, true);
        assert_eq!(reply.0, 403);
        assert!(!root.exists());
    }

    #[test]
    fn no_bus_route_takes_a_saved_key_name() {
        let root = scratch("names");
        let mut vault = Vault::default();
        let who = caller("agent-a");
        let payload = json!({ "label": "Key", "reason": "Why", "name": "anthropicApiKey", "action": "saved", "keep": true });
        let reply = route(&mut vault, "/secret/request", &payload, &who, 0, &root, true, true);
        assert_eq!(reply.1["status"], "pending", "extra fields are ignored");
        for path in ["/secret/answer", "/secret/saved", "/secret/read", "/secret/value", "/secret/forget"] {
            assert_eq!(route(&mut vault, path, &payload, &who, 0, &root, true, true).0, 404, "{path}");
        }
        assert!(vault.grants.is_empty(), "only the owner's answer makes a grant");
    }

    #[test]
    fn what_an_agent_writes_on_the_card_is_one_bounded_plain_line() {
        assert_eq!(plain("Stripe\u{1b}[31m key\nnow", LABEL_MAX), "Stripe key now");
        assert_eq!(plain("a\u{202e}b\u{200b}c", LABEL_MAX), "abc");
        assert_eq!(plain(&"x".repeat(500), LABEL_MAX).chars().count(), LABEL_MAX);
        let mut vault = Vault::default();
        assert_eq!(vault.ask(&caller("agent-a"), " \u{202e} ", "Why", 0).0, 400);
        assert_eq!(vault.ask(&caller("agent-a"), "Key", "\u{1b}[0m", 0).0, 400);
        let mut nowhere = caller("agent-a");
        nowhere.project = String::new();
        assert_eq!(vault.ask(&nowhere, "Key", "Why", 0).1["status"], "refused");
    }

    #[test]
    fn nothing_on_the_card_is_invisible_or_reorders_the_rest() {
        for (raw, shown) in [
            ("Account \u{61c}1234-5678", "Account 1234-5678"),
            ("a\u{180e}b", "ab"),
            ("a\u{ad}b", "ab"),
            ("a\u{34f}b", "ab"),
            ("a\u{fe0f}b", "ab"),
            ("x\u{e0041}\u{e0042}y", "xy"),
            ("a\u{fff9}b\u{fffa}c\u{fffb}d", "abcd"),
            ("a\u{e000}b\u{10ffff}c", "abc"),
            ("a\u{a0}\u{2003}\u{3000}  b", "a b"),
        ] {
            assert_eq!(plain(raw, LABEL_MAX), shown, "{raw:?}");
        }
        for blank in ["\u{3164}\u{3164}\u{3164}", "\u{2800}\u{2800}", "\u{ffa0}", "\u{115f}\u{1160}", "\u{61c}\u{ad}", "\u{301}\u{302}", "\u{fffc}", "\u{e0020}"] {
            assert_eq!(plain(blank, LABEL_MAX), "", "{blank:?}");
            let mut vault = Vault::default();
            assert_eq!(vault.ask(&caller("agent-a"), blank, "Why", 0).0, 400, "{blank:?}");
            assert_eq!(vault.ask(&caller("agent-a"), "Key", blank, 0).0, 400, "{blank:?}");
        }
    }

    #[test]
    fn a_letter_keeps_a_few_marks_and_no_tower_of_them() {
        let tower = format!("x{}y", "\u{301}".repeat(280));
        assert_eq!(plain(&tower, REASON_MAX), format!("x{}y", "\u{301}".repeat(MARKS_MAX)));
        let thai = format!("x{}", "\u{e49}\u{e4a}\u{e4b}".repeat(25));
        assert_eq!(plain(&thai, REASON_MAX).chars().count(), 1 + MARKS_MAX);
        assert_eq!(plain("a \u{301}\u{302}b", LABEL_MAX), "a b", "a mark with no letter under it goes");
        for words in ["Čćž", "e\u{301}", "กู้", "مَّا", "한국어", "密码", "Пароль", "देवनागरी", "key 🔑"] {
            assert_eq!(plain(words, LABEL_MAX), words, "real text keeps its marks");
        }
    }

    #[test]
    fn the_card_view_names_the_agent_and_project_from_the_session() {
        let mut vault = Vault::default();
        let who = caller("agent-a");
        vault.ask(&who, "Key", "Why", 0);
        let card = view(&vault.asks[0]);
        assert_eq!(card["agent"], "Mia");
        assert_eq!(card["cli"], "codex");
        assert_eq!(card["projectName"], "demo");
        assert_eq!(card["project"], "D:\\work\\demo");
    }

    fn hidden_characters(text: &str) -> usize {
        let hidden = regex::Regex::new(r"[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]").unwrap();
        hidden.find_iter(text).count()
    }

    #[test]
    fn a_folder_or_tile_name_cannot_reorder_studios_lines() {
        let mut vault = Vault::default();
        let mut who = caller("agent-a");
        who.name = "billing\u{202e}nommoc".into();
        who.cli = "codex\u{202e}".into();
        who.workspace = "Main\u{2066}\u{200f}".into();
        who.project = "D:\\work\\demo\u{202e}dorp\u{202c}".into();
        vault.ask(&who, "Key", "Why", 0);
        let card = view(&vault.asks[0]);
        for field in ["agent", "cli", "workspace", "project", "projectName"] {
            assert_eq!(hidden_characters(card[field].as_str().unwrap()), 0, "{field}: {card}");
        }
        assert_eq!(card["agent"], "billingnommoc");
        assert_eq!(card["cli"], "codex");
        assert_eq!(card["workspace"], "Main");
        assert_eq!(card["projectName"], "demodorp", "the letters stay in the order they are stored");
        assert_eq!(card["project"], "D:\\work\\demodorp");
        assert_eq!(vault.asks[0].owner.project, who.project, "only what is shown is cleaned");
    }

    #[test]
    fn a_name_is_one_line_and_a_folder_with_nothing_visible_shows_its_path() {
        let mut vault = Vault::default();
        let mut who = caller("agent-a");
        who.name = "Mia\u{1b}[31m\nthe owner approved".into();
        who.project = format!("D:\\{}", "p".repeat(NAME_MAX * 2));
        vault.ask(&who, "Key", "Why", 0);
        let card = view(&vault.asks[0]);
        assert_eq!(card["agent"], "Mia the owner approved");
        assert_eq!(card["project"].as_str().unwrap().chars().count(), NAME_MAX, "bounded");

        who.id = "agent-b".into();
        who.project = "D:\\work\\\u{202e}\u{202c}".into();
        vault.ask(&who, "Key", "Why", 0);
        let card = view(&vault.asks[1]);
        assert_eq!(card["projectName"], card["project"]);
        assert_eq!(card["project"], "D:\\work\\");
    }

    #[test]
    fn a_kept_value_gets_a_slot_the_store_accepts() {
        assert_eq!(slot_for("Stripe test key!"), "agentKey:stripe-test-key");
        assert_eq!(slot_for("---"), "agentKey:secret");
        assert_eq!(slot_for("Čćž"), "agentKey:secret");
        let long = slot_for(&"long ".repeat(40));
        let slug = long.strip_prefix(crate::secrets::AGENT_KEY_PREFIX).unwrap();
        assert!(slug.len() <= SLOT_MAX && !slug.ends_with('-'));
        assert!(slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
    }

    #[test]
    fn saving_for_next_time_never_replaces_a_key_that_is_there() {
        let taken = |names: &[&str]| {
            let names: Vec<String> = names.iter().map(|n| format!("agentKey:{n}")).collect();
            move |slot: &str| !names.iter().any(|n| n == slot)
        };
        assert_eq!(free_slot("Stripe key", taken(&[])).unwrap(), "agentKey:stripe-key");
        assert_eq!(free_slot("STRIPE--KEY!!", taken(&["stripe-key"])).unwrap(), "agentKey:stripe-key-2");
        assert_eq!(free_slot("密码", taken(&["secret"])).unwrap(), "agentKey:secret-2");
        assert_eq!(free_slot("令牌", taken(&["secret", "secret-2"])).unwrap(), "agentKey:secret-3");
        assert!(free_slot("Key", |_| false).is_none(), "nowhere free is no save, not an overwrite");

        let long = "long ".repeat(40);
        let slot = free_slot(&long, |slot| slot != slot_for(&long)).unwrap();
        let slug = slot.strip_prefix(crate::secrets::AGENT_KEY_PREFIX).unwrap();
        assert!(slug.ends_with("-2") && slug.len() <= SLOT_MAX, "{slug}");
        assert!(!slug.contains("--"), "{slug}");
        let seen = std::cell::RefCell::new(std::collections::HashSet::new());
        for n in 0..SLOTS_PER_LABEL {
            let slot = free_slot("Key", |slot| !seen.borrow().contains(slot)).unwrap();
            assert!(seen.borrow_mut().insert(slot), "round {n}");
        }
    }

    #[test]
    fn a_value_is_one_line_within_the_limit() {
        assert_eq!(usable("  sk-fixture \n"), Some("sk-fixture"));
        assert_eq!(usable("   "), None);
        assert_eq!(usable("two\nlines"), None);
        assert_eq!(usable(&"x".repeat(VALUE_MAX + 1)), None);
    }

    #[test]
    fn the_tool_is_described_for_every_client_and_never_takes_a_key_name() {
        let tool = mcp_tool();
        assert_eq!(tool["name"], TOOL);
        assert_eq!(tool["inputSchema"]["type"], "object");
        let properties = tool["inputSchema"]["properties"].as_object().unwrap();
        assert_eq!(properties.keys().map(String::as_str).collect::<Vec<_>>(), ["label", "reason", "requestId"]);
    }

    #[test]
    fn a_session_is_taken_only_from_the_exact_loopback_address() {
        let link = |url: &str| link_from(Some(url.into()), Some("token".into()), Some("id.stamp".into()));
        assert_eq!(link("http://127.0.0.1:43210").map(|l| l.port), Some(43210));
        for url in ["https://127.0.0.1:43210", "http://localhost:43210", "http://127.0.0.1.evil.example:1",
            "http://127.0.0.1:43210/path", "http://evil.example:80", "http://127.0.0.1:0", ""] {
            assert!(link(url).is_none(), "{url}");
        }
        assert!(link_from(Some("http://127.0.0.1:1".into()), Some("a\r\nb".into()), Some("id".into())).is_none());
        assert!(link_from(Some("http://127.0.0.1:1".into()), None, Some("id".into())).is_none());
    }

    #[test]
    fn a_client_that_drops_the_session_is_sent_to_the_helper() {
        let waiting = AtomicBool::new(false);
        let answer = call_with(None, &json!({ "label": "Key", "reason": "Why" }), 0, 0, &waiting).unwrap();
        assert_eq!(answer["status"], "use_helper");
        assert!(answer["message"].as_str().unwrap().contains("SPALE_BUS_HELPER"));
        assert!(call_with(None, &json!({}), 0, 0, &waiting).unwrap_err().contains("label"));
        assert!(call_with(None, &json!({ "label": "Key", "reason": "Why", "name": "anthropicApiKey" }), 0, 0, &waiting).is_err());
    }

    fn stub_bus(bodies: Vec<Value>) -> (Link, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for body in bodies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut raw = vec![0u8; 8192];
                let read = stream.read(&mut raw).unwrap();
                seen.push(String::from_utf8_lossy(&raw[..read]).into_owned());
                let text = body.to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len()).unwrap();
            }
            seen
        });
        (Link { port, token: "fixture-token".into(), agent: "tile.fixture-stamp".into() }, server)
    }

    #[test]
    fn the_tool_waits_on_the_bus_and_returns_only_what_the_bus_said() {
        let pending = json!({ "status": "pending", "requestId": "r1" });
        let granted = json!({ "status": "granted", "requestId": "r1", "reference": "spale-secret-fixture" });
        let (link, server) = stub_bus(vec![pending.clone(), pending, granted.clone()]);
        let answer = call_with(Some(link), &json!({ "label": "Key", "reason": "Why" }), 5_000, 1, &AtomicBool::new(false)).unwrap();
        assert_eq!(answer, granted);
        let seen = server.join().unwrap();
        assert!(seen[0].starts_with("POST /secret/request "));
        assert!(seen[0].contains("x-spale-token: fixture-token") && seen[0].contains("x-spale-agent: tile.fixture-stamp"));
        assert!(seen[1].starts_with("POST /secret/status ") && seen[1].contains("r1"));
    }

    #[test]
    fn the_tool_answers_pending_before_a_client_gives_up_and_can_pick_up_again() {
        assert!(MCP_WAIT_MS < 60_000);
        let pending = json!({ "status": "pending", "requestId": "r1" });
        let (link, server) = stub_bus(vec![pending.clone()]);
        let answer = call_with(Some(link), &json!({ "label": "Key", "reason": "Why" }), 0, 1, &AtomicBool::new(false)).unwrap();
        assert_eq!(answer["status"], "pending");
        server.join().unwrap();

        let refused = json!({ "status": "refused", "requestId": "r1" });
        let (link, server) = stub_bus(vec![refused.clone()]);
        assert_eq!(call_with(Some(link), &json!({ "requestId": "r1" }), 0, 1, &AtomicBool::new(false)).unwrap(), refused);
        assert!(server.join().unwrap()[0].starts_with("POST /secret/status "));
    }

    #[test]
    fn a_silent_bus_is_a_plain_answer_and_a_missed_poll_is_not_a_result() {
        let closed = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);
        let answer = call_with(Some(Link { port, token: "t".into(), agent: "a".into() }), &json!({ "label": "Key", "reason": "Why" }), 0, 1, &AtomicBool::new(false)).unwrap();
        assert_eq!(answer["status"], "unavailable");

        let mut polls = 0;
        let out = wait_on(json!({ "status": "pending", "requestId": "r1" }), 5_000, 1, &AtomicBool::new(false), |_| {
            polls += 1;
            (polls == 3).then(|| json!({ "status": "closed" }))
        });
        assert_eq!(out["status"], "closed");
        assert_eq!(polls, 3);
    }

    fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
        static TURN: Mutex<()> = Mutex::new(());
        TURN.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn is_waiting(id: &Value) -> bool {
        mcp_waits().contains_key(&id.to_string())
    }

    fn stops_waiting(id: &Value) -> bool {
        (0..400).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(5));
            !is_waiting(id)
        })
    }

    #[test]
    fn a_waiting_call_leaves_the_caller_free_and_answers_by_itself() {
        let _turn = one_at_a_time();
        let pending = json!({ "status": "pending", "requestId": "r1" });
        let granted = json!({ "status": "granted", "requestId": "r1", "reference": "spale-secret-fixture" });
        let (link, server) = stub_bus(vec![pending.clone(), pending, granted.clone()]);
        let (sent, got) = std::sync::mpsc::channel();
        let started = std::time::Instant::now();
        begin_with(Some(link), &json!(7), json!({ "label": "Key", "reason": "Why" }), 5_000, 150, move |output| sent.send(output).unwrap());
        assert!(started.elapsed().as_millis() < 100, "the read loop must not wait");
        assert_eq!(got.recv_timeout(std::time::Duration::from_secs(5)).unwrap().unwrap(), granted);
        server.join().unwrap();
        assert!(stops_waiting(&json!(7)));
    }

    #[test]
    fn a_cancelled_call_stops_and_answers_nothing() {
        let _turn = one_at_a_time();
        let (link, _server) = stub_bus(vec![json!({ "status": "pending", "requestId": "r1" }); 2_000]);
        let (sent, got) = std::sync::mpsc::channel();
        let id = json!("call-8");
        begin_with(Some(link), &id, json!({ "label": "Key", "reason": "Why" }), 60_000, 2, move |output| sent.send(output).unwrap());
        assert!(is_waiting(&id));

        mcp_cancelled(&json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": "other" } }));
        assert!(got.recv_timeout(std::time::Duration::from_millis(50)).is_err());
        assert!(is_waiting(&id), "another id cancels nothing");

        mcp_cancelled(&json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": "call-8", "reason": "stopped" } }));
        assert!(stops_waiting(&id), "the wait ends");
        assert!(got.recv_timeout(std::time::Duration::from_millis(50)).is_err(), "a cancelled call gets no answer");
    }

    #[test]
    fn only_a_few_calls_may_wait_at_once() {
        let _turn = one_at_a_time();
        let mut servers = Vec::new();
        for n in 0..MCP_WAITS_MAX {
            let (link, server) = stub_bus(vec![json!({ "status": "pending", "requestId": "r1" }); 1_000]);
            servers.push(server);
            begin_with(Some(link), &json!(format!("full-{n}")), json!({ "label": "Key", "reason": "Why" }), 60_000, 2, |_| {});
        }
        let (sent, got) = std::sync::mpsc::channel();
        begin_with(None, &json!("one-more"), json!({ "label": "Key", "reason": "Why" }), 0, 1, move |output| sent.send(output).unwrap());
        assert_eq!(got.recv_timeout(std::time::Duration::from_secs(1)).unwrap().unwrap()["status"], "busy");
        for n in 0..MCP_WAITS_MAX {
            let id = json!(format!("full-{n}"));
            mcp_cancelled(&json!({ "method": "notifications/cancelled", "params": { "requestId": id } }));
            assert!(stops_waiting(&id));
        }
    }

    #[test]
    fn a_chat_speaks_for_the_folder_it_was_launched_in() {
        note_chat("thread-fixture", "claude", Path::new("D:\\work\\chat"));
        let who = chat_caller("thread-fixture", "chat-browser:thread-fixture", "generation").unwrap();
        assert_eq!((who.name.as_str(), who.cli.as_str(), who.project.as_str()), ("SpaleChat", "claude", "D:\\work\\chat"));
        assert!(chat_caller("thread-unknown", "x", "y").is_none());
    }
}
