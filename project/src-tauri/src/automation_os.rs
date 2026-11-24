use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
const MAX_BYTES: u64 = 512 * 1024 * 1024;
const LIFETIME: u64 = 15 * 60 * 1000;
const EXTENSIONS: &[&str] = &[
    "txt", "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "mp4", "webm", "mov", "ogv",
    "mp3", "wav", "ogg", "m4a", "flac", "aac",
];
const ACTIVE_EXTENSIONS: &[&str] = &[
    "html", "htm", "svg", "doc", "docx", "docm", "dot", "dotx", "dotm", "xls", "xlsx", "xlsm",
    "xlsb", "xlt", "xltx", "xltm", "ppt", "pptx", "pptm", "pps", "ppsx", "ppsm", "pot", "potx",
    "potm", "odt", "ods", "odp", "rtf",
];
#[derive(Clone, Copy, PartialEq, Eq)]
struct Identity(u32, u32, u32, u32, u32);
struct Snapshot {
    session: String,
    path: PathBuf,
    identity: Identity,
    file: Option<File>,
    zone: Option<File>,
    parents: Vec<File>,
    bytes: u64,
    sha256: String,
    expires: u64,
}
#[derive(Default)]
struct State {
    snapshots: BTreeMap<PathBuf, Snapshot>,
    live: BTreeSet<String>,
    folders: BTreeMap<String, FolderLease>,
}
struct FolderLease {
    session: String,
    _guards: Vec<File>,
    expires: u64,
}
fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(State::default()))
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn hex(data: impl AsRef<[u8]>) -> String {
    data.as_ref().iter().map(|v| format!("{v:02x}")).collect()
}
fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| format!("Missing external-view {key}"))
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "file_external_plan"
            | "file_open_external"
            | "document_external_plan"
            | "document_open_external"
            | "url_external_plan"
            | "url_open_external"
            | "agent_log_folder_reveal"
            | "reports_folder_reveal"
    )
}
fn is_active(name: &str) -> bool {
    matches!(name, "document_external_plan" | "document_open_external")
}
fn is_url(name: &str) -> bool {
    matches!(name, "url_external_plan" | "url_open_external")
}
fn is_plan(name: &str) -> bool {
    matches!(
        name,
        "file_external_plan" | "document_external_plan" | "url_external_plan"
    )
}
fn is_folder(name: &str) -> bool {
    matches!(name, "agent_log_folder_reveal" | "reports_folder_reveal")
}
fn folder_target(name: &str) -> Result<PathBuf, String> {
    match name {
        "agent_log_folder_reveal" => Ok(crate::agent::log_directory_path()),
        "reports_folder_reveal" => Ok(crate::system::reports_dir()),
        _ => Err("No named app folder for this operation".into()),
    }
}
fn folder_plan_at(path: &Path) -> Result<(Value, Vec<File>), String> {
    let exists = path
        .try_exists()
        .map_err(|_| "Cannot inspect the named app folder")?;
    let pin = if exists {
        path
    } else {
        path.parent().ok_or("Named app folder has no parent")?
    };
    let guards = crate::automation_browser::lock_directory(pin)?;
    let id = identity(guards.last().ok_or("Named app folder is unavailable")?)?;
    if !pin.is_dir() {
        return Err("The named app folder or its parent is unavailable".into());
    }
    Ok((
        json!({"path":path,"exists":exists,"identity":[id.0,id.1,id.2,id.3,id.4],"createsNamedFolder":!exists,"scope":"app-selected OS-profile folder; may show filenames from other projects","operation":"request Windows Explorer to display this exact app folder"}),
        guards,
    ))
}
fn prepare_folder_at(path: &Path, review: &Value) -> Result<Vec<File>, String> {
    let (fresh, mut guards) = folder_plan_at(path)?;
    if &fresh != review {
        return Err("The named folder changed after review; request fresh approval".into());
    }
    if fresh["exists"] == false {
        fs::create_dir(path).map_err(|_| {
            "The named folder appeared or could not be created; inspect and request fresh approval"
        })?;
        guards.extend(crate::automation_browser::lock_directory(path)?);
    }
    Ok(guards)
}
fn folder_command(path: &Path) -> Result<std::process::Command, String> {
    #[cfg(windows)]
    {
        use std::os::windows::{ffi::OsStringExt, process::CommandExt};
        use windows::Win32::System::SystemInformation::GetWindowsDirectoryW;
        let mut buffer = vec![0u16; 32768];
        let n = unsafe { GetWindowsDirectoryW(Some(&mut buffer)) } as usize;
        if n == 0 || n >= buffer.len() {
            return Err("The Windows folder is unavailable".into());
        }
        let windows = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..n]));
        let mut command = std::process::Command::new(windows.join("explorer.exe"));
        command.arg(path).creation_flags(0x08000000);
        Ok(command)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("Folder reveal requires Windows".into())
    }
}
fn extension(path: &Path) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !EXTENSIONS.contains(&ext.as_str()) {
        return Err("External automation viewing supports PDF/TXT and listed raster/audio/video formats only; Office, SVG/HTML, scripts, shortcuts, executables and URLs require manual handling".into());
    }
    Ok(ext)
}
fn active_extension(path: &Path) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ACTIVE_EXTENSIONS.contains(&ext.as_str()) {
        return Err("Choose a supported HTML/SVG or Office document extension; executable, script, shortcut and generic command files are never accepted".into());
    }
    Ok(ext)
}
fn view_extension(path: &Path, active: bool) -> Result<String, String> {
    if active {
        active_extension(path)
    } else {
        extension(path)
    }
}

