use super::*;
use std::{
    collections::BTreeMap,
    io::{Seek, SeekFrom},
    sync::OnceLock,
};

pub(super) fn handles(name: &str) -> bool {
    matches!(
        name,
        "git_transport_plan"
            | "git_clone_reviewed"
            | "git_checkout_plan"
            | "git_checkout_reviewed"
            | "git_worktree_plan"
            | "git_worktree_create_reviewed"
            | "git_submodules_plan"
            | "git_submodule_materialize"
    )
}
fn is_write(name: &str) -> bool {
    matches!(
        name,
        "git_clone_reviewed"
            | "git_checkout_reviewed"
            | "git_worktree_create_reviewed"
            | "git_submodule_materialize"
    )
}
fn kind(name: &str) -> &'static str {
    match name {
        "git_transport_plan" | "git_clone_reviewed" => "clone",
        "git_checkout_plan" | "git_checkout_reviewed" => "checkout",
        "git_worktree_plan" | "git_worktree_create_reviewed" => "worktree",
        _ => "submodule",
    }
}

fn private_witness(data: &[u8]) -> Result<String, String> {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    if KEY.get().is_none() {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|_| "Cannot bind native credential authority")?;
        let _ = KEY.set(key);
    }
    let key = KEY.get().ok_or("Native authority key unavailable")?;
    let mut inner = [0x36u8; 64];
    let mut outer = [0x5cu8; 64];
    for i in 0..32 {
        inner[i] ^= key[i];
        outer[i] ^= key[i];
    }
    let mut h = Sha256::new();
    h.update(inner);
    h.update(data);
    let digest = h.finalize();
    let mut h = Sha256::new();
    h.update(outer);
    h.update(digest);
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
struct Pinned {
    file: fs::File,
    path: PathBuf,
    digest: String,
    _parents: Vec<fs::File>,
}
impl Pinned {
    fn open(path: &Path, limit: u64) -> Result<Self, String> {
        let parents = crate::automation_browser::lock_directory(
            path.parent().ok_or("Authority parent unavailable")?,
        )?;
        no_links(path)?;
        let mut opts = fs::OpenOptions::new();
        opts.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            opts.share_mode(1).custom_flags(0x00200000);
        }
        let mut file = opts
            .open(path)
            .map_err(|_| "Reviewed authority file is missing, busy or inaccessible")?;
        let m = file
            .metadata()
            .map_err(|_| "Cannot inspect authority file")?;
        if !m.is_file() || linked(&m) || m.len() > limit {
            return Err("Authority must be a bounded regular file without links".into());
        }
        let mut h = Sha256::new();
        let mut buf = [0u8; 65536];
        let mut size = 0u64;
        loop {
            let n = file
                .read(&mut buf)
                .map_err(|_| "Cannot hash authority file")?;
            if n == 0 {
                break;
            }
            size += n as u64;
            if size > limit {
                return Err("Authority file exceeds its limit".into());
            }
            h.update(&buf[..n]);
        }
        if size != m.len() {
            return Err("Authority changed while being read".into());
        }
        file.seek(SeekFrom::Start(0))
            .map_err(|_| "Cannot rewind authority file")?;
        Ok(Self {
            file,
            path: path.to_path_buf(),
            digest: h.finalize().iter().map(|b| format!("{b:02x}")).collect(),
            _parents: parents,
        })
    }
    fn text(&mut self, max: u64) -> Result<String, String> {
        self.file
            .seek(SeekFrom::Start(0))
            .map_err(|_| "Cannot rewind authority")?;
        let mut text = String::new();
        (&mut self.file)
            .take(max + 1)
            .read_to_string(&mut text)
            .map_err(|_| "Authority is not Unicode text")?;
        if text.len() as u64 > max {
            return Err("Authority text is too large".into());
        }
        Ok(text)
    }
    fn review(&self) -> Value {
        json!({"path":self.path,"sha256":self.digest})
    }
}
#[cfg(windows)]
fn known_folder(program_files: bool) -> Result<PathBuf, String> {
    use windows::Win32::UI::Shell::{
        FOLDERID_Profile, FOLDERID_ProgramFiles, SHGetKnownFolderPath, KNOWN_FOLDER_FLAG,
    };
    #[link(name = "ole32")]
    extern "system" {
        fn CoTaskMemFree(ptr: *const std::ffi::c_void);
    }
    let id = if program_files {
        &FOLDERID_ProgramFiles
    } else {
        &FOLDERID_Profile
    };
    let ptr = unsafe { SHGetKnownFolderPath(id, KNOWN_FOLDER_FLAG(0), None) }
        .map_err(|_| "Windows known folder is unavailable")?;
    let text = unsafe { ptr.to_string() }.map_err(|_| "Windows known folder is invalid");
    unsafe {
        CoTaskMemFree(ptr.0.cast());
    }
    Ok(PathBuf::from(text?))
}
#[cfg(not(windows))]
fn known_folder(_: bool) -> Result<PathBuf, String> {
    Err("Reviewed Git authentication currently requires Windows".into())
}
fn system_directory() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        let mut buf = [0u16; 32768];
        let n = unsafe {
            windows::Win32::System::SystemInformation::GetSystemDirectoryW(Some(&mut buf))
        } as usize;
        if n == 0 || n >= buf.len() {
            return Err("Windows system folder is unavailable".into());
        }
        Ok(PathBuf::from(std::ffi::OsString::from_wide(&buf[..n])))
    }
    #[cfg(not(windows))]
    {
        Err("Reviewed Git currently requires Windows".into())
    }
}
fn ssh_environment(command: &mut Command) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::{
            FOLDERID_ProgramData, SHGetKnownFolderPath, KNOWN_FOLDER_FLAG,
        };
        #[link(name = "ole32")]
        extern "system" {
            fn CoTaskMemFree(ptr: *const std::ffi::c_void);
        }
        let ptr =
            unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramData, KNOWN_FOLDER_FLAG(0), None) }
                .map_err(|_| "Windows program-data folder is unavailable")?;
        let path = unsafe { ptr.to_string() }.map_err(|_| "Windows program-data folder is invalid");
        unsafe {
            CoTaskMemFree(ptr.0.cast());
        }
        command.env("PROGRAMDATA", path?);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = command;
        Err("Windows OpenSSH is required".into())
    }
}
/// Git for Windows keeps git.exe under mingw64 in older releases and under ucrt64 (or clangarm64
/// on ARM) in newer ones.
pub(crate) fn git_toolchain(base: &Path) -> &'static str {
    ["mingw64", "ucrt64", "clangarm64"]
        .into_iter()
        .find(|dir| base.join(dir).join("bin/git.exe").is_file())
        .unwrap_or("mingw64")
}
struct Runtime {
    git: PathBuf,
    exec: PathBuf,
    shell: PathBuf,
    files: Vec<Pinned>,
}
impl Runtime {
    fn load() -> Result<Self, String> {
        Self::at(&known_folder(true)?.join("Git"))
    }
    fn at(base: &Path) -> Result<Self, String> {
        let toolchain = git_toolchain(base);
        let bin = base.join(toolchain).join("bin");
        let exec = base.join(toolchain).join("libexec/git-core");
        let shell = base.join("usr/bin/sh.exe");
        let git = bin.join("git.exe");
        let mut paths = vec![
            git.clone(),
            exec.join("git-remote-https.exe"),
            shell.clone(),
        ];
        for folder in [&bin, &base.join("usr/bin")] {
            no_links(folder)?;
            for e in fs::read_dir(folder)
                .map_err(|_| "Standard Git for Windows installation is unavailable")?
            {
                let p = e.map_err(|_| "Cannot inspect Git runtime")?.path();
                if p.extension().is_some_and(|s| s.eq_ignore_ascii_case("dll")) {
                    paths.push(p);
                }
                if paths.len() > 300 {
                    return Err("Git runtime exceeds 300 pinned files".into());
                }
            }
        }
        for name in ["git.exe", "git-remote-http.exe"] {
            let p = exec.join(name);
            if p.exists() {
                paths.push(p);
            }
        }
        paths.sort();
        paths.dedup();
        let mut files = Vec::new();
        let mut total = 0u64;
        for p in paths {
            let f = Pinned::open(&p, 64 * 1024 * 1024)?;
            total += f.file.metadata().map_err(|_| "Cannot size runtime")?.len();
            if total > 512 * 1024 * 1024 {
                return Err("Git runtime exceeds 512 MiB".into());
            }
            files.push(f);
        }
        Ok(Self {
            git,
            exec,
            shell,
            files,
        })
    }
    fn review(&self) -> Value {
        json!({"git":self.git,"helpers":self.exec,"files":self.files.iter().map(Pinned::review).collect::<Vec<_>>()})
    }
    fn command(&self, repo: &Path) -> Result<Command, String> {
        let mut c = Command::new(&self.git);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x08000000);
        }
        c.env_clear();
        let system = system_directory()?;
        let windows = system.parent().ok_or("Windows folder unavailable")?;
        c.env("SystemRoot", windows).env("WINDIR", windows);
        let paths = std::env::join_paths([
            self.git.parent().unwrap(),
            self.shell.parent().unwrap(),
            system.as_path(),
        ])
        .map_err(|_| "Invalid runtime path")?;
        c.env("PATH", paths)
            .env("GIT_EXEC_PATH", &self.exec)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_SYSTEM", "NUL")
            .env("GIT_CONFIG_GLOBAL", "NUL")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ASKPASS", "")
            .env("SSH_ASKPASS", "")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_CEILING_DIRECTORIES", repo)
            .current_dir(repo)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for item in [
            "core.hooksPath=NUL",
            "core.attributesFile=NUL",
            "core.fsmonitor=false",
            "extensions.worktreeConfig=false",
            "core.sshCommand=",
            "credential.helper=",
            "credential.interactive=false",
            "protocol.allow=never",
            "protocol.https.allow=always",
            "protocol.ssh.allow=always",
            "http.followRedirects=false",
            "http.extraHeader=",
            "http.proxy=",
            "http.sslCert=",
            "http.sslKey=",
            "http.cookieFile=",
            "http.saveCookies=false",
            "http.sslVerify=true",
            "http.sslBackend=schannel",
            "http.schannelUseSSLCAInfo=false",
            "submodule.recurse=false",
            "fetch.recurseSubmodules=false",
            "maintenance.auto=false",
            "gc.auto=0",
            "fetch.fsckObjects=true",
            "transfer.fsckObjects=true",
            "core.autocrlf=false",
            "core.eol=lf",
        ] {
            c.arg("-c").arg(item);
        }
        Ok(c)
    }
    fn run(&self, repo: &Path, args: &[&str]) -> Result<String, String> {
        let mut c = self.command(repo)?;
        c.args(args);
        run_command_owned(c, true)
    }
}

fn remote(raw: &str, auth: &str) -> Result<url::Url, String> {
    if raw.len() > 2048 || raw.chars().any(char::is_control) {
        return Err("Invalid remote URL".into());
    }
    let u = url::Url::parse(raw).map_err(|_| "Use an absolute HTTPS or ssh:// repository URL")?;
    let ssh = matches!(auth, "ssh_ed25519" | "ssh_rsa");
    if u.scheme() != if ssh { "ssh" } else { "https" }
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("Transport and URL must match, without password, query or fragment".into());
    }
    let host = u.host_str().ok_or("Remote host is required")?;
    if host.len() > 253
        || host.starts_with('-')
        || !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
    {
        return Err("Use an explicit DNS hostname or IPv4 address".into());
    }
    if u.path().len() < 2
        || !u
            .path()
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/._~-".contains(&c))
        || u.path().split('/').any(|s| s == ".." || s == ".")
    {
        return Err("Repository path must use unescaped letters, digits, slash, dot, underscore, tilde or hyphen".into());
    }
    if ssh {
        let user = u.username();
        if user.is_empty()
            || user.len() > 64
            || user.starts_with('-')
            || !user
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
        {
            return Err("SSH requires one explicit account name".into());
        }
    } else if !u.username().is_empty() {
        return Err("HTTPS URL must not contain credentials".into());
    }
    Ok(u)
}
fn credential_target(u: &url::Url, scope: &str) -> Result<String, String> {
    let host = &u[url::Position::BeforeHost..url::Position::AfterPort];
    match scope {
        "host" => Ok(format!("git:https://{host}")),
        "repository" => Ok(format!("git:https://{host}{}", u.path())),
        _ => Err("Choose host or repository credential scope".into()),
    }
}
struct Credential {
    account: String,
    password: String,
    authority: Value,
}
impl Drop for Credential {
    fn drop(&mut self) {
        unsafe {
            self.password.as_bytes_mut().fill(0);
        }
    }
}
fn credential_from_utf16(
    target: &str,
    account: String,
    blob: &[u8],
    written: u64,
) -> Result<Credential, String> {
    if account.is_empty()
        || account.len() > 256
        || account.contains(':')
        || account.chars().any(char::is_control)
        || blob.is_empty()
        || blob.len() > 5120
        || blob.len() % 2 != 0
    {
        return Err("Existing Git credential has an unsupported format".into());
    }
    let words: Vec<_> = blob
        .chunks_exact(2)
        .map(|p| u16::from_le_bytes([p[0], p[1]]))
        .collect();
    let mut text = String::from_utf16(&words)
        .map_err(|_| "Existing Git credential must use the Windows UTF-16 format")?;
    let password = text
        .lines()
        .next()
        .unwrap_or("")
        .trim_end_matches('\0')
        .to_string();
    unsafe {
        text.as_bytes_mut().fill(0);
    }
    if password.is_empty() || password.chars().any(char::is_control) {
        return Err("Existing Git credential is not a usable noninteractive password/token".into());
    }
    let authority = json!({"kind":"windows-generic-git","target":target,"account":account,"lastWritten":written,"opaqueWitness":private_witness(blob)?});
    Ok(Credential {
        account,
        password,
        authority,
    })
}
#[cfg(windows)]
fn credential(target: &str) -> Result<Credential, String> {
    #[repr(C)]
    struct Record {
        flags: u32,
        kind: u32,
        target: *mut u16,
        comment: *mut u16,
        written: u64,
        size: u32,
        blob: *mut u8,
        persist: u32,
        count: u32,
        attributes: *mut std::ffi::c_void,
        alias: *mut u16,
        user: *mut u16,
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn CredReadW(target: *const u16, kind: u32, flags: u32, out: *mut *mut Record) -> i32;
        fn CredFree(buffer: *mut std::ffi::c_void);
    }
    let wide: Vec<_> = target.encode_utf16().chain(Some(0)).collect();
    let mut ptr = std::ptr::null_mut();
    if unsafe { CredReadW(wide.as_ptr(), 1, 0, &mut ptr) } == 0 || ptr.is_null() {
        return Err("The exact existing Git Windows credential was not found; no credentials were created or prompts opened".into());
    }
    struct Free(*mut Record);
    impl Drop for Free {
        fn drop(&mut self) {
            unsafe {
                CredFree(self.0.cast());
            }
        }
    }
    let _free = Free(ptr);
    let r = unsafe { &*ptr };
    if r.kind != 1 || r.size > 5120 || r.user.is_null() || r.blob.is_null() {
        return Err("Existing credential format is unsupported".into());
    }
    let mut n = 0;
    while n < 257 && unsafe { *r.user.add(n) } != 0 {
        n += 1;
    }
    if n > 256 {
        return Err("Credential account is too long".into());
    }
    let user = String::from_utf16(unsafe { std::slice::from_raw_parts(r.user, n) })
        .map_err(|_| "Credential account is invalid")?;
    credential_from_utf16(
        target,
        user,
        unsafe { std::slice::from_raw_parts(r.blob, r.size as usize) },
        r.written,
    )
}
#[cfg(not(windows))]
fn credential(_: &str) -> Result<Credential, String> {
    Err("Windows Credential Manager is required".into())
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\\', "/").replace('\'', "'\\''"))
}
fn ssh_command(exe: &Path, key: &Path, hosts: &Path) -> Result<String, String> {
    if [exe, key, hosts].iter().any(|p| {
        p.to_string_lossy()
            .contains(['%', '$', '"', '\r', '\n', '\0'])
    }) {
        return Err("SSH authority paths cannot contain configuration expansion characters".into());
    }
    let mut args = vec![
        exe.to_string_lossy().into_owned(),
        "-F".into(),
        "none".into(),
        "-i".into(),
        key.to_string_lossy().into_owned(),
    ];
    for option in [
        "BatchMode=yes",
        "StrictHostKeyChecking=yes",
        "IdentitiesOnly=yes",
        "IdentityAgent=none",
        "CertificateFile=none",
        "GlobalKnownHostsFile=NUL",
        "UpdateHostKeys=no",
        "VerifyHostKeyDNS=no",
        "PasswordAuthentication=no",
        "KbdInteractiveAuthentication=no",
        "PreferredAuthentications=publickey",
        "PKCS11Provider=none",
        "GSSAPIAuthentication=no",
        "ForwardAgent=no",
        "ForwardX11=no",
        "ClearAllForwardings=yes",
        "PermitLocalCommand=no",
        "ProxyCommand=none",
        "ProxyJump=none",
        "ControlMaster=no",
        "ControlPath=none",
        "CanonicalizeHostname=no",
        "RequestTTY=no",
        "ConnectTimeout=15",
        "ConnectionAttempts=1",
    ] {
        args.push("-o".into());
        args.push(option.into());
    }
    args.push("-o".into());
    args.push(format!(
        "UserKnownHostsFile=\"{}\"",
        hosts.to_string_lossy().replace('\\', "/")
    ));
    if args.iter().any(|s| s.contains(['\0', '\r', '\n'])) {
        return Err("SSH authority path contains invalid characters".into());
    }
    Ok(args.iter().map(|s| quote(s)).collect::<Vec<_>>().join(" "))
}
struct Transport {
    url: String,
    review: Value,
    credential: Option<Credential>,
    ssh: Option<String>,
    _files: Vec<Pinned>,
}
impl Transport {
    fn load(input: &Value, url: &str) -> Result<Self, String> {
        let auth = field(input, "authentication")?;
        if !matches!(
            auth,
            "anonymous" | "windows_credential" | "ssh_ed25519" | "ssh_rsa"
        ) {
            return Err("Unknown reviewed transport".into());
        }
        let parsed = remote(url, auth)?;
        let mut review = json!({"url":parsed.as_str(),"authentication":auth,"redirects":false,"interactive":false,"recursiveFetch":false});
        let mut files = Vec::new();
        let mut selected = None;
        let mut ssh = None;
        if auth == "windows_credential" {
            let target = credential_target(&parsed, field(input, "credentialScope")?)?;
            let c = credential(&target)?;
            review["credential"] = c.authority.clone();
            selected = Some(c);
        } else if input.get("credentialScope").is_some() {
            return Err("credentialScope applies only to Windows credentials".into());
        }
        if auth.starts_with("ssh_") {
            let folder = known_folder(false)?.join(".ssh");
            let key = folder.join(if auth == "ssh_ed25519" {
                "id_ed25519"
            } else {
                "id_rsa"
            });
            let hosts = folder.join("known_hosts");
            let exe = system_directory()?.join("OpenSSH/ssh.exe");
            if key
                .with_file_name(format!(
                    "{}-cert.pub",
                    key.file_name().unwrap().to_string_lossy()
                ))
                .exists()
            {
                return Err("Certificate-bearing SSH identities need a separate reviewed certificate workflow".into());
            }
            let k = Pinned::open(&key, 64 * 1024)?;
            let h = Pinned::open(&hosts, 4 * 1024 * 1024)?;
            let e = Pinned::open(&exe, 32 * 1024 * 1024)?;
            review["ssh"] = json!({"identity":key,"identityWitness":private_witness(k.digest.as_bytes())?,"knownHosts":h.review(),"executable":e.review(),"agent":false,"hostKeyPolicy":"existing-strict","encryptedKeys":"fail without prompting"});
            files.extend([k, h, e]);
            let public = key.with_file_name(format!(
                "{}.pub",
                key.file_name().unwrap().to_string_lossy()
            ));
            if public.exists() {
                files.push(Pinned::open(&public, 64 * 1024)?);
            }
            ssh = Some(ssh_command(&exe, &key, &hosts)?);
        }
        Ok(Self {
            url: parsed.to_string(),
            review,
            credential: selected,
            ssh,
            _files: files,
        })
    }
    fn run(&self, runtime: &Runtime, repo: &Path, args: &[&str]) -> Result<String, String> {
        let mut c = runtime.command(repo)?;
        if let Some(ssh) = &self.ssh {
            ssh_environment(&mut c)?;
            c.env("GIT_SSH_COMMAND", ssh).env("GIT_SSH_VARIANT", "ssh");
        }
        if let Some(cred) = &self.credential {
            let value = base64::engine::general_purpose::STANDARD
                .encode(format!("{}:{}", cred.account, cred.password));
            c.env("GIT_CONFIG_COUNT", "1")
                .env("GIT_CONFIG_KEY_0", format!("http.{}.extraHeader", self.url))
                .env(
                    "GIT_CONFIG_VALUE_0",
                    format!("Authorization: Basic {value}"),
                );
        }
        c.args(args);
        runtime_scope_netrc()?;
        run_command_owned(c, true)
    }
}
fn runtime_scope_netrc() -> Result<(), String> {
    let home = known_folder(false)?;
    if [".netrc", "_netrc"].iter().any(|n| home.join(n).exists()) {
        return Err("Existing netrc authority is not part of this transport; relocate it manually before using this named workflow".into());
    }
    Ok(())
}