struct Handler {
    executable: PathBuf,
    args: Vec<String>,
    review: Value,
    _file: File,
    _parents: Vec<File>,
}
fn association_value(
    association: &str,
    protocol: bool,
    executable: bool,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        use windows::{
            core::{HSTRING, PWSTR},
            Win32::UI::Shell::{
                AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCF_NOFIXUPS, ASSOCF_NONE,
                ASSOCF_NOTRUNCATE, ASSOCSTR_COMMAND, ASSOCSTR_EXECUTABLE,
            },
        };
        let flags = ASSOCF_NONE
            | ASSOCF_NOTRUNCATE
            | ASSOCF_NOFIXUPS
            | if protocol {
                ASSOCF_IS_PROTOCOL
            } else {
                ASSOCF_NONE
            };
        let mut buffer = vec![0u16; 8192];
        let mut size = buffer.len() as u32;
        let result = unsafe {
            AssocQueryStringW(
                flags,
                if executable {
                    ASSOCSTR_EXECUTABLE
                } else {
                    ASSOCSTR_COMMAND
                },
                &HSTRING::from(association),
                &HSTRING::from("open"),
                Some(PWSTR(buffer.as_mut_ptr())),
                &mut size,
            )
        };
        if result.is_err() || size == 0 || size as usize > buffer.len() {
            return Err("The existing default application has no bounded direct open association; use the app's manual Open action".into());
        }
        let text = String::from_utf16(&buffer[..size as usize - 1])
            .map_err(|_| "The existing application association is invalid")?;
        if text.is_empty() || text.chars().any(char::is_control) {
            return Err("The existing application association is invalid".into());
        }
        Ok(text)
    }
    #[cfg(not(windows))]
    {
        let _ = (association, protocol, executable);
        Err("Reviewed external opening requires Windows".into())
    }
}
fn command_parts(command: &str) -> Result<Vec<String>, String> {
    if command.is_empty() || command.len() > 8192 || command.chars().any(char::is_control) {
        return Err("Unsupported registered open command".into());
    }
    #[cfg(windows)]
    {
        use windows::{
            core::HSTRING,
            Win32::{
                Foundation::{LocalFree, HLOCAL},
                UI::Shell::CommandLineToArgvW,
            },
        };
        let mut count = 0;
        let parts = unsafe { CommandLineToArgvW(&HSTRING::from(command), &mut count) };
        if parts.is_null() {
            return Err("Cannot parse the registered open command".into());
        }
        let result = (|| {
            if !(2..=10).contains(&count) {
                return Err(
                    "The registered command requires unsupported arguments or DDE; use manual Open"
                        .into(),
                );
            }
            unsafe { std::slice::from_raw_parts(parts, count as usize) }
                .iter()
                .map(|part| {
                    unsafe { part.to_string() }
                        .map_err(|_| "Invalid registered argument".to_owned())
                })
                .collect()
        })();
        unsafe {
            let _ = LocalFree(Some(HLOCAL(parts.cast())));
        };
        result
    }
    #[cfg(not(windows))]
    {
        Err("Reviewed external opening requires Windows".into())
    }
}
fn handler_arguments(executable: &Path, parts: &[String]) -> Result<Vec<String>, String> {
    let exe = executable.to_string_lossy();
    if !executable.is_absolute()
        || exe.starts_with(['\\', '/'])
        || exe.contains(['%', '\r', '\n', '\0'])
        || executable
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("exe"))
        || parts.first().is_none_or(|p| !p.eq_ignore_ascii_case(&exe))
    {
        return Err("Only an exact local registered executable is supported; indirect, packaged, script and shell handlers require manual Open".into());
    }
    let base = executable
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if [
        "cmd.exe",
        "powershell.exe",
        "pwsh.exe",
        "wscript.exe",
        "cscript.exe",
        "mshta.exe",
        "rundll32.exe",
        "regsvr32.exe",
        "explorer.exe",
        "bash.exe",
        "sh.exe",
        "wsl.exe",
        "python.exe",
        "pythonw.exe",
        "node.exe",
        "java.exe",
        "javaw.exe",
        "msiexec.exe",
    ]
    .contains(&base.as_str())
    {
        return Err("Command interpreters and indirect launchers are not document viewers".into());
    }
    let tail: Vec<String> = parts[1..].iter().map(|p| p.to_ascii_lowercase()).collect();
    if base == "winword.exe" && (tail == ["/n", "%1", "/o", "%u"] || tail == ["/n", "/dde"]) {
        return Ok(vec!["/n".into(), "{target}".into()]);
    }
    if base == "excel.exe" && tail == ["/dde"] {
        return Ok(vec!["{target}".into()]);
    }
    let mut targets = 0;
    let mut args = Vec::new();
    for part in &parts[1..] {
        if matches!(part.as_str(), "%1" | "%l" | "%L") {
            targets += 1;
            args.push("{target}".into());
            continue;
        }
        let allowed = match base.as_str() {
            "chrome.exe" | "msedge.exe" | "brave.exe" | "vivaldi.exe" | "opera.exe" => {
                part == "--single-argument"
            }
            "firefox.exe" => matches!(part.as_str(), "-osint" | "-url"),
            "winword.exe" => matches!(part.to_ascii_lowercase().as_str(), "/n" | "/q" | "/safe"),
            "excel.exe" => matches!(
                part.to_ascii_lowercase().as_str(),
                "/e" | "/embed" | "/x" | "/r" | "/s" | "/safemode"
            ),
            "powerpnt.exe" => matches!(part.to_ascii_lowercase().as_str(), "/o" | "/s"),
            "soffice.exe" => matches!(
                part.as_str(),
                "--writer" | "--calc" | "--impress" | "--view"
            ),
            _ => false,
        };
        if !allowed {
            return Err("The registered handler uses unsupported flags, secrets, DDE or additional placeholders. No command was launched; use manual Open".into());
        }
        args.push(part.clone());
    }
    if targets != 1 {
        return Err("The registered open command must contain exactly one document/URL placeholder; DDE-only and multi-target associations require manual Open".into());
    }
    Ok(args)
}
fn handler_from_values(
    association: &str,
    executable: &str,
    command: &str,
) -> Result<Handler, String> {
    let path = PathBuf::from(executable);
    let parts = command_parts(command)?;
    let args = handler_arguments(&path, &parts)?;
    let office_adaptation = parts
        .iter()
        .any(|p| p.eq_ignore_ascii_case("/dde") || p.eq_ignore_ascii_case("%u"));
    let parents = crate::automation_browser::lock_directory(
        path.parent().ok_or("Registered handler has no parent")?,
    )?;
    let mut file = open(&path, false)?;
    let id = identity(&file)?;
    let (bytes, sha256) = fingerprint(&mut file)?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot inspect the registered executable")?;
    let mut magic = [0u8; 2];
    file.read_exact(&mut magic)
        .map_err(|_| "The registered executable is incomplete")?;
    if magic != *b"MZ" {
        return Err("The registered handler is not a Windows executable".into());
    }
    let review = json!({"association":association,"executable":path,"executableBytes":bytes,"executableSha256":sha256,"identity":[id.0,id.1,id.2,id.3,id.4],"arguments":args,"registeredCommandSha256":hex(Sha256::digest(command.as_bytes())),"method":if office_adaptation{"recognized Office shell template adapted to documented direct opening of this single snapshot; no DDE or private shell placeholders forwarded"}else{"exact registered executable and finite registered arguments; no shell or handler fallback"},"officeDirectOpenAdaptation":office_adaptation});
    Ok(Handler {
        executable: path,
        args,
        review,
        _file: file,
        _parents: parents,
    })
}
fn resolve_handler(association: &str, protocol: bool) -> Result<Handler, String> {
    handler_from_values(
        association,
        &association_value(association, protocol, true)?,
        &association_value(association, protocol, false)?,
    )
}
fn decode_navigation_component(raw: &str, plus: bool) -> Result<String, String> {
    let mut bytes = Vec::with_capacity(raw.len());
    let raw = raw.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' {
            let h = raw.get(i + 1).and_then(|c| (*c as char).to_digit(16));
            let l = raw.get(i + 2).and_then(|c| (*c as char).to_digit(16));
            let (Some(h), Some(l)) = (h, l) else {
                return Err("Invalid URL encoding".into());
            };
            bytes.push((h * 16 + l) as u8);
            i += 3;
        } else {
            bytes.push(if plus && raw[i] == b'+' { b' ' } else { raw[i] });
            i += 1;
        }
    }
    let decoded = String::from_utf8(bytes).map_err(|_| "Navigation URLs require UTF-8 text")?;
    if decoded.contains(['%', '\\', '"', '\''])
        || decoded
            .chars()
            .any(|c| c.is_control() || (c.is_whitespace() && c != ' '))
    {
        return Err("Nested encoding, controls and quoted URL components are unsupported".into());
    }
    Ok(decoded)
}
fn credential_shaped(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect();
    words.iter().any(|word| {
        matches!(
            *word,
            "token"
                | "secret"
                | "password"
                | "passwd"
                | "credential"
                | "credentials"
                | "authorization"
                | "bearer"
                | "apikey"
                | "accesskey"
                | "privatekey"
                | "sessionid"
                | "signature"
                | "jwt"
                | "oauth"
        )
    }) || ["ghp_", "github_pat_", "sk-", "akia", "eyjhbg"]
        .iter()
        .any(|prefix| lower.contains(prefix))
}
fn navigation_words(value: &str, max: usize, anchor: bool) -> bool {
    if value.is_empty()
        || value.len() > max
        || credential_shaped(value)
        || !value
            .chars()
            .all(|c| c.is_alphanumeric() || "-_.".contains(c) || (!anchor && " ,".contains(c)))
    {
        return false;
    }
    value.split(|c: char| !c.is_alphanumeric()).all(|word| {
        word.chars().count() <= 24
            && !(word.len() >= 16
                && word.chars().any(|c| c.is_ascii_digit())
                && word.chars().any(|c| c.is_ascii_alphabetic()))
    })
}
fn url_target(raw: &str) -> Result<String, String> {
    if raw.is_empty()
        || raw.len() > 2048
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || raw.contains(['\\', '"', '\''])
    {
        return Err("Choose a plain HTTP(S) URL without credentials, controls or quoting".into());
    }
    let mut url = url::Url::parse(raw).map_err(|_| "Invalid HTTP(S) URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(
            "External URL opening accepts only HTTP(S) URLs without userinfo or credentials".into(),
        );
    }
    let path = decode_navigation_component(url.path(), false)?;
    if credential_shaped(&path) {
        return Err("Credential-shaped navigation paths are unsupported".into());
    }
    if let Some(query) = url.query() {
        let mut pairs = Vec::new();
        let mut seen = BTreeSet::new();
        for pair in query.split('&') {
            let (key, value) = pair
                .split_once('=')
                .ok_or("Navigation queries require named values")?;
            let key = decode_navigation_component(key, true)?;
            let value = decode_navigation_component(value, true)?;
            let group = if matches!(key.as_str(), "q" | "query" | "search") {
                "search"
            } else {
                key.as_str()
            };
            if pairs.len() >= 8 || !seen.insert(group.to_owned()) {
                return Err("Duplicate or excessive navigation query keys are unsupported".into());
            }
            let valid = match key.as_str() {
                "q" | "query" | "search" => navigation_words(&value, 160, false),
                "page" | "limit" | "offset" => {
                    !value.is_empty()
                        && value.len() <= 6
                        && value.bytes().all(|c| c.is_ascii_digit())
                        && value
                            .parse::<u32>()
                            .is_ok_and(|n| n <= if key == "limit" { 1000 } else { 100000 })
                }
                "lang" | "hl" | "locale" => {
                    let parts: Vec<_> = value.split('-').collect();
                    (1..=3).contains(&parts.len())
                        && parts.iter().all(|p| {
                            (2..=8).contains(&p.len()) && p.bytes().all(|c| c.is_ascii_alphabetic())
                        })
                }
                "sort" => matches!(
                    value.as_str(),
                    "relevance" | "date" | "name" | "title" | "asc" | "desc"
                ),
                "order" => matches!(value.as_str(), "asc" | "desc"),
                _ => false,
            };
            if !valid {
                return Err("Only nonsecret readable search, numeric paging, language, sort and order query values are supported; credentials, redirects and opaque data require manual opening".into());
            }
            pairs.push((key, value));
        }
        url.set_query(None);
        url.query_pairs_mut().extend_pairs(&pairs);
    }
    if let Some(fragment) = url.fragment() {
        let fragment = decode_navigation_component(fragment, false)?;
        if !navigation_words(&fragment, 96, true) {
            return Err("Only a nonsecret section-name fragment is supported; OAuth state, text directives and routed payloads require manual opening".into());
        }
        url.set_fragment(Some(&fragment));
    }
    Ok(url.to_string())
}
fn url_review(url: &str, handler: &Value) -> Value {
    let mut review = json!({"url":url,"handler":handler,"effect":"Open this exact HTTP(S) address in the reviewed existing application. The browser may reuse signed-in accounts, cookies and current profile permissions, make network requests or trigger site actions. This grants no credentials, trust, automation access or persistent configuration. Studio does not fetch the URL. Navigation text must be nonsecret: validation rejects recognizable credentials and opaque payloads but cannot determine the meaning of every ordinary word.","supportedQueryKeys":["q","query","search","page","limit","offset","lang","hl","locale","sort","order"],"fragmentPolicy":"nonsecret readable section name only; no OAuth payload or text directive"});
    review["revision"] = json!(hex(Sha256::digest(review.to_string().as_bytes())));
    review
}
fn launch_exact(
    handler: &Handler,
    target: &str,
    expected: &Value,
    opener: impl FnOnce(&mut std::process::Command) -> Result<(), String>,
) -> Result<(), String> {
    if handler.review != *expected {
        return Err("The reviewed default application, executable bytes or registered arguments changed; plan and approve again".into());
    }
    let mut command = std::process::Command::new(&handler.executable);
    for arg in &handler.args {
        command.arg(if arg == "{target}" { target } else { arg });
    }
    command.env_clear().envs(crate::term::fresh_env());
    command.current_dir(
        handler
            .executable
            .parent()
            .ok_or("Handler parent unavailable")?,
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    opener(&mut command)
}
fn native_open(command: &mut std::process::Command) -> Result<(), String> {
    command
        .spawn()
        .map(|_| ())
        .map_err(|_| "The reviewed application did not accept the open request".into())
}
fn identity(file: &File) -> Result<Identity, String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| "Cannot verify external-view file identity")?;
        if info.dwFileAttributes & 0x400 != 0 || info.nNumberOfLinks != 1 {
            return Err("Linked external-view files are not supported".into());
        }
        Ok(Identity(
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
            info.ftCreationTime.dwHighDateTime,
            info.ftCreationTime.dwLowDateTime,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = file;
        Err("Reviewed OS viewing is available on Windows only".into())
    }
}
fn open(path: &Path, deleting: bool) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options
            .custom_flags(0x00200000)
            .share_mode(if deleting { 0 } else { 1 });
        if deleting {
            options.access_mode(0x80000000 | 0x00010000 | 0x00000100);
        }
    }
    let file = options
        .open(path)
        .map_err(|_| "External-view file is busy or unavailable")?;
    let meta = file
        .metadata()
        .map_err(|_| "Cannot inspect external-view file")?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err("Choose a regular document/media file no larger than 512 MiB".into());
    }
    identity(&file)?;
    Ok(file)
}
fn fingerprint(file: &mut File) -> Result<(u64, String), String> {
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot read reviewed file")?;
    let mut hash = Sha256::new();
    let mut count = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| "Cannot read reviewed file")?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > MAX_BYTES {
            return Err("Reviewed file exceeds 512 MiB".into());
        }
        hash.update(&buffer[..n]);
    }
    Ok((count, hex(hash.finalize())))
}
fn snapshot_path(
    session: &str,
    path: &Path,
    root: &Path,
    sha256: &str,
    active: bool,
) -> Result<PathBuf, String> {
    let ext = view_extension(path, active)?;
    let key = hex(Sha256::digest(
        json!([session, path, sha256]).to_string().as_bytes(),
    ));
    Ok(root.join(format!(".spale-external-{}.{}", &key[..40], ext)))
}
fn plan(session: &str, name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if !handles(name) {
        return Err("Unsupported external-view operation".into());
    }
    let path = Path::new(field(input, "path")?);
    let ext = view_extension(path, is_active(name))?;
    crate::automation::check_path(&path.to_string_lossy(), root)?;
    let _parents = crate::automation_browser::lock_directory(
        path.parent().ok_or("Source parent unavailable")?,
    )?;
    crate::automation::check_path(&path.to_string_lossy(), root)?;
    let (bytes, sha256) = fingerprint(&mut open(path, false)?)?;
    if matches!(name, "file_open_external" | "document_open_external")
        && (input["expectedSha256"] != sha256 || input["expectedSize"].as_u64() != Some(bytes))
    {
        return Err("Document changed; read file_external_plan again before approval".into());
    }
    let target = snapshot_path(session, path, Path::new(root), &sha256, is_active(name))?;
    crate::automation::check_path(&target.to_string_lossy(), root)?;
    let mut review = json!({"path":path,"bytes":bytes,"sha256":sha256,"snapshotPath":target,"snapshotReadOnly":true,"snapshotLifetimeMinutes":15,"application":"OS default file handler","sourceEditing":false,"cleanup":"On expiry/revocation Studio attempts exact-identity deletion. If another application keeps the snapshot locked it may remain at the disclosed path; the original is never removed or modified."});
    if is_active(name) {
        let handler = resolve_handler(&format!(".{ext}"), false)?;
        review["handler"] = handler.review;
        review["activeContent"] = json!(true);
        review["internetZone"] = json!(3);
        review["effect"]=json!("Open this exact active-document snapshot using the reviewed existing application. Scripts, macros, formulas, external links and embedded objects may request network/local-file access or execute actions under that viewer's existing OS-user permissions and prompts. Studio does not grant trust, enable macros, install credentials or bypass viewer protections. Snapshot carries Internet-zone metadata. Relative assets resolve from the disclosed snapshot folder and may differ from the source.");
        review["revision"] = json!(hex(Sha256::digest(review.to_string().as_bytes())));
        if name == "document_open_external" && input["expectedRevision"] != review["revision"] {
            return Err("The document, viewer or registered arguments changed; read document_external_plan again".into());
        }
    }
    Ok(review)
}
pub fn preflight(session: &str, name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if is_url(name) {
        let url = url_target(field(input, "url")?)?;
        let scheme = url::Url::parse(&url)
            .map_err(|_| "Invalid URL")?
            .scheme()
            .to_owned();
        let handler = resolve_handler(&scheme, true)?;
        let review = url_review(&url, &handler.review);
        if name == "url_open_external" {
            if input["expectedRevision"] != review["revision"] {
                return Err(
                    "The URL or registered browser changed; read url_external_plan again".into(),
                );
            }
            state().lock().unwrap().live.insert(session.into());
        }
        return Ok(review);
    }
    if is_folder(name) {
        if input.as_object().is_none_or(|o| !o.is_empty()) {
            return Err("Named app-folder reveal accepts no path or other arguments".into());
        }
        let review = folder_plan_at(&folder_target(name)?)?.0;
        state().lock().unwrap().live.insert(session.into());
        return Ok(review);
    }
    let review = plan(session, name, input, root)?;
    let target = PathBuf::from(review["snapshotPath"].as_str().unwrap());
    let mut s = state().lock().unwrap();
    if let Some(snapshot) = s.snapshots.get(&target) {
        if snapshot.session != session
            || snapshot.expires <= now()
            || snapshot.sha256 != review["sha256"]
        {
            return Err(
                "External-view snapshot is unavailable; inspect again after cleanup".into(),
            );
        }
    } else {
        if fs::symlink_metadata(&target).is_ok() {
            return Err(
                "The planned snapshot filename already exists and will not be overwritten".into(),
            );
        }
        if s.snapshots.len() >= 2
            || s.snapshots.values().map(|v| v.bytes).sum::<u64>()
                + review["bytes"].as_u64().unwrap()
                > MAX_BYTES
        {
            return Err("At most two external-view snapshots totaling 512 MiB may be active; wait for expiry or end access".into());
        }
    }
    if matches!(name, "file_open_external" | "document_open_external") {
        s.live.insert(session.into());
    }
    Ok(review)
}
fn create_snapshot(
    session: &str,
    source: &Path,
    target: &Path,
    expected: &str,
    expected_size: u64,
    active: bool,
    recheck: impl FnOnce() -> Result<(), String>,
) -> Result<Snapshot, String> {
    let _source_parents = crate::automation_browser::lock_directory(
        source.parent().ok_or("Source parent unavailable")?,
    )?;
    let parents = crate::automation_browser::lock_directory(
        target.parent().ok_or("Snapshot parent unavailable")?,
    )?;
    recheck()?;
    let mut source_file = open(source, false)?;
    let (bytes, sha256) = fingerprint(&mut source_file)?;
    if sha256 != expected || bytes != expected_size {
        return Err("Reviewed document changed before snapshot creation".into());
    }
    source_file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot read reviewed document")?;
    let mut writer = crate::automation_browser::create_new_file(target)
        .map_err(|_| "Cannot reserve a new external-view snapshot; existing files were kept")?;
    let copied = (|| -> std::io::Result<()> {
        let count = std::io::copy(&mut source_file, &mut writer)?;
        if count != bytes {
            return Err(std::io::Error::other("Incomplete snapshot"));
        }
        writer.sync_all()
    })();
    if copied.is_err() {
        return Err(format!(
            "Snapshot copy failed; original kept. Inspect the new partial snapshot at {}",
            target.display()
        ));
    }
    let id = identity(&writer)?;
    let zone = if active {
        use std::io::Write;
        let mut stream = target.as_os_str().to_os_string();
        stream.push(":Zone.Identifier");
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1);
        }
        let stream = PathBuf::from(stream);
        let mut file = options.open(&stream).map_err(|_| {
            "Could not preserve Internet-zone protections; no active document was launched"
        })?;
        file.write_all(b"[ZoneTransfer]\r\nZoneId=3\r\n")
            .and_then(|_| file.sync_all())
            .map_err(|_| {
                "Could not finish Internet-zone metadata; no active document was launched"
            })?;
        drop(file);
        let mut reader = open(&stream, false)?;
        let mut data = Vec::new();
        (&mut reader)
            .take(128)
            .read_to_end(&mut data)
            .map_err(|_| "Cannot verify Internet-zone protections")?;
        if identity(&reader)? != id || data != b"[ZoneTransfer]\r\nZoneId=3\r\n" {
            return Err("Internet-zone metadata changed; no active document was launched".into());
        }
        Some(reader)
    } else {
        None
    };
    let mut permissions = writer
        .metadata()
        .map_err(|_| "Cannot inspect snapshot permissions")?
        .permissions();
    permissions.set_readonly(true);
    writer
        .set_permissions(permissions)
        .map_err(|_| "Cannot make snapshot read-only; inspect the disclosed snapshot path")?;
    drop(writer);
    let mut reader = open(target, false)?;
    if identity(&reader)? != id || fingerprint(&mut reader)? != (bytes, sha256.clone()) {
        return Err(
            "Snapshot identity or bytes changed before it could be locked; nothing was launched"
                .into(),
        );
    }
    Ok(Snapshot {
        session: session.into(),
        path: target.into(),
        identity: id,
        file: Some(reader),
        zone,
        parents,
        bytes,
        sha256,
        expires: now().saturating_add(LIFETIME),
    })
}
fn cleanup(mut snapshot: Snapshot) -> Result<(), String> {
    drop(snapshot.zone.take());
    drop(snapshot.file.take());
    let mut file = open(&snapshot.path, true)?;
    if identity(&file)? != snapshot.identity {
        return Err("Snapshot was replaced; replacement was preserved".into());
    }
    if fingerprint(&mut file)? != (snapshot.bytes, snapshot.sha256.clone()) {
        return Err("Snapshot was edited after its guard closed; edited copy was preserved".into());
    }
    let mut permissions = file
        .metadata()
        .map_err(|_| "Cannot inspect snapshot permissions")?
        .permissions();
    permissions.set_readonly(false);
    file.set_permissions(permissions)
        .map_err(|_| "Cannot clear owned snapshot read-only attribute")?;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{
                FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
            },
        };
        let info = FILE_DISPOSITION_INFO {
            DeleteFile: true.into(),
        };
        unsafe{SetFileInformationByHandle(HANDLE(file.as_raw_handle()),FileDispositionInfo,&info as *const _ as *const std::ffi::c_void,std::mem::size_of_val(&info) as u32)}.map_err(|_|"OS application still holds the snapshot; remove the disclosed snapshot manually after closing it")?;
    }
    drop(file);
    snapshot.parents.clear();
    Ok(())
}
pub fn execute(
    session: &str,
    name: &str,
    input: &Value,
    root: &str,
    native_review: &Value,
) -> Result<Value, String> {
    if is_url(name) {
        let url = url_target(field(input, "url")?)?;
        let scheme = url::Url::parse(&url)
            .map_err(|_| "Invalid URL")?
            .scheme()
            .to_owned();
        let handler = resolve_handler(&scheme, true)?;
        let review = url_review(&url, &handler.review);
        if is_plan(name) {
            return Ok(review);
        }
        if review != *native_review || input["expectedRevision"] != review["revision"] {
            return Err("The reviewed URL or application changed; plan and approve again".into());
        }
        let s = state().lock().unwrap();
        if !s.live.contains(session) {
            return Err("External URL session was revoked before launch".into());
        }
        launch_exact(&handler, &url, &review["handler"], native_open)?;
        return Ok(
            json!({"accepted":true,"completed":false,"url":url,"application":handler.review["executable"],"existingBrowserAuthority":true,"note":"Exact application launch was accepted. This does not confirm page load, network completion or resulting site actions."}),
        );
    }
    if is_folder(name) {
        if input.as_object().is_none_or(|o| !o.is_empty()) {
            return Err("Named app-folder reveal accepts no path or other arguments".into());
        }
        let mut s = state().lock().unwrap();
        if !s.live.contains(session) {
            return Err("Folder reveal session was revoked".into());
        }
        let path = folder_target(name)?;
        let guards = prepare_folder_at(&path, native_review)?;
        folder_command(&path)?
            .spawn()
            .map_err(|_| "Windows Explorer did not accept the folder request")?;
        s.folders.insert(
            name.into(),
            FolderLease {
                session: session.into(),
                _guards: guards,
                expires: now().saturating_add(60_000),
            },
        );
        return Ok(
            json!({"accepted":true,"completed":false,"path":path,"scope":"app-selected OS-profile folder","contentsReturned":false,"note":"Explorer display requested; this grants no arbitrary-path or file-content access. Folder identity is guarded for at most one minute or until access ends."}),
        );
    }
    let review = plan(session, name, input, root)?;
    if is_plan(name) {
        return Ok(review);
    }
    if review != *native_review {
        return Err(
            "The external document review changed before execution; plan and approve again".into(),
        );
    }
    let handler = if is_active(name) {
        Some(resolve_handler(
            &format!(".{}", active_extension(Path::new(field(input, "path")?))?),
            false,
        )?)
    } else {
        None
    };
    if handler
        .as_ref()
        .is_some_and(|handler| handler.review != review["handler"])
    {
        return Err("The registered active-document handler changed after review".into());
    }
    let mut s = state().lock().unwrap();
    if !s.live.contains(session) {
        return Err("External-view session was revoked before launch".into());
    }
    let target = PathBuf::from(review["snapshotPath"].as_str().unwrap());
    if !s.snapshots.contains_key(&target) {
        if s.snapshots.len() >= 2
            || s.snapshots.values().map(|v| v.bytes).sum::<u64>()
                + review["bytes"].as_u64().unwrap()
                > MAX_BYTES
        {
            return Err("External-view snapshot capacity changed; inspect again".into());
        }
        let source = Path::new(field(input, "path")?);
        let snapshot = create_snapshot(
            session,
            source,
            &target,
            field(input, "expectedSha256")?,
            input["expectedSize"]
                .as_u64()
                .ok_or("Missing expectedSize")?,
            is_active(name),
            || {
                crate::automation::check_path(&source.to_string_lossy(), root)?;
                crate::automation::check_path(&target.to_string_lossy(), root)
            },
        )?;
        s.snapshots.insert(target.clone(), snapshot);
    }
    let snapshot = s.snapshots.get(&target).ok_or("Snapshot unavailable")?;
    if snapshot.session != session
        || snapshot.expires <= now()
        || snapshot.sha256 != review["sha256"]
    {
        return Err("Snapshot expired or changed; inspect again".into());
    }
    if let Some(handler) = handler {
        if snapshot.zone.is_none() {
            return Err(
                "The active snapshot has no held Internet-zone metadata; no document was launched"
                    .into(),
            );
        }
        launch_exact(
            &handler,
            &target.to_string_lossy(),
            &review["handler"],
            native_open,
        )?;
    } else {
        crate::fsgit::open_external(&target.to_string_lossy())?;
    }
    Ok(
        json!({"accepted":true,"completed":false,"sourcePath":input["path"],"snapshotPath":target,"snapshotReadOnly":true,"bytes":snapshot.bytes,"sha256":snapshot.sha256,"expiresAt":snapshot.expires,"note":"OS launch request accepted; this does not confirm that an application opened the snapshot. Original-file editing is not supported.","cleanup":review["cleanup"]}),
    )
}
fn remove_matching(test: impl Fn(&Snapshot) -> bool) {
    let mut s = state().lock().unwrap();
    let paths: Vec<_> = s
        .snapshots
        .iter()
        .filter(|(_, v)| test(v))
        .map(|(p, _)| p.clone())
        .collect();
    for path in paths {
        if let Some(snapshot) = s.snapshots.remove(&path) {
            if let Err(error) = cleanup(snapshot) {
                eprintln!(
                    "Agent Access snapshot cleanup at {}: {error}",
                    path.display()
                );
            }
        }
    }
}
pub fn prune(at: u64) {
    remove_matching(|s| s.expires <= at);
    state()
        .lock()
        .unwrap()
        .folders
        .retain(|_, f| f.expires > at);
}
pub fn revoke_session(session: &str) {
    {
        let mut s = state().lock().unwrap();
        s.live.remove(session);
        s.folders.retain(|_, f| f.session != session);
    }
    remove_matching(|s| s.session == session);
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("spale-os-fixture-{}", crate::core::new_uuid()));
        fs::create_dir(&root).unwrap();
        root
    }
    #[test]
    fn automation_os_named_folder_review_binds_identity_without_enumerating_or_launching() {
        let dir = fixture();
        let target = dir.join("app-logs");
        let (review, guards) = folder_plan_at(&target).unwrap();
        assert_eq!(review["createsNamedFolder"], true);
        drop(guards);
        assert!(!target.exists());
        let guards = prepare_folder_at(&target, &review).unwrap();
        assert!(target.is_dir());
        let moved = dir.join("moved");
        assert!(fs::rename(&target, &moved).is_err());
        drop(guards);
        fs::write(target.join("private-log.txt"), "not returned").unwrap();
        let (existing, guards) = folder_plan_at(&target).unwrap();
        assert_eq!(existing["exists"], true);
        assert!(!existing.to_string().contains("private-log"));
        drop(guards);
        fs::rename(&target, &moved).unwrap();
        fs::create_dir(&target).unwrap();
        assert!(prepare_folder_at(&target, &existing).is_err());
        let command = folder_command(&target).unwrap();
        let program = Path::new(command.get_program());
        assert!(program.is_absolute());
        assert_eq!(program.file_name().unwrap(), "explorer.exe");
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            vec![target.as_os_str()]
        );
        assert!(folder_target("arbitrary_folder").is_err());
        assert!(folder_plan_at(&dir.join("missing/child")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_os_format_whitelist_excludes_executable_and_active_documents() {
        for safe in ["a.TXT", "a.pdf", "a.PNG", "a.mp3", "a.mp4"] {
            assert!(extension(Path::new(safe)).is_ok());
        }
        for bad in [
            "a.exe",
            "a.ps1",
            "a.cmd",
            "a.lnk",
            "a.url",
            "a.html",
            "a.svg",
            "a.doc",
            "a.docx",
            "a.docm",
            "a.xlsx",
            "a.xlsm",
            "https://example.invalid",
        ] {
            assert!(extension(Path::new(bad)).is_err());
        }
    }
    #[test]
    fn automation_os_snapshot_is_exact_readable_immutable_and_cleanup_keeps_source() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = fixture();
        let source = dir.join("source.txt");
        let target = dir.join("snapshot.txt");
        fs::write(&source, b"reviewed bytes").unwrap();
        let hash = hex(Sha256::digest(b"reviewed bytes"));
        assert!(create_snapshot(
            "fixture",
            &source,
            &target,
            &"0".repeat(64),
            14,
            false,
            || Ok(())
        )
        .is_err());
        assert!(!target.exists());
        let snapshot =
            create_snapshot("fixture", &source, &target, &hash, 14, false, || Ok(())).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"reviewed bytes");
        assert!(OpenOptions::new().write(true).open(&target).is_err());
        assert!(fs::rename(&target, dir.join("moved.txt")).is_err());
        let reader = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&target)
            .unwrap();
        drop(reader);
        assert!(create_snapshot("fixture", &source, &target, &hash, 14, false, || Ok(())).is_err());
        cleanup(snapshot).unwrap();
        assert!(!target.exists());
        assert_eq!(fs::read(&source).unwrap(), b"reviewed bytes");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_os_cleanup_refuses_replacement_identity() {
        let dir = fixture();
        let source = dir.join("source.txt");
        let target = dir.join("snapshot.txt");
        fs::write(&source, b"reviewed bytes").unwrap();
        let mut snapshot = create_snapshot(
            "fixture",
            &source,
            &target,
            &hex(Sha256::digest(b"reviewed bytes")),
            14,
            false,
            || Ok(()),
        )
        .unwrap();
        drop(snapshot.file.take());
        let mut permissions = fs::metadata(&target).unwrap().permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&target, permissions).unwrap();
        fs::remove_file(&target).unwrap();
        fs::write(&target, b"user replacement").unwrap();
        assert!(cleanup(snapshot).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"user replacement");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_os_active_formats_and_url_validation_remain_finite() {
        for name in [
            "a.html", "a.svg", "a.docx", "a.docm", "a.xls", "a.xlsx", "a.pptx", "a.odt",
        ] {
            assert!(active_extension(Path::new(name)).is_ok());
        }
        for name in [
            "a.hta", "a.js", "a.vbs", "a.exe", "a.ps1", "a.cmd", "a.lnk", "a.url", "a.pdf",
        ] {
            assert!(active_extension(Path::new(name)).is_err());
        }
        assert_eq!(
            url_target("https://EXAMPLE.invalid/docs").unwrap(),
            "https://example.invalid/docs"
        );
        assert_eq!(
            url_target(
                "https://EXAMPLE.invalid/search?q=rust%20language&page=2&lang=en-US#examples"
            )
            .unwrap(),
            "https://example.invalid/search?q=rust+language&page=2&lang=en-US#examples"
        );
        for raw in [
            "https://example.invalid/?query=unicode+search&limit=100&offset=20&sort=relevance&order=asc",
            "https://example.invalid/?search=rust&locale=sr-Latn-RS#part-2",
            "https://example.invalid/?hl=ja&page=0",
        ] { assert!(url_target(raw).is_ok(), "ordinary fixture navigation must pass"); }
        for raw in [
            "file:///C:/run.exe",
            "javascript:alert(1)",
            "https://name:fixture-secret-value@example.invalid/",
            "https://example.invalid/?token=fixture-secret-value",
            "https://example.invalid/#fixture-secret-value",
            "https://example.invalid/%0aexecute",
            "https:\\example.invalid/",
            "https://example.invalid/ with space",
            "https://example.invalid/?redirect=https%3A%2F%2Fexample.invalid",
            "https://example.invalid/?q=rust&q=other",
            "https://example.invalid/?q=rust&search=other",
            "https://example.invalid/?q=sk-fixture-secret-value",
            "https://example.invalid/?q=eyJhbGciOiJIUzI1NiJ9.opaque",
            "https://example.invalid/?q=abcdefghijklmnop1234567890",
            "https://example.invalid/?q=rust%250aother",
            "https://example.invalid/?q=rust%0aother",
            "https://example.invalid/?q=%ff",
            "https://example.invalid/?q=%zz",
            "https://example.invalid/?q=rust;token=fixture-secret-value",
            "https://example.invalid/?page=1e3",
            "https://example.invalid/?limit=1001",
            "https://example.invalid/#access_token=fixture-secret-value",
            "https://example.invalid/#:~:text=private",
            "https://example.invalid/#/route?credential=fixture-secret-value",
            "https://example.invalid/%252fprivate",
        ] {
            let error = url_target(raw).unwrap_err();
            assert!(!error.contains("fixture-secret-value"));
        }
        let a = url_review("https://example.invalid/one", &json!({"sha":"first"}));
        let b = url_review("https://example.invalid/two", &json!({"sha":"first"}));
        let c = url_review("https://example.invalid/one", &json!({"sha":"second"}));
        assert_ne!(a["revision"], b["revision"]);
        assert_ne!(a["revision"], c["revision"]);
        assert_ne!(
            url_review("https://example.invalid/?q=first", &json!({}))["revision"],
            url_review("https://example.invalid/?q=second", &json!({}))["revision"]
        );
        assert_ne!(
            url_review("https://example.invalid/#first", &json!({}))["revision"],
            url_review("https://example.invalid/#second", &json!({}))["revision"]
        );
    }
    #[test]
    fn automation_os_registered_templates_never_accept_shells_or_extra_authority() {
        let args = |path: &str, tail: &str| {
            handler_arguments(
                Path::new(path),
                &command_parts(&format!("\"{path}\" {tail}")).unwrap(),
            )
        };
        assert_eq!(
            args(
                "C:\\Program Files\\Browser\\chrome.exe",
                "--single-argument \"%1\""
            )
            .unwrap(),
            vec!["--single-argument", "{target}"]
        );
        assert_eq!(
            args("C:\\Program Files\\Office\\WINWORD.EXE", "/n \"%1\"").unwrap(),
            vec!["/n", "{target}"]
        );
        assert_eq!(
            args("C:\\Office\\winword.exe", "/n \"%1\" /o \"%u\"").unwrap(),
            vec!["/n", "{target}"]
        );
        assert_eq!(
            args("C:\\Office\\winword.exe", "/n /dde").unwrap(),
            vec!["/n", "{target}"]
        );
        assert_eq!(
            args("C:\\Office\\excel.exe", "/dde").unwrap(),
            vec!["{target}"]
        );
        assert_eq!(
            args("C:\\Office\\excel.exe", "/R \"%1\"").unwrap(),
            vec!["/R", "{target}"]
        );
        assert_eq!(
            args("C:\\Office\\powerpnt.exe", "/O \"%1\"").unwrap(),
            vec!["/O", "{target}"]
        );
        for (path, tail) in [
            ("C:\\Windows\\System32\\cmd.exe", "\"%1\""),
            (
                "C:\\Viewer\\viewer.exe",
                "--token fixture-secret-value \"%1\"",
            ),
            (
                "C:\\Office\\winword.exe",
                "/n \"%1\" /o \"%u\" /mExtraMacro",
            ),
            ("C:\\Office\\winword.exe", "/o \"%u\""),
            (
                "C:\\Office\\winword.exe",
                "/n \"%1\" /o fixture-secret-value",
            ),
            ("C:\\Office\\excel.exe", "/dde /a fixture-secret-value"),
            ("C:\\Viewer\\viewer.exe", "\"%1\" \"%L\""),
            ("C:\\Viewer\\viewer.exe", "prefix%1"),
        ] {
            let error = args(path, tail).unwrap_err();
            assert!(!error.contains("fixture-secret-value"));
        }
    }
    #[test]
    fn automation_os_exact_handler_is_pinned_and_changed_review_never_reaches_injected_opener() {
        let dir = fixture();
        let exe = dir.join("viewer.exe");
        fs::write(&exe, b"MZsynthetic fixture, never executable").unwrap();
        let command = format!("\"{}\" \"%1\"", exe.display());
        let handler = handler_from_values(".html", &exe.to_string_lossy(), &command).unwrap();
        assert!(fs::write(&exe, "substitution").is_err());
        assert!(fs::rename(&dir, dir.with_extension("moved")).is_err());
        let mut called = false;
        let mut wrong = handler.review.clone();
        wrong["executableSha256"] = json!("changed");
        assert!(
            launch_exact(&handler, "https://example.invalid/", &wrong, |_| {
                called = true;
                Ok(())
            })
            .is_err()
        );
        assert!(!called);
        launch_exact(
            &handler,
            "https://example.invalid/",
            &handler.review,
            |cmd| {
                called = true;
                assert_eq!(cmd.get_program(), exe.as_os_str());
                assert_eq!(
                    cmd.get_args().collect::<Vec<_>>(),
                    vec![std::ffi::OsStr::new("https://example.invalid/")]
                );
                assert_eq!(cmd.get_current_dir(), Some(dir.as_path()));
                assert!(cmd.get_envs().all(|(key, _)| !key
                    .to_string_lossy()
                    .to_ascii_uppercase()
                    .starts_with("SPALE_AUTOMATION_")));
                Ok(())
            },
        )
        .unwrap();
        assert!(called);
        drop(handler);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_os_active_snapshot_has_internet_zone_without_opening_any_application() {
        let dir = fixture();
        let source = dir.join("source.html");
        let target = dir.join("snapshot.html");
        let bytes = b"<p>synthetic active document</p>";
        fs::write(&source, bytes).unwrap();
        let snapshot = create_snapshot(
            "fixture",
            &source,
            &target,
            &hex(Sha256::digest(bytes)),
            bytes.len() as u64,
            true,
            || Ok(()),
        )
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), bytes);
        assert_eq!(
            fs::read_to_string(format!("{}:Zone.Identifier", target.display())).unwrap(),
            "[ZoneTransfer]\r\nZoneId=3\r\n"
        );
        assert!(fs::write(format!("{}:Zone.Identifier", target.display()), "ZoneId=0").is_err());
        assert!(snapshot.zone.is_some());
        cleanup(snapshot).unwrap();
        assert!(source.exists());
        assert!(!target.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