fn metadata_scope(path: &Path, root: &str) -> Result<PathBuf, String> {
    no_links(path)?;
    let actual = dunce::canonicalize(path).map_err(|_| "Repository metadata is unavailable")?;
    if !crate::core::contains_public(&crate::core::real_resolve_public(root), &actual) {
        return Err(
            "All linked worktree and submodule metadata must stay inside the approved project"
                .into(),
        );
    }
    Ok(actual)
}

fn file_identity(file: &fs::File) -> Result<(u32, u32, u32), String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        let mut i = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut i) }
            .map_err(|_| "Cannot identify native staging")?;
        Ok((i.dwVolumeSerialNumber, i.nFileIndexHigh, i.nFileIndexLow))
    }
    #[cfg(not(windows))]
    {
        let _ = file;
        Err("Windows is required".into())
    }
}
struct ObjectSnapshot {
    path: PathBuf,
    files: Vec<fs::File>,
    dirs: Vec<(PathBuf, fs::File, (u32, u32, u32))>,
    _parents: Vec<fs::File>,
    witness: String,
}
impl ObjectSnapshot {
    fn new(source: &Path) -> Result<Self, String> {
        let temp = std::env::temp_dir();
        let parents = crate::automation_browser::lock_directory(&temp)?;
        let path = temp.join(format!("spale-git-objects-{}", crate::core::new_uuid()));
        let mut result = Self {
            path: path.clone(),
            files: Vec::new(),
            dirs: Vec::new(),
            _parents: parents,
            witness: String::new(),
        };
        result.directory(&path)?;
        let mut rows = Vec::new();
        let mut total = 0u64;
        let started = Instant::now();
        result.copy(source, source, &path, 0, &mut total, &mut rows, started)?;
        let info = path.join("info");
        if !info.exists() {
            result.directory(&info)?;
        }
        for name in ["alternates", "http-alternates"] {
            let mut opts = fs::OpenOptions::new();
            opts.read(true).write(true).create_new(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                opts.access_mode(0x80000000 | 0x40000000 | 0x00010000)
                    .share_mode(1)
                    .custom_flags(0x04000000 | 0x00200000);
            }
            result.files.push(
                opts.open(info.join(name))
                    .map_err(|_| "Cannot reserve immutable empty object alternates")?,
            );
        }
        rows.sort();
        result.witness = hash(rows.join("\n").as_bytes());
        Ok(result)
    }
    fn directory(&mut self, path: &Path) -> Result<(), String> {
        fs::create_dir(path).map_err(|_| "Cannot reserve private Git object staging")?;
        let mut guards = crate::automation_browser::lock_directory(path)?;
        let file = guards.pop().ok_or("Cannot pin object staging")?;
        let id = file_identity(&file)?;
        self.dirs.push((path.into(), file, id));
        Ok(())
    }
    fn copy(
        &mut self,
        base: &Path,
        source: &Path,
        dest: &Path,
        depth: usize,
        total: &mut u64,
        rows: &mut Vec<String>,
        started: Instant,
    ) -> Result<(), String> {
        if depth > 8 || started.elapsed() > Duration::from_secs(15) {
            return Err("Object snapshot exceeds depth/time bounds".into());
        }
        let _source_guard = crate::automation_browser::lock_directory(source)?;
        let mut entries: Vec<_> = fs::read_dir(source)
            .map_err(|_| "Object store is unavailable")?
            .collect::<Result<_, _>>()
            .map_err(|_| "Cannot inspect object store")?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            if started.elapsed() > Duration::from_secs(15) {
                return Err("Object snapshot exceeded its scan budget".into());
            }
            if self.files.len() + self.dirs.len() >= 20000 {
                return Err("Object snapshot exceeds 20000 entries".into());
            }
            let name = e.file_name();
            let name = name.to_str().ok_or("Non-Unicode object-store name")?;
            component(name)?;
            let src = e.path();
            let rel = src
                .strip_prefix(base)
                .map_err(|_| "Object scope changed")?
                .to_string_lossy()
                .replace('\\', "/");
            if matches!(rel.as_str(), "info/alternates" | "info/http-alternates") {
                return Err("External alternate object stores are unsupported".into());
            }
            let metadata = fs::symlink_metadata(&src).map_err(|_| "Object metadata unavailable")?;
            if linked(&metadata) {
                return Err("Linked object-store entries are unsupported".into());
            }
            let target = dest.join(name);
            if metadata.is_dir() {
                self.directory(&target)?;
                self.copy(base, &src, &target, depth + 1, total, rows, started)?;
                continue;
            }
            let mut input = Pinned::open(&src, 512 * 1024 * 1024)?;
            let size = input
                .file
                .metadata()
                .map_err(|_| "Cannot size object")?
                .len();
            *total = total.checked_add(size).ok_or("Object size overflow")?;
            if *total > 512 * 1024 * 1024 {
                return Err("Object snapshot exceeds 512 MiB".into());
            }
            let mut opts = fs::OpenOptions::new();
            opts.read(true).write(true).create_new(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                opts.access_mode(0x80000000 | 0x40000000 | 0x00010000)
                    .share_mode(1)
                    .custom_flags(0x04000000 | 0x00200000);
            }
            let mut output = opts
                .open(&target)
                .map_err(|_| "Cannot create private delete-on-close object")?;
            let copied = std::io::copy(&mut input.file, &mut output)
                .map_err(|_| "Cannot stage pinned object")?;
            if copied != size {
                return Err("Object changed while staging".into());
            }
            output.flush().map_err(|_| "Cannot finish private object")?;
            if started.elapsed() > Duration::from_secs(15) {
                return Err("Object snapshot exceeded its scan budget".into());
            }
            rows.push(format!("{rel}\0{size}\0{}", input.digest));
            self.files.push(output);
        }
        Ok(())
    }
}
impl Drop for ObjectSnapshot {
    fn drop(&mut self) {
        self.files.clear();
        while let Some((path, guard, id)) = self.dirs.pop() {
            drop(guard);
            #[cfg(windows)]
            {
                use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
                use windows::Win32::{
                    Foundation::HANDLE,
                    Storage::FileSystem::{
                        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
                    },
                };
                let file = fs::OpenOptions::new()
                    .read(true)
                    .access_mode(0x80000000 | 0x10000)
                    .share_mode(1)
                    .custom_flags(0x02000000 | 0x00200000)
                    .open(&path);
                if let Ok(file) = file {
                    if file_identity(&file).ok() == Some(id) {
                        let info = FILE_DISPOSITION_INFO {
                            DeleteFile: true.into(),
                        };
                        let _ = unsafe {
                            SetFileInformationByHandle(
                                HANDLE(file.as_raw_handle()),
                                FileDispositionInfo,
                                &info as *const _ as *const _,
                                std::mem::size_of_val(&info) as u32,
                            )
                        };
                    }
                }
            }
        }
    }
}
fn inert_config(text: &str) -> Result<(), String> {
    let mut section = String::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(['#', ';']) {
            continue;
        }
        if line.contains('\0') || line.ends_with('\\') {
            return Err("Continued or malformed Git configuration needs manual review".into());
        }
        if line.starts_with('[') {
            if !line.ends_with(']') {
                return Err("Malformed Git configuration".into());
            }
            let inner = &line[1..line.len() - 1];
            let mut split = inner.splitn(2, char::is_whitespace);
            section = split.next().unwrap_or("").to_ascii_lowercase();
            if let Some(sub) = split.next() {
                let sub = sub.trim();
                if !sub.starts_with('"')
                    || !sub.ends_with('"')
                    || sub[1..sub.len() - 1]
                        .chars()
                        .any(|c| c.is_control() || c == '"' || c == '\\')
                {
                    return Err("Unsupported Git subsection".into());
                }
            }
            if !matches!(
                section.as_str(),
                "core" | "remote" | "branch" | "submodule" | "extensions" | "user"
            ) {
                return Err("Only inert repository configuration is supported; includes, aliases, helpers, filters and custom transports require manual review".into());
            }
            continue;
        }
        let (key, value) = line
            .split_once('=')
            .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim()))
            .ok_or("Explicit Git key=value configuration is required")?;
        let allowed = match section.as_str() {
            "core" => matches!(
                key.as_str(),
                "repositoryformatversion"
                    | "filemode"
                    | "bare"
                    | "logallrefupdates"
                    | "symlinks"
                    | "ignorecase"
                    | "autocrlf"
                    | "eol"
                    | "precomposeunicode"
                    | "protectntfs"
                    | "protecthfs"
            ),
            "remote" => matches!(key.as_str(), "url" | "fetch" | "pushurl" | "tagopt"),
            "branch" => matches!(key.as_str(), "remote" | "merge" | "rebase"),
            "submodule" => {
                matches!(key.as_str(), "url" | "active" | "ignore")
                    || (key == "update" && value == "checkout")
            }
            "extensions" => matches!(key.as_str(), "worktreeconfig" | "objectformat"),
            "user" => matches!(key.as_str(), "name" | "email"),
            _ => false,
        };
        if !allowed {
            return Err("Repository has configuration outside the inert reviewed subset".into());
        }
    }
    Ok(())
}
struct Repository {
    path: PathBuf,
    gitdir: PathBuf,
    common: PathBuf,
    files: Vec<Pinned>,
    _dirs: Vec<fs::File>,
    objects: ObjectSnapshot,
}
impl Repository {
    fn load(path: &Path, root: &str) -> Result<Self, String> {
        let mut dirs = crate::automation_browser::lock_directory(path)?;
        let mut files = Vec::new();
        let marker = path.join(".git");
        no_links(&marker)?;
        let gitdir = if marker.is_file() {
            let mut f = Pinned::open(&marker, 4096)?;
            let text = f.text(4096)?;
            let rel = text
                .trim()
                .strip_prefix("gitdir: ")
                .ok_or("Invalid linked worktree .git file")?;
            if rel.contains(['\r', '\n', '\0']) {
                return Err("Invalid linked metadata path".into());
            }
            let p = metadata_scope(&path.join(rel), root)?;
            files.push(f);
            p
        } else {
            metadata_scope(&marker, root)?
        };
        dirs.extend(crate::automation_browser::lock_directory(&gitdir)?);
        let common = if gitdir.join("commondir").exists() {
            let mut f = Pinned::open(&gitdir.join("commondir"), 4096)?;
            let text = f.text(4096)?;
            if text.trim().contains(['\r', '\n', '\0']) {
                return Err("Invalid common metadata path".into());
            }
            let p = metadata_scope(&gitdir.join(text.trim()), root)?;
            files.push(f);
            p
        } else {
            gitdir.clone()
        };
        dirs.extend(crate::automation_browser::lock_directory(&common)?);
        for config in [common.join("config"), gitdir.join("config.worktree")] {
            if config.exists() {
                let mut f = Pinned::open(&config, 128 * 1024)?;
                inert_config(&f.text(128 * 1024)?)?;
                files.push(f);
            }
        }
        if !common.join("config").is_file() {
            return Err("Repository configuration is missing".into());
        }
        for p in [
            common.join("objects/info/alternates"),
            common.join("objects/info/http-alternates"),
            common.join("info/grafts"),
        ] {
            if p.exists() {
                return Err("Alternate object stores and grafts require manual Git review".into());
            }
        }
        let mut count = 0;
        let started = Instant::now();
        metadata_tree(&common, 0, &mut count, started, &mut dirs)?;
        let objects = ObjectSnapshot::new(&common.join("objects"))?;
        Ok(Self {
            path: path.to_path_buf(),
            gitdir,
            common,
            files,
            _dirs: dirs,
            objects,
        })
    }
    fn command(&self, rt: &Runtime) -> Result<Command, String> {
        let mut c = rt.command(&self.path)?;
        c.env("GIT_OBJECT_DIRECTORY", &self.objects.path)
            .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", "")
            .env("GIT_GRAFT_FILE", "NUL");
        Ok(c)
    }
    fn run(&self, rt: &Runtime, args: &[&str]) -> Result<String, String> {
        let mut c = self.command(rt)?;
        c.args(args);
        run_command_owned(c, true)
    }
    fn review(&self, rt: &Runtime) -> Result<Value, String> {
        let actual = self.run(rt, &["rev-parse", "--show-toplevel"])?;
        let actual =
            dunce::canonicalize(actual.trim()).map_err(|_| "Repository root is unavailable")?;
        if actual
            != dunce::canonicalize(&self.path).map_err(|_| "Repository root is unavailable")?
        {
            return Err("Select the exact repository root".into());
        }
        let head = self.run(rt, &["rev-parse", "--verify", "HEAD"])?;
        oid(head.trim())?;
        let refs = self.run(rt, &["show-ref", "--head"])?;
        let index = self.run(rt, &["ls-files", "--stage", "-z"])?;
        let head_file = Pinned::open(&self.gitdir.join("HEAD"), 4096)?;
        Ok(
            json!({"path":self.path,"headFileSha256":head_file.digest,"objectsSha256":self.objects.witness,"worktreeConfiguration":"ignored by isolated runtime","gitDirectory":self.gitdir,"commonDirectory":self.common,"head":head.trim(),"refsSha256":hash(refs.as_bytes()),"indexSha256":hash(index.as_bytes()),"configuration":self.files.iter().map(Pinned::review).collect::<Vec<_>>()}),
        )
    }
}
fn metadata_tree(
    path: &Path,
    depth: usize,
    count: &mut usize,
    started: Instant,
    guards: &mut Vec<fs::File>,
) -> Result<(), String> {
    if depth > 10 || started.elapsed() > Duration::from_secs(10) {
        return Err("Repository metadata exceeds the depth/time review bound".into());
    }
    for entry in fs::read_dir(path).map_err(|_| "Cannot inspect repository metadata")? {
        *count += 1;
        if *count > 20000 {
            return Err("Repository metadata exceeds 20000 entries".into());
        }
        let e = entry.map_err(|_| "Cannot inspect metadata entry")?;
        let m = fs::symlink_metadata(e.path()).map_err(|_| "Cannot inspect metadata identity")?;
        if linked(&m) || (!m.is_file() && !m.is_dir()) {
            return Err("Linked metadata and special files are not supported".into());
        }
        if m.is_dir() {
            let mut pinned = crate::automation_browser::lock_directory(&e.path())?;
            guards.push(pinned.pop().ok_or("Cannot pin metadata directory")?);
            metadata_tree(&e.path(), depth + 1, count, started, guards)?;
        }
    }
    Ok(())
}
fn tree(rt: &Runtime, repo: &Repository, commit: &str) -> Result<Value, String> {
    oid(commit)?;
    repo.run(
        rt,
        &["fsck", "--strict", "--no-reflogs", "--no-dangling", commit],
    )?;
    let text = repo.run(rt, &["ls-tree", "-rlz", commit])?;
    let mut rows = Vec::new();
    let mut names = BTreeMap::new();
    let mut total = 0u64;
    for row in text.split_terminator('\0') {
        let (meta, path) = row.split_once('\t').ok_or("Invalid committed tree")?;
        archive_name(path)?;
        let mut prefix = String::new();
        for part in path.split('/') {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            if names
                .get(&prefix.to_ascii_lowercase())
                .is_some_and(|prior| prior != &prefix)
            {
                return Err("Committed paths or directories collide on Windows".into());
            }
            names.insert(prefix.to_ascii_lowercase(), prefix.clone());
            if names.len() > 20000 {
                return Err("Checkout exceeds 20000 file/directory paths".into());
            }
        }
        let fields: Vec<_> = meta.split_whitespace().collect();
        if fields.len() != 4 {
            return Err("Invalid committed tree metadata".into());
        }
        let module = fields[0] == "160000" && fields[1] == "commit";
        if !module && !matches!(fields[0], "100644" | "100755") {
            return Err("Symbolic links and special tree entries require manual checkout".into());
        }
        oid(fields[2])?;
        let size = if module {
            0
        } else {
            fields[3]
                .parse::<u64>()
                .map_err(|_| "Cannot bound committed file")?
        };
        total = total.checked_add(size).ok_or("Tree size overflow")?;
        if size > 64 * 1024 * 1024 || total > 256 * 1024 * 1024 || rows.len() >= 5000 {
            return Err("Checkout exceeds 5000 entries, 64 MiB per file or 256 MiB total".into());
        }
        rows.push(json!({"path":path,"mode":fields[0],"object":fields[2],"bytes":size,"submodule":module}));
    }
    let source = format!("--source={commit}");
    for batch in rows.chunks(32) {
        let mut args = vec!["check-attr", &source, "-z", "--all", "--"];
        for row in batch {
            args.push(row["path"].as_str().unwrap());
        }
        let text = repo.run(rt, &args)?;
        let attrs: Vec<_> = text.split_terminator('\0').collect();
        if attrs.len() % 3 != 0 {
            return Err("Invalid committed attributes".into());
        }
        for attr in attrs.chunks_exact(3) {
            if !batch.iter().any(|v| v["path"] == attr[0]) {
                return Err("Unexpected committed attribute path".into());
            }
            if matches!(
                attr[1],
                "filter" | "working-tree-encoding" | "ident" | "eol" | "text"
            ) && attr[2] != "unset"
            {
                return Err(
                    "Executable filters or checkout byte conversions require manual review".into(),
                );
            }
            if attr[1] == "filter" {
                return Err("Executable checkout filters are outside this named workflow".into());
            }
        }
    }
    Ok(
        json!({"commit":commit,"entries":rows,"bytes":total,"submodules":"gitlinks remain uninitialized; materialize each separately"}),
    )
}
fn object_digest(kind: &str, data: &[u8], sha256: bool) -> Vec<u8> {
    let prefix = format!("{kind} {}\0", data.len());
    if sha256 {
        let mut h = Sha256::new();
        h.update(prefix.as_bytes());
        h.update(data);
        h.finalize().to_vec()
    } else {
        let mut h = sha1::Sha1::new();
        h.update(prefix.as_bytes());
        h.update(data);
        h.finalize().to_vec()
    }
}
fn index_bytes(manifest: &Value) -> Result<Vec<u8>, String> {
    let rows = manifest["entries"]
        .as_array()
        .ok_or("Missing checkout manifest")?;
    let sha256 = field(manifest, "commit")?.len() == 64;
    let mut data = b"DIRC".to_vec();
    data.extend(2u32.to_be_bytes());
    data.extend((rows.len() as u32).to_be_bytes());
    let mut sorted: Vec<_> = rows.iter().collect();
    sorted.sort_by_key(|r| r["path"].as_str().unwrap());
    for row in sorted {
        let start = data.len();
        let path = field(row, "path")?;
        let mode = u32::from_str_radix(field(row, "mode")?, 8).map_err(|_| "Invalid index mode")?;
        for value in [
            0,
            0,
            0,
            0,
            0,
            0,
            mode,
            0,
            0,
            row["bytes"].as_u64().unwrap_or(0) as u32,
        ] {
            data.extend(value.to_be_bytes());
        }
        let oid = field(row, "object")?;
        if oid.len() != if sha256 { 64 } else { 40 } {
            return Err("Mixed Git object formats are unsupported".into());
        }
        for bytes in oid.as_bytes().chunks_exact(2) {
            data.push(
                u8::from_str_radix(std::str::from_utf8(bytes).unwrap(), 16)
                    .map_err(|_| "Invalid object ID")?,
            );
        }
        data.extend((path.len().min(4095) as u16).to_be_bytes());
        data.extend(path.as_bytes());
        data.push(0);
        while (data.len() - start) % 8 != 0 {
            data.push(0);
        }
    }
    let checksum = if sha256 {
        Sha256::digest(&data).to_vec()
    } else {
        sha1::Sha1::digest(&data).to_vec()
    };
    data.extend(checksum);
    Ok(data)
}
fn new_index(repo: &Repository) -> Result<(), String> {
    if fs::symlink_metadata(repo.gitdir.join("index")).is_ok() {
        return Err(
            "Initial reviewed checkout requires no existing index; existing indexes are preserved"
                .into(),
        );
    }
    Ok(())
}
fn publish_checkout(
    rt: &Runtime,
    repo: &Repository,
    manifest: &Value,
    head_hash: &str,
    branch: Option<&str>,
) -> Result<Value, String> {
    empty_checkout(repo.path.to_str().ok_or("Invalid checkout path")?)?;
    new_index(repo)?;
    let mut opts = fs::OpenOptions::new();
    opts.read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(1).custom_flags(0x00200000);
    }
    let mut head = opts
        .open(repo.gitdir.join("HEAD"))
        .map_err(|_| "HEAD is busy or unavailable")?;
    let metadata = head.metadata().map_err(|_| "HEAD metadata unavailable")?;
    if !metadata.is_file() || linked(&metadata) || metadata.len() > 4096 {
        return Err("HEAD must be a small regular file".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(head.as_raw_handle()), &mut info) }
            .map_err(|_| "Cannot inspect HEAD links")?;
        if info.nNumberOfLinks != 1 {
            return Err("Hard-linked HEAD files are unsupported".into());
        }
    }
    let mut old = Vec::new();
    head.read_to_end(&mut old)
        .map_err(|_| "Cannot review HEAD")?;
    if hash(&old) != head_hash {
        return Err("HEAD changed before checkout publication".into());
    }
    let backup = repo
        .gitdir
        .join(format!("spale-head-recovery-{}", crate::core::new_uuid()));
    let mut recovery = crate::automation_browser::create_new_file(&backup)
        .map_err(|_| "Cannot reserve HEAD recovery copy")?;
    recovery
        .write_all(&old)
        .and_then(|_| recovery.sync_all())
        .map_err(|_| "Cannot preserve HEAD recovery copy")?;
    let mut guards = Vec::new();
    let mut known = HashSet::from([repo.path.clone()]);
    let mut leaves = Vec::new();
    let started = Instant::now();
    for row in manifest["entries"]
        .as_array()
        .ok_or("Missing checkout tree")?
    {
        if started.elapsed() > Duration::from_secs(120) {
            return Err("Checkout publication exceeded two minutes".into());
        }
        let target = repo.path.join(field(row, "path")?);
        let directory = if row["submodule"] == true {
            target.as_path()
        } else {
            target.parent().ok_or("Missing file parent")?
        };
        archive_directory(&repo.path, directory, &mut known, &mut guards)?;
        if row["submodule"] == true {
            continue;
        }
        let expected = row["bytes"].as_u64().ok_or("Missing object size")?;
        let oid = field(row, "object")?;
        let mut command = repo.command(rt)?;
        command.args(["cat-file", "blob", oid]);
        let bytes = run_command_bytes(command, true, expected as usize + 1)?;
        let digest: String = object_digest("blob", &bytes, oid.len() == 64)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if bytes.len() as u64 != expected || digest != oid {
            return Err("A staged object does not match the exact reviewed hash/length".into());
        }
        let mut file = crate::automation_browser::create_new_file(&target)
            .map_err(|_| "Checkout destination appeared; existing file was preserved")?;
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "Cannot finish new checkout file")?;
        leaves.push(file);
    }
    let mut index = crate::automation_browser::create_new_file(&repo.gitdir.join("index"))
        .map_err(|_| "Index appeared; existing index was preserved")?;
    index
        .write_all(&index_bytes(manifest)?)
        .and_then(|_| index.sync_all())
        .map_err(|_| "Cannot finish new Git index")?;
    let commit = field(manifest, "commit")?;
    let next = if let Some(branch) = branch {
        archive_name(branch)?;
        let base = repo.common.join("refs/heads");
        let target = base.join(branch);
        let mut refs = HashSet::from([base.clone()]);
        let mut ref_dirs = Vec::new();
        archive_directory(
            &base,
            target.parent().ok_or("Invalid branch parent")?,
            &mut refs,
            &mut ref_dirs,
        )?;
        let mut file = crate::automation_browser::create_new_file(&target)
            .map_err(|_| "New branch now exists; existing branch was preserved")?;
        file.write_all(format!("{commit}\n").as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| "Cannot finish new branch reference")?;
        leaves.push(file);
        guards.extend(ref_dirs);
        format!("ref: refs/heads/{branch}\n")
    } else {
        format!("{commit}\n")
    };
    head.seek(SeekFrom::Start(0))
        .and_then(|_| head.write_all(next.as_bytes()))
        .and_then(|_| head.set_len(next.len() as u64))
        .and_then(|_| head.sync_all())
        .map_err(|_| {
            format!(
                "HEAD update failed; recover only from {} after inspecting the new checkout",
                backup.display()
            )
        })?;
    Ok(
        json!({"path":repo.path,"commit":commit,"checkedOut":true,"detached":branch.is_none(),"branch":branch,"headRecoveryPath":backup,"submodulesInitialized":false,"publication":"create-only exact object bytes and v2 index; partial failures retain new files and recovery copy"}),
    )
}
fn submodule(
    rt: &Runtime,
    repo: &Repository,
    commit: &str,
    name: &str,
    manifest: &Value,
) -> Result<Value, String> {
    let row = manifest["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["submodule"] == true && r["path"] == name)
        .ok_or("Select an exact committed submodule path")?;
    let blob = format!("--blob={commit}:.gitmodules");
    let text = repo.run(rt, &["config", "--no-includes", &blob, "--null", "--list"])?;
    let mut map: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for item in text.split_terminator('\0') {
        let (key, value) = item
            .split_once('\n')
            .ok_or("Invalid committed submodule configuration")?;
        let rest = key
            .strip_prefix("submodule.")
            .ok_or("Only submodule declarations are supported in .gitmodules")?;
        let (section, key) = rest
            .rsplit_once('.')
            .ok_or("Invalid submodule declaration")?;
        remote_name(section)?;
        if !matches!(
            key,
            "path" | "url" | "branch" | "ignore" | "shallow" | "update"
        ) || (key == "update" && value != "checkout")
        {
            return Err("Custom submodule commands are not supported".into());
        }
        if map
            .entry(section.into())
            .or_default()
            .insert(key.into(), value.into())
            .is_some()
        {
            return Err("Duplicate committed submodule declaration".into());
        }
        if map.len() > 32 {
            return Err("Submodule manifest exceeds 32 declarations".into());
        }
    }
    let matches: Vec<_> = map
        .iter()
        .filter(|(_, v)| v.get("path").is_some_and(|p| p == name))
        .collect();
    if matches.len() != 1 {
        return Err("Submodule path must have exactly one committed declaration".into());
    }
    let (section, values) = matches[0];
    let url = values.get("url").ok_or("Submodule URL is missing")?;
    let index = repo.run(rt, &["ls-files", "--stage", "-z", "--", name])?;
    let expected = format!("160000 {} 0\t{}\0", row["object"].as_str().unwrap(), name);
    if index != expected {
        return Err("Current index does not match the selected committed gitlink".into());
    }
    Ok(
        json!({"name":section,"path":name,"url":url,"commit":row["object"],"layout":"embedded .git directory (Git-supported old-form submodule)","registered":false}),
    )
}
struct Plan {
    review: Value,
    runtime: Runtime,
    repository: Option<Repository>,
    transport: Option<Transport>,
    _parents: Vec<fs::File>,
}
fn plan(name: &str, input: &Value, root: &str) -> Result<Plan, String> {
    let k = kind(name);
    let path = scope(field(input, "path")?, root)?;
    let parents = crate::automation_browser::lock_directory(if k == "clone" {
        path.parent().ok_or("Clone parent unavailable")?
    } else {
        &path
    })?;
    let runtime = Runtime::load()?;
    let version = runtime.run(
        if k == "clone" {
            path.parent().ok_or("Clone parent unavailable")?
        } else {
            &path
        },
        &["--version"],
    )?;
    let numbers: Vec<_> = version
        .split_whitespace()
        .nth(2)
        .unwrap_or("")
        .split('.')
        .take(2)
        .filter_map(|s| s.parse::<u32>().ok())
        .collect();
    if numbers.len() != 2 || (numbers[0], numbers[1]) < (2, 49) {
        return Err("Reviewed Git workflows require Git for Windows 2.49 or newer".into());
    }
    let mut repo = None;
    let mut transport = None;
    let mut review = json!({"workflow":k,"path":path,"runtime":runtime.review(),"noOverwrite":true,"filters":"refused","hooks":"disabled"});
    review["gitVersion"] = json!(version.trim());
    review["bounds"] = json!({"objectSnapshotBytes":536870912u64,"objectSnapshotEntries":20000,"objectSnapshotSeconds":15,"checkoutBytes":268435456u64,"checkoutEntries":5000,"checkoutSeconds":120,"processSeconds":60,"networkPackBytes":"not a transfer quota; shallow clone and process deadline apply"});
    if k == "clone" {
        new_destination(&path)?;
        runtime_scope_netrc()?;
        let t = Transport::load(input, field(input, "url")?)?;
        review["transport"] = t.review.clone();
        review["checkedOut"] = json!(false);
        transport = Some(t);
    } else {
        let r = Repository::load(&path, root)?;
        review["repository"] = r.review(&runtime)?;
        let commit = field(input, "commit")?;
        let manifest = tree(&runtime, &r, commit)?;
        review["tree"] = manifest.clone();
        if k == "checkout" {
            empty_checkout(field(input, "path")?)?;
            new_index(&r)?;
        }
        if k == "worktree" {
            let dest = scope(field(input, "destination")?, root)?;
            new_destination(&dest)?;
            let branch = field(input, "branch")?;
            archive_name(branch)?;
            if !crate::fsgit::branch_name_ok(branch) {
                return Err("Invalid new branch name".into());
            }
            let refs = r.run(
                &runtime,
                &["for-each-ref", "--format=%(refname)", "refs/heads"],
            )?;
            if refs
                .lines()
                .any(|v| v.eq_ignore_ascii_case(&format!("refs/heads/{branch}")))
            {
                return Err("The requested new branch already exists".into());
            }
            review["destination"] = json!(dest);
            review["branch"] = input["branch"].clone();
        }
        if k == "submodule" {
            if review["repository"]["head"] != input["commit"] {
                return Err("Submodule parent commit must be current HEAD".into());
            }
            let module = submodule(&runtime, &r, commit, field(input, "submodule")?, &manifest)?;
            let dest = scope(
                path.join(field(&module, "path")?)
                    .to_str()
                    .ok_or("Submodule path is invalid")?,
                root,
            )?;
            if dest.exists() {
                no_links(&dest)?;
                if !dest.is_dir()
                    || fs::read_dir(&dest)
                        .map_err(|_| "Cannot inspect submodule destination")?
                        .next()
                        .is_some()
                {
                    return Err("Submodule destination must be absent or an empty directory".into());
                }
            } else {
                new_destination(&dest)?;
            }
            runtime_scope_netrc()?;
            let t = Transport::load(input, field(&module, "url")?)?;
            review["submodule"] = module;
            review["destination"] = json!(dest);
            review["transport"] = t.review.clone();
            transport = Some(t);
        }
        repo = Some(r);
    }
    let revision = hash(review.to_string().as_bytes());
    review["revision"] = json!(revision);
    if is_write(name) && input["expectedRevision"] != review["revision"] {
        return Err(
            "Git plan or authority changed; request its named plan and review again".into(),
        );
    }
    Ok(Plan {
        review,
        runtime,
        repository: repo,
        transport,
        _parents: parents,
    })
}
pub(super) fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    Ok(plan(name, input, root)?.review)
}
pub(super) fn execute(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    let p = plan(name, input, root)?;
    if !is_write(name) {
        return Ok(p.review);
    }
    let path = Path::new(field(input, "path")?);
    let result = (|| -> Result<Value, String> {
        match kind(name) {
            "clone" => {
                fs::create_dir(path).map_err(|_| "Cannot reserve new clone destination")?;
                let _dir = crate::automation_browser::lock_directory(path)?;
                let t = p.transport.as_ref().unwrap();
                t.run(
                    &p.runtime,
                    path,
                    &[
                        "clone",
                        "--depth=1",
                        "--single-branch",
                        "--no-tags",
                        "--no-checkout",
                        "--no-recurse-submodules",
                        "--template=",
                        "--",
                        &t.url,
                        ".",
                    ],
                )?;
                Ok(
                    json!({"path":path,"cloned":true,"checkedOut":false,"next":"Request git_checkout_plan, then approve git_checkout_reviewed for an exact commit."}),
                )
            }
            "checkout" => publish_checkout(
                &p.runtime,
                p.repository.as_ref().unwrap(),
                &p.review["tree"],
                field(&p.review["repository"], "headFileSha256")?,
                None,
            ),
            "worktree" => {
                let dest = Path::new(field(input, "destination")?);
                let _parent = crate::automation_browser::lock_directory(
                    dest.parent().ok_or("Worktree parent unavailable")?,
                )?;
                new_destination(dest)?;
                p.repository.as_ref().unwrap().run(
                    &p.runtime,
                    &[
                        "worktree",
                        "add",
                        "--no-checkout",
                        "--detach",
                        "--",
                        field(input, "destination")?,
                        field(input, "commit")?,
                    ],
                )?;
                let new = Repository::load(dest, root)?;
                let review = new.review(&p.runtime)?;
                let mut result = publish_checkout(
                    &p.runtime,
                    &new,
                    &p.review["tree"],
                    field(&review, "headFileSha256")?,
                    Some(field(input, "branch")?),
                )?;
                result["linkedWorktree"] = json!(true);
                Ok(result)
            }
            _ => {
                let dest = PathBuf::from(field(&p.review, "destination")?);
                let _parent = crate::automation_browser::lock_directory(
                    dest.parent().ok_or("Submodule parent unavailable")?,
                )?;
                if !dest.exists() {
                    fs::create_dir(&dest).map_err(|_| "Cannot reserve submodule destination")?;
                }
                let _dir = crate::automation_browser::lock_directory(&dest)?;
                if fs::read_dir(&dest)
                    .map_err(|_| "Cannot inspect submodule destination")?
                    .next()
                    .is_some()
                {
                    return Err("Submodule destination is no longer empty".into());
                }
                let t = p.transport.as_ref().unwrap();
                let commit = field(&p.review["submodule"], "commit")?;
                t.run(
                    &p.runtime,
                    &dest,
                    &[
                        "clone",
                        "--depth=1",
                        &format!("--revision={commit}"),
                        "--no-tags",
                        "--no-checkout",
                        "--no-recurse-submodules",
                        "--template=",
                        "--",
                        &t.url,
                        ".",
                    ],
                )?;
                let child = Repository::load(&dest, root)?;
                let manifest = tree(&p.runtime, &child, commit)?;
                let review = child.review(&p.runtime)?;
                let published = publish_checkout(
                    &p.runtime,
                    &child,
                    &manifest,
                    field(&review, "headFileSha256")?,
                    None,
                )?;
                drop(child);
                Ok(
                    json!({"path":dest,"commit":commit,"submodule":p.review["submodule"],"checkedOut":true,"nestedSubmodulesInitialized":false,"publication":published,"tree":manifest,"note":"Git-supported embedded .git layout. Parent config is preserved; regular Git can inspect the gitlink and nested repository."}),
                )
            }
        }
    })();
    let _ = &p.repository;
    result.map_err(|e|format!("{e}. This action may have left a partial NEW checkout or Git metadata; inspect the named destination before retrying. No automatic rollback was attempted."))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("spale-reviewed-git-{}", crate::core::new_uuid()));
        fs::create_dir(&p).unwrap();
        p
    }
    fn commit(rt: &Runtime, repo: &Path) -> String {
        rt.run(repo, &["add", "--all"]).unwrap();
        rt.run(
            repo,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-m",
                "fixture",
                "--no-gpg-sign",
            ],
        )
        .unwrap();
        rt.run(repo, &["rev-parse", "HEAD"])
            .unwrap()
            .trim()
            .to_owned()
    }
    #[test]
    fn automation_reviewed_git_transport_selectors_are_finite() {
        assert!(remote("ssh://git@example.invalid/team/repo.git", "ssh_ed25519").is_ok());
        let u = remote(
            "https://example.invalid:8443/team/repo.git",
            "windows_credential",
        )
        .unwrap();
        assert_eq!(
            credential_target(&u, "host").unwrap(),
            "git:https://example.invalid:8443"
        );
        assert_eq!(
            credential_target(&u, "repository").unwrap(),
            "git:https://example.invalid:8443/team/repo.git"
        );
        for (url, auth) in [
            (
                "https://user:secret@example.invalid/repo",
                "windows_credential",
            ),
            ("ssh://git@example.invalid/repo;touch", "ssh_rsa"),
            ("ssh://-oProxyCommand=evil@example.invalid/repo", "ssh_rsa"),
            ("https://example.invalid/repo?token=secret", "anonymous"),
            ("https://example.invalid/repo%20name", "anonymous"),
            ("ext::command", "anonymous"),
            ("file:///tmp/repo", "anonymous"),
        ] {
            assert!(remote(url, auth).is_err(), "{url}");
        }
        let cmd = ssh_command(
            Path::new("C:/Windows/System32/OpenSSH/ssh.exe"),
            Path::new("C:/Users/O'Neil/.ssh/id_ed25519"),
            Path::new("C:/Users/O'Neil/.ssh/known_hosts"),
        )
        .unwrap();
        for flag in [
            "StrictHostKeyChecking=yes",
            "IdentityAgent=none",
            "ProxyCommand=none",
            "BatchMode=yes",
            "CertificateFile=none",
            "UpdateHostKeys=no",
        ] {
            assert!(cmd.contains(flag), "{flag}");
        }
        assert!(cmd.contains("O'\\''Neil"));
    }
    #[test]
    fn automation_reviewed_git_credentials_never_export_password_verifiers() {
        let data: Vec<_> = "fixture-password\r\noauth_refresh_token=also-private"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let c = credential_from_utf16(
            "git:https://example.invalid",
            "fixture-user".into(),
            &data,
            7,
        )
        .unwrap();
        assert_eq!(c.password, "fixture-password");
        let shown = c.authority.to_string();
        assert!(!shown.contains("fixture-password"));
        assert!(!shown.contains("also-private"));
        assert!(!shown.contains(&hash(&data)));
        assert_eq!(
            c.authority["opaqueWitness"],
            private_witness(&data).unwrap()
        );
        assert_ne!(
            private_witness(&data).unwrap(),
            private_witness(b"changed").unwrap()
        );
        assert!(credential_from_utf16(
            "git:https://example.invalid",
            "bad:account".into(),
            &data,
            7
        )
        .is_err());
    }
    #[test]
    fn automation_reviewed_git_config_refuses_execution_and_external_authority() {
        inert_config("[core]\n bare = false\n repositoryformatversion = 0\n[remote \"origin\"]\n url = https://example.invalid/repo\n fetch = +refs/heads/*:refs/remotes/origin/*\n").unwrap();
        for config in [
            "[include]\npath=elsewhere",
            "[core]\nsshCommand=evil",
            "[filter \"lfs\"]\nprocess=evil",
            "[core]\nworktree=../escape",
            "[http]\nextraHeader=secret",
            "[core]\nhooksPath=evil",
            "[submodule \"x\"]\nupdate=!evil",
        ] {
            assert!(inert_config(config).is_err(), "{config}");
        }
    }
    #[test]
    fn automation_reviewed_git_linked_checkout_preserves_scope_and_pins_config() {
        let dir = fixture();
        let repo = dir.join("repo");
        fs::create_dir(&repo).unwrap();
        let rt = Runtime::load().unwrap();
        rt.run(&repo, &["init", "--template="]).unwrap();
        fs::write(repo.join("hello.txt"), "original\n").unwrap();
        let oid = commit(&rt, &repo);
        let original = Repository::load(&repo, dir.to_str().unwrap()).unwrap();
        let before = original.review(&rt).unwrap();
        assert_eq!(before["head"], oid);
        assert_eq!(tree(&rt, &original, &oid).unwrap()["bytes"], 9);
        #[cfg(windows)]
        assert!(fs::write(repo.join(".git/config"), "[core]\nsshCommand=evil").is_err());
        let dest = dir.join("linked");
        original
            .run(
                &rt,
                &[
                    "worktree",
                    "add",
                    "--no-checkout",
                    "--detach",
                    "--",
                    dest.to_str().unwrap(),
                    &oid,
                ],
            )
            .unwrap();
        let linked = Repository::load(&dest, dir.to_str().unwrap()).unwrap();
        assert_eq!(linked.common, original.common);
        empty_checkout(dest.to_str().unwrap()).unwrap();
        let manifest = tree(&rt, &linked, &oid).unwrap();
        let review = linked.review(&rt).unwrap();
        publish_checkout(
            &rt,
            &linked,
            &manifest,
            field(&review, "headFileSha256").unwrap(),
            Some("fixture-linked"),
        )
        .unwrap();
        assert!(linked
            .run(&rt, &["status", "--porcelain=v1"])
            .unwrap()
            .is_empty());
        assert_eq!(fs::read(dest.join("hello.txt")).unwrap(), b"original\n");
        assert_eq!(fs::read(repo.join("hello.txt")).unwrap(), b"original\n");
        assert!(publish_checkout(
            &rt,
            &linked,
            &manifest,
            field(&review, "headFileSha256").unwrap(),
            Some("fixture-linked")
        )
        .is_err());
        assert_eq!(fs::read(dest.join("hello.txt")).unwrap(), b"original\n");
        assert!(Repository::load(&dest, dest.to_str().unwrap()).is_err());
        let staged = linked.objects.path.clone();
        drop(linked);
        assert!(
            !staged.exists(),
            "Private object snapshot cleanup must leave no directory"
        );
        drop(original);
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_reviewed_git_submodule_manifest_and_old_form_are_usable_without_network() {
        let dir = fixture();
        let rt = Runtime::load().unwrap();
        let repo = dir.join("parent");
        fs::create_dir(&repo).unwrap();
        rt.run(&repo, &["init", "--template="]).unwrap();
        let child = repo.join("module");
        fs::create_dir(&child).unwrap();
        rt.run(&child, &["init", "--template="]).unwrap();
        fs::write(child.join("module.txt"), "module").unwrap();
        let child_oid = commit(&rt, &child);
        fs::write(repo.join(".gitmodules"),"[submodule \"module\"]\n path = module\n url = https://example.invalid/team/module.git\n").unwrap();
        rt.run(&repo, &["add", ".gitmodules"]).unwrap();
        rt.run(
            &repo,
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("160000,{child_oid},module"),
            ],
        )
        .unwrap();
        rt.run(
            &repo,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-m",
                "parent",
                "--no-gpg-sign",
            ],
        )
        .unwrap();
        let parent_oid = rt
            .run(&repo, &["rev-parse", "HEAD"])
            .unwrap()
            .trim()
            .to_owned();
        let r = Repository::load(&repo, dir.to_str().unwrap()).unwrap();
        let manifest = tree(&rt, &r, &parent_oid).unwrap();
        let selected = submodule(&rt, &r, &parent_oid, "module", &manifest).unwrap();
        assert_eq!(selected["commit"], child_oid);
        let status = rt
            .run(
                &repo,
                &["status", "--porcelain=v1", "--ignore-submodules=none"],
            )
            .unwrap();
        assert!(status.is_empty(), "{status}");
        let c = Repository::load(&child, dir.to_str().unwrap()).unwrap();
        assert_eq!(c.review(&rt).unwrap()["head"], child_oid);
        drop(c);
        drop(r);
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_reviewed_git_refuses_committed_filters_before_checkout() {
        let dir = fixture();
        let rt = Runtime::load().unwrap();
        rt.run(&dir, &["init", "--template="]).unwrap();
        fs::write(dir.join(".gitattributes"), "*.txt filter=lfs\n").unwrap();
        fs::write(dir.join("payload.txt"), "pointer").unwrap();
        let oid = commit(&rt, &dir);
        let r = Repository::load(&dir, dir.to_str().unwrap()).unwrap();
        assert!(tree(&rt, &r, &oid).unwrap_err().contains("filters"));
        drop(r);
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_reviewed_git_exact_url_header_is_not_reset_or_sent_to_another_host() {
        let dir = fixture();
        let rt = Runtime::load().unwrap();
        let mut command = rt.command(&dir).unwrap();
        command
            .env("GIT_CONFIG_COUNT", "1")
            .env(
                "GIT_CONFIG_KEY_0",
                "http.https://example.invalid/team/repo.git.extraHeader",
            )
            .env("GIT_CONFIG_VALUE_0", "Authorization: Basic Zml4dHVyZQ==");
        command.args([
            "config",
            "--get-urlmatch",
            "http.extraHeader",
            "https://example.invalid/team/repo.git",
        ]);
        assert_eq!(
            run_command_owned(command, true).unwrap().trim(),
            "Authorization: Basic Zml4dHVyZQ=="
        );
        let mut other = rt.command(&dir).unwrap();
        other
            .env("GIT_CONFIG_COUNT", "1")
            .env(
                "GIT_CONFIG_KEY_0",
                "http.https://example.invalid/team/repo.git.extraHeader",
            )
            .env("GIT_CONFIG_VALUE_0", "Authorization: Basic Zml4dHVyZQ==");
        other.args([
            "config",
            "--get-urlmatch",
            "http.extraHeader",
            "https://other.invalid/team/repo.git",
        ]);
        assert!(run_command_owned(other, true).unwrap().trim().is_empty());
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_reviewed_git_snapshot_ignores_late_alternates_and_mutated_source_objects() {
        let dir = fixture();
        let rt = Runtime::load().unwrap();
        rt.run(&dir, &["init", "--template="]).unwrap();
        fs::write(dir.join("data.bin"), [0, 255, 1, 128]).unwrap();
        let commit = commit(&rt, &dir);
        let r = Repository::load(&dir, dir.to_str().unwrap()).unwrap();
        let manifest = tree(&rt, &r, &commit).unwrap();
        let oid = manifest["entries"][0]["object"].as_str().unwrap();
        let loose = dir.join(".git/objects").join(&oid[..2]).join(&oid[2..]);
        assert!(loose.is_file());
        let mut permissions = fs::metadata(&loose).unwrap().permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&loose, permissions).unwrap();
        fs::write(&loose, b"invalid concurrent replacement").unwrap();
        fs::write(
            dir.join(".git/objects/info/alternates"),
            dir.join("nonexistent-outside-store")
                .to_string_lossy()
                .as_bytes(),
        )
        .unwrap();
        let mut c = r.command(&rt).unwrap();
        c.args(["cat-file", "blob", oid]);
        assert_eq!(run_command_bytes(c, true, 16).unwrap(), [0, 255, 1, 128]);
        let staged = r.objects.path.clone();
        assert!(fs::write(staged.join("info/alternates"), b"late external store").is_err());
        assert!(fs::write(
            staged.join("info/http-alternates"),
            b"https://example.invalid/objects"
        )
        .is_err());
        let staged_leaf = staged.join(&oid[..2]).join(&oid[2..]);
        assert!(fs::write(staged_leaf, b"tamper").is_err());
        assert!(fs::rename(&staged, dir.join("renamed-stage")).is_err());
        drop(r);
        assert!(!staged.exists());
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_reviewed_git_native_index_supports_sha256_binary_checkout() {
        let dir = fixture();
        let rt = Runtime::load().unwrap();
        let source = dir.join("repo");
        fs::create_dir(&source).unwrap();
        rt.run(&source, &["init", "--template=", "--object-format=sha256"])
            .unwrap();
        fs::write(source.join("binary.dat"), [0, 255, 128, 1]).unwrap();
        let oid = commit(&rt, &source);
        assert_eq!(oid.len(), 64);
        let r = Repository::load(&source, dir.to_str().unwrap()).unwrap();
        let dest = dir.join("linked");
        r.run(
            &rt,
            &[
                "worktree",
                "add",
                "--detach",
                "--no-checkout",
                "--",
                dest.to_str().unwrap(),
                &oid,
            ],
        )
        .unwrap();
        let child = Repository::load(&dest, dir.to_str().unwrap()).unwrap();
        let manifest = tree(&rt, &child, &oid).unwrap();
        let review = child.review(&rt).unwrap();
        publish_checkout(
            &rt,
            &child,
            &manifest,
            field(&review, "headFileSha256").unwrap(),
            None,
        )
        .unwrap();
        assert_eq!(fs::read(dest.join("binary.dat")).unwrap(), [0, 255, 128, 1]);
        assert!(child
            .run(&rt, &["status", "--porcelain=v1"])
            .unwrap()
            .is_empty());
        drop(child);
        drop(r);
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_reviewed_git_ssh_configuration_parser_uses_only_fixture_authority() {
        let dir = fixture();
        let folder = dir.join("O'Neil space");
        fs::create_dir(&folder).unwrap();
        let key = folder.join("fixture-key");
        let hosts = folder.join("fixture-hosts");
        fs::write(&key, b"not an actual credential").unwrap();
        fs::write(&hosts, b"").unwrap();
        let rt = Runtime::load().unwrap();
        let system = system_directory().unwrap();
        let exe = system.join("OpenSSH/ssh.exe");
        let _ssh = Pinned::open(&exe, 32 * 1024 * 1024).unwrap();
        let script = format!(
            "{} -G -p 2222 git@example.invalid",
            ssh_command(&exe, &key, &hosts).unwrap()
        );
        let mut command = Command::new(&rt.shell);
        command.env_clear();
        for (key, value) in rt.command(&dir).unwrap().get_envs() {
            if let Some(value) = value {
                command.env(key, value);
            }
        }
        ssh_environment(&mut command).unwrap();
        command
            .current_dir(&dir)
            .args(["-c", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let printed = run_command_owned(command, true).unwrap();
        assert!(printed.lines().any(|l| l == "user git"));
        assert!(printed.lines().any(|l| l == "port 2222"));
        assert!(printed.lines().any(|l| l == "identityagent none"));
        assert!(printed.lines().any(|l| l == "batchmode yes"));
        let hosts_line = printed
            .lines()
            .find(|l| l.starts_with("userknownhostsfile "))
            .unwrap();
        assert!(
            hosts_line.contains(&hosts.to_string_lossy().replace('\\', "/")),
            "{hosts_line}"
        );
        let key_line = printed
            .lines()
            .find(|l| l.starts_with("identityfile "))
            .unwrap();
        assert!(
            key_line.contains(&key.to_string_lossy().replace('\\', "/")),
            "{key_line}"
        );
        drop(_ssh);
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }
}
